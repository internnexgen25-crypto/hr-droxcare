import { NextRequest, NextResponse } from "next/server";
import { deleteDoc, getCollection, getDoc, updateDoc } from "@/lib/localdb";
import { requireAdmin, requireAuth } from "@/lib/authServer";
import {
  createAndSendOfferLetterForUser,
  materializeApprovedEmployeeFromOffer,
  purgeExpiredOffers,
  sendExistingOfferLetterEmail,
} from "@/lib/offerLetterService";
import { computeDocumentSealHash } from "@/lib/digitalSignature";
import { generateInitialPortalPassword } from "@/lib/onboardingSecret";
import { recordAuditLog } from "@/lib/auditLogger";
import {
  KRUNAL_SIGNATORY_NAME,
  KRUNAL_SIGNATORY_TITLE,
  getRemainingWorkingDaysInfo,
  isKrunalOfferAdmin,
  isOfferExpired,
} from "@/lib/offerValidity";
import type { DigitalSignatureConfig, OfferLetterRecord, User } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;

    const userIdParam = new URL(req.url).searchParams.get("userId");

    // Only Krunal can access the Offer Letters management workspace
    if (auth.user.role === "admin" && !userIdParam && !isKrunalOfferAdmin(auth.user)) {
      return NextResponse.json(
        { error: "Access restricted. Only Krunal Mistry can generate and manage Offer Letters." },
        { status: 403 }
      );
    }

    // Auto-purge unsigned offers older than 5 working days
    const purged = await purgeExpiredOffers();

    const offers = await getCollection<OfferLetterRecord>("offerLetters", "-createdAt", true);

    const filtered = (
      auth.user.role === "admin"
        ? userIdParam
          ? offers.filter((o) => o.userId === userIdParam)
          : offers
        : offers.filter((o) => Boolean(o.userId) && o.userId === auth.user.id)
    ).map(({ pendingPasswordEnc: _enc, ...rest }) => ({
      ...rest,
      validity: getRemainingWorkingDaysInfo(rest),
    }));

    return NextResponse.json(
      {
        offers: filtered,
        autoDeletedCount: purged.deletedOfferIds.length,
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("GET /api/offers error:", error);
    return NextResponse.json({ error: "Failed to load offer letters." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;

    // Strictly restrict Offer Letter generation, edits & approvals to Krunal only
    if (!isKrunalOfferAdmin(auth.user)) {
      return NextResponse.json(
        { error: "Access denied. Only Krunal can manage Offer Letters." },
        { status: 403 }
      );
    }

    const body = (await req.json()) as {
      action?:
        | "create_temp_offer"
        | "update_offer"
        | "final_approve_employee"
        | "send_email"
        | "issue"
        | "admin_approve";
      userId?: string;
      offerId?: string;
      name?: string;
      email?: string;
      employeeCode?: string;
      employmentType?: "employee" | "intern";
      designation?: string;
      department?: string;
      dateOfJoining?: string;
      officeLocation?: string;
      candidateAddress?: string;
      address?: string;
      basicSalary?: number;
      hra?: number;
      otherAllowances?: number;
      stipend?: number;
      salary?: number;
      totalLeaves?: number;
      bankAccount?: string;
      ifscCode?: string;
      customClauses?: string;
    };

    if (body.action === "admin_approve" && body.offerId) {
      const offer = await getDoc<OfferLetterRecord>("offerLetters", body.offerId, true);
      if (!offer) {
        return NextResponse.json({ error: "Offer letter not found." }, { status: 404 });
      }
      const sigConfig = await getDoc<DigitalSignatureConfig>("hrSignatures", "default").catch(
        () => null
      );
      const nowIso = new Date().toISOString();
      const updates: Partial<OfferLetterRecord> = {
        adminApprovedBy: auth.user.name || KRUNAL_SIGNATORY_NAME,
        adminApprovedAt: nowIso,
        adminSignatoryName: KRUNAL_SIGNATORY_NAME,
        adminSignatoryTitle: KRUNAL_SIGNATORY_TITLE,
        adminSignatureUrl: sigConfig?.signatureDataUrl || offer.adminSignatureUrl || "",
        adminSignatureCode: sigConfig?.signatureId || offer.adminSignatureCode || "",
        updatedAt: nowIso,
      };
      await updateDoc("offerLetters", offer.id!, updates as Record<string, unknown>);
      return NextResponse.json(
        {
          success: true,
          offer: { ...offer, ...updates },
          message: "Offer letter stamped with Krunal's Authorized Signatory seal.",
        },
        { status: 200 }
      );
    }

    // Krunal edits an Offer Letter (before final approval into Employees)
    if (body.action === "update_offer" && body.offerId) {
      const offer = await getDoc<OfferLetterRecord>("offerLetters", body.offerId, true);
      if (!offer || !offer.id) {
        return NextResponse.json({ error: "Offer letter not found." }, { status: 404 });
      }
      if (offer.status === "signed" && Boolean(offer.userId)) {
        return NextResponse.json(
          { error: "This offer is already approved and added to the Employee Portal." },
          { status: 409 }
        );
      }

      const nextName = String(body.name ?? offer.employeeName).trim();
      const nextEmail = String(body.email ?? offer.employeeEmail).trim().toLowerCase();
      if (!nextName || !nextEmail) {
        return NextResponse.json(
          { error: "Candidate name and email are required." },
          { status: 400 }
        );
      }

      const employmentType =
        (body.employmentType ?? offer.employmentType) === "intern" ? "intern" : "employee";
      const basicNum =
        employmentType === "intern"
          ? Math.max(
              0,
              Math.round(
                Number(body.stipend ?? body.salary ?? body.basicSalary ?? offer.stipend ?? offer.basicSalary ?? 0) || 0
              )
            )
          : Math.max(0, Math.round(Number(body.basicSalary ?? offer.basicSalary ?? 0) || 0));
      const hraNum =
        employmentType === "intern"
          ? 0
          : Math.max(0, Math.round(Number(body.hra ?? offer.hra ?? 0) || 0));
      const otherNum =
        employmentType === "intern"
          ? 0
          : Math.max(0, Math.round(Number(body.otherAllowances ?? offer.otherAllowances ?? 0) || 0));
      const grossSalary = basicNum + hraNum + otherNum;
      const annualCtc = grossSalary * 12;
      const nowIso = new Date().toISOString();
      const nextDoj = String(body.dateOfJoining ?? offer.dateOfJoining ?? "").trim() || offer.dateOfJoining;

      const updatedSealHash = computeDocumentSealHash({
        type: "OFFER_LETTER",
        verificationCode: offer.verificationCode,
        temporaryEmployeeId: offer.temporaryEmployeeId,
        refNumber: offer.refNumber,
        userId: offer.userId || offer.temporaryEmployeeId,
        employeeEmail: nextEmail,
        grossSalary,
        dateOfJoining: nextDoj || "",
        adminSignatureCode: offer.adminSignatureCode || "",
      });

      const updates: Partial<OfferLetterRecord> = {
        employeeName: nextName,
        employeeEmail: nextEmail,
        employmentType,
        designation: String(body.designation ?? offer.designation ?? "").trim(),
        department: String(body.department ?? offer.department ?? "Nexgen").trim() || "Nexgen",
        officeLocation: String(body.officeLocation ?? offer.officeLocation ?? "").trim(),
        candidateAddress: String(body.candidateAddress ?? body.address ?? offer.candidateAddress ?? "").trim(),
        dateOfJoining: nextDoj,
        stipend: employmentType === "intern" ? grossSalary : 0,
        basicSalary: basicNum,
        hra: hraNum,
        otherAllowances: otherNum,
        grossSalary,
        annualCtc,
        pendingTotalLeaves:
          typeof body.totalLeaves === "number" && body.totalLeaves >= 0
            ? body.totalLeaves
            : offer.pendingTotalLeaves,
        pendingBankAccount:
          typeof body.bankAccount === "string" ? body.bankAccount.trim() : offer.pendingBankAccount,
        pendingIfscCode:
          typeof body.ifscCode === "string" ? body.ifscCode.trim().toUpperCase() : offer.pendingIfscCode,
        customClauses:
          typeof body.customClauses === "string"
            ? body.customClauses.trim()
            : offer.customClauses ?? "",
        sealHash: updatedSealHash,
        updatedAt: nowIso,
      };

      await updateDoc("offerLetters", offer.id, updates as Record<string, unknown>);
      await recordAuditLog({
        editorId: auth.user.id,
        editorName: auth.user.name || KRUNAL_SIGNATORY_NAME,
        employeeCode: offer.temporaryEmployeeId || offer.employeeCode || "—",
        employeeName: nextName,
        date: nowIso.slice(0, 10),
        field: "Offer Letter Edited",
        fromState: offer.refNumber || offer.verificationCode,
        toState: `Updated (${nextName} · CTC Rs.${annualCtc.toLocaleString("en-IN")})`,
        changeType: "summary",
      }).catch(() => {});

      const { pendingPasswordEnc: _enc, ...safeUpdated } = {
        ...offer,
        ...updates,
      };
      return NextResponse.json(
        {
          success: true,
          offer: safeUpdated,
          message: `Offer Letter (${offer.refNumber || offer.temporaryEmployeeId}) updated successfully.`,
        },
        { status: 200 }
      );
    }

    // Krunal final approval: ONLY NOW promote candidate_accepted offer into Employee Portal (`users`)
    if (body.action === "final_approve_employee" && body.offerId) {
      const offer = await getDoc<OfferLetterRecord>("offerLetters", body.offerId, true);
      if (!offer || !offer.id) {
        return NextResponse.json({ error: "Offer letter not found." }, { status: 404 });
      }
      if (offer.status === "signed" && Boolean(offer.userId)) {
        return NextResponse.json(
          { error: "This candidate has already been approved and added to the Employee Portal." },
          { status: 409 }
        );
      }
      if (offer.status !== "candidate_accepted" && !offer.employeeSignedAt) {
        return NextResponse.json(
          { error: "Candidate has not accepted and signed this Offer Letter yet." },
          { status: 400 }
        );
      }

      const result = await materializeApprovedEmployeeFromOffer({
        offer,
        approverName: auth.user.name || KRUNAL_SIGNATORY_NAME,
        overrideEmployeeCode: body.employeeCode ? String(body.employeeCode).trim() : undefined,
      });

      return NextResponse.json(
        {
          success: true,
          offer: result.updatedOffer,
          activatedCredentials: result.activatedCredentials,
          message: `Approved! ${result.updatedOffer.employeeName} added to Employee Portal (Code: ${result.activatedCredentials.employeeCode}).`,
        },
        { status: 200 }
      );
    }

    // Krunal clicks "Send Email" on an already-created Offer Letter
    if (body.action === "send_email" && body.offerId) {
      const emailResult = await sendExistingOfferLetterEmail({
        offerId: body.offerId,
        adminUser: auth.user,
      });
      if (!emailResult.emailSent) {
        return NextResponse.json(
          {
            error:
              emailResult.emailError ||
              "Failed to send Offer Letter email. Check SMTP configuration.",
            offer: emailResult.offer,
          },
          { status: 500 }
        );
      }
      return NextResponse.json(
        {
          success: true,
          offer: emailResult.offer,
          sentTo: emailResult.sentTo || emailResult.offer.employeeEmail,
          message: `Offer Letter PDF emailed to ${emailResult.sentTo || emailResult.offer.employeeEmail}.`,
        },
        { status: 200 }
      );
    }

    // Separate Offer Letter flow: create Temp Stage Offer ONLY (do NOT add to Employees, do NOT send email)
    if (body.action === "create_temp_offer") {
      const normalizedName = String(body.name ?? "").trim();
      const normalizedEmail = String(body.email ?? "").trim().toLowerCase();
      if (!normalizedName) {
        return NextResponse.json({ error: "Candidate full name is required." }, { status: 400 });
      }
      if (!normalizedEmail) {
        return NextResponse.json({ error: "Candidate email is required." }, { status: 400 });
      }

      await purgeExpiredOffers().catch(() => {});
      const [allUsers, activeOffers, policiesDoc] = await Promise.all([
        getCollection<Omit<User, "id">>("users", undefined, true),
        getCollection<OfferLetterRecord>("offerLetters", undefined, true).catch(() => []),
        getDoc<{ annualLeaves?: number }>("policies", "default").catch(() => null),
      ]);

      const existingUser = allUsers.find(
        (u) => String(u.email ?? "").trim().toLowerCase() === normalizedEmail
      );
      if (existingUser) {
        return NextResponse.json(
          {
            error: existingUser.isExEmployee
              ? "This email belongs to an ex-employee. Please use a new email address."
              : "An active Employee with this email already exists in the Employee Portal.",
          },
          { status: 409 }
        );
      }

      const existingTempOffer = activeOffers.find(
        (o) =>
          o.status !== "revoked" &&
          o.status !== "signed" &&
          !isOfferExpired(o) &&
          String(o.employeeEmail ?? "").trim().toLowerCase() === normalizedEmail
      );
      if (existingTempOffer) {
        return NextResponse.json(
          {
            error: `An active Offer Letter (${existingTempOffer.temporaryEmployeeId || existingTempOffer.refNumber}) already exists for this email.`,
          },
          { status: 409 }
        );
      }

      const employmentType = body.employmentType === "intern" ? "intern" : "employee";
      const basicNum =
        employmentType === "intern"
          ? Math.max(0, Math.round(Number(body.stipend ?? body.salary ?? body.basicSalary ?? 0) || 0))
          : Math.max(0, Math.round(Number(body.basicSalary ?? 0) || 0));
      const hraNum = employmentType === "intern" ? 0 : Math.max(0, Math.round(Number(body.hra ?? 0) || 0));
      const otherNum =
        employmentType === "intern" ? 0 : Math.max(0, Math.round(Number(body.otherAllowances ?? 0) || 0));
      const totalSalary = basicNum + hraNum + otherNum;
      const defaultLeaves =
        typeof policiesDoc?.annualLeaves === "number" && policiesDoc.annualLeaves > 0
          ? policiesDoc.annualLeaves
          : 22;
      const resolvedLeaves =
        typeof body.totalLeaves === "number" && body.totalLeaves >= 0
          ? body.totalLeaves
          : defaultLeaves;

      const result = await createAndSendOfferLetterForUser({
        user: {
          name: normalizedName,
          email: normalizedEmail,
          employeeCode: String(body.employeeCode ?? "AUTO").trim() || "AUTO",
          employmentType,
          ...(employmentType === "intern" ? { stipend: totalSalary } : {}),
          basicSalary: basicNum,
          hra: hraNum,
          otherAllowances: otherNum,
          salary: totalSalary,
          designation: String(body.designation ?? "").trim(),
          department: String(body.department ?? "Nexgen").trim() || "Nexgen",
          dateOfJoining: String(body.dateOfJoining ?? "").trim() || new Date().toISOString().slice(0, 10),
          address: String(body.candidateAddress ?? body.address ?? "").trim(),
          officeLocation: String(body.officeLocation ?? "").trim(),
          role: "employee",
          totalLeaves: resolvedLeaves,
          bankAccount: String(body.bankAccount ?? "").trim(),
          ifscCode: String(body.ifscCode ?? "").trim().toUpperCase(),
          customClauses: String(body.customClauses ?? "").trim(),
        },
        adminUser: auth.user,
        initialPassword: generateInitialPortalPassword(),
        officeLocation: String(body.officeLocation ?? "").trim() || undefined,
        candidateAddress: String(body.candidateAddress ?? body.address ?? "").trim() || undefined,
        customClauses: String(body.customClauses ?? "").trim() || undefined,
        sendEmail: false,
      });

      return NextResponse.json(
        {
          success: true,
          offer: result.offer,
          message: `Offer Letter generated (Temp ID: ${result.offer.temporaryEmployeeId}). Download PDF directly — no email sent.`,
        },
        { status: 201 }
      );
    }

    if (!body.userId) {
      return NextResponse.json({ error: "userId or action is required." }, { status: 400 });
    }
    const targetUser = await getDoc<User>("users", body.userId, true);
    if (!targetUser) {
      return NextResponse.json({ error: "Employee not found." }, { status: 404 });
    }

    const result = await createAndSendOfferLetterForUser({
      user: targetUser,
      adminUser: auth.user,
      officeLocation: body.officeLocation,
      candidateAddress: body.candidateAddress,
      customClauses: body.customClauses,
      sendEmail: false,
    });
    return NextResponse.json(
      {
        success: true,
        offer: result.offer,
        emailSent: false,
        message: `Offer letter generated (${result.offer.temporaryEmployeeId}). No email sent — PDF ready for download.`,
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("POST /api/offers error:", error);
    const errObj = error as { message?: string; details?: string } | null;
    const detail =
      error instanceof Error
        ? error.message
        : errObj?.message || errObj?.details || "Failed to process offer letter.";
    return NextResponse.json({ error: detail }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    if (!isKrunalOfferAdmin(auth.user)) {
      return NextResponse.json(
        { error: "Access denied. Only Krunal can delete Offer Letters." },
        { status: 403 }
      );
    }
    const offerId = new URL(req.url).searchParams.get("offerId")?.trim();
    if (!offerId) {
      return NextResponse.json({ error: "offerId is required." }, { status: 400 });
    }
    const offer = await getDoc<OfferLetterRecord>("offerLetters", offerId, true);
    if (!offer) {
      return NextResponse.json({ error: "Offer letter not found." }, { status: 404 });
    }
    await deleteDoc("offerLetters", offerId);
    return NextResponse.json({ success: true }, { status: 200 });
  } catch (error) {
    console.error("DELETE /api/offers error:", error);
    return NextResponse.json({ error: "Failed to delete offer letter." }, { status: 500 });
  }
}

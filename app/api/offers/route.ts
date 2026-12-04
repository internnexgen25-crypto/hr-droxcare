import { NextRequest, NextResponse } from "next/server";
import { deleteDoc, getCollection, getDoc, updateDoc } from "@/lib/localdb";
import { requireAdmin, requireAuth } from "@/lib/authServer";
import {
  createAndSendOfferLetterForUser,
  purgeExpiredOffers,
} from "@/lib/offerLetterService";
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

    // Strictly restrict Offer Letter generation & approvals to Krunal only
    if (!isKrunalOfferAdmin(auth.user)) {
      return NextResponse.json(
        { error: "Access denied. Only Krunal can generate Offer Letters." },
        { status: 403 }
      );
    }

    const body = (await req.json()) as {
      action?: "create_temp_offer" | "issue" | "admin_approve";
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
        status: offer.employeeSignedAt ? "signed" : "approved",
        updatedAt: nowIso,
      };
      await updateDoc("offerLetters", offer.id!, updates as Record<string, unknown>);
      await recordAuditLog({
        editorId: auth.user.id,
        editorName: auth.user.name || KRUNAL_SIGNATORY_NAME,
        employeeCode: offer.temporaryEmployeeId || offer.employeeCode || "—",
        employeeName: offer.employeeName,
        date: nowIso.slice(0, 10),
        field: "Offer Letter Admin Stamp",
        fromState: offer.status,
        toState: String(updates.status),
        changeType: "summary",
      });
      return NextResponse.json(
        {
          success: true,
          offer: { ...offer, ...updates },
          message: "Offer letter stamped with Krunal's Authorized Signatory seal.",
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
          !o.employeeSignedAt &&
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
          stipend: employmentType === "intern" ? totalSalary : undefined,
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
        },
        adminUser: auth.user,
        initialPassword: generateInitialPortalPassword(),
        officeLocation: String(body.officeLocation ?? "").trim() || undefined,
        candidateAddress: String(body.candidateAddress ?? body.address ?? "").trim() || undefined,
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
      return NextResponse.json({ error: "userId or action='create_temp_offer' is required." }, { status: 400 });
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
    return NextResponse.json({ error: "Failed to process offer letter." }, { status: 500 });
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

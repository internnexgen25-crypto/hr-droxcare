import { NextRequest, NextResponse } from "next/server";
import { addDoc, deleteDoc, getCollection, getDoc, updateDoc } from "@/lib/localdb";
import { isValidSignatureDataUrl } from "@/lib/digitalSignature";
import { purgeExpiredOffers } from "@/lib/offerLetterService";
import { getRemainingWorkingDaysInfo, isOfferExpired } from "@/lib/offerValidity";
import {
  decryptPendingPassword,
  generateInitialPortalPassword,
} from "@/lib/onboardingSecret";
import { hashPassword } from "@/lib/password";
import { collectAllEmployeeCodes, generateNextEmployeeCode } from "@/lib/employeeCode";
import { ensurePayslipsForAllEmployees } from "@/lib/payroll";
import { recordAuditLog } from "@/lib/auditLogger";
import type { OfferLetterRecord, User } from "@/lib/types";

export const dynamic = "force-dynamic";

function sanitizeOfferForClient(offer: OfferLetterRecord): OfferLetterRecord {
  const { pendingPasswordEnc: _enc, ...rest } = offer;
  return rest;
}

export async function GET(req: NextRequest) {
  try {
    const token = new URL(req.url).searchParams.get("token")?.trim();
    if (!token) {
      return NextResponse.json({ error: "Offer token is required." }, { status: 400 });
    }

    await purgeExpiredOffers();

    const offers = await getCollection<OfferLetterRecord>("offerLetters", undefined, true);
    const offer = offers.find((o) => o.signToken === token);
    if (!offer) {
      return NextResponse.json(
        {
          error:
            "Offer letter link is invalid, expired (past 5 working days), or already removed. Please contact HR.",
        },
        { status: 404 }
      );
    }

    return NextResponse.json(
      {
        offer: sanitizeOfferForClient(offer),
        validity: getRemainingWorkingDaysInfo(offer),
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("GET /api/offers/sign error:", error);
    return NextResponse.json({ error: "Failed to load offer letter." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      token?: string;
      signedName?: string;
      candidateAddress?: string;
      phone?: string;
      signatureDataUrl?: string;
      approved?: boolean;
    };

    const token = String(body.token ?? "").trim();
    const signedName = String(body.signedName ?? "").trim();
    const candidateAddress = String(body.candidateAddress ?? "").trim();
    const phone = String(body.phone ?? "").trim();
    const signatureDataUrl = String(body.signatureDataUrl ?? "").trim();

    if (!token) {
      return NextResponse.json({ error: "Offer token is required." }, { status: 400 });
    }
    if (!body.approved) {
      return NextResponse.json(
        { error: "Please confirm acceptance of the Offer Letter & Company Rules before signing." },
        { status: 400 }
      );
    }
    if (!signedName) {
      return NextResponse.json({ error: "Please enter your full name." }, { status: 400 });
    }
    if (!isValidSignatureDataUrl(signatureDataUrl)) {
      return NextResponse.json(
        { error: "Please draw or generate a valid digital signature image." },
        { status: 400 }
      );
    }

    const offers = await getCollection<OfferLetterRecord>("offerLetters", undefined, true);
    const offer = offers.find((o) => o.signToken === token);
    if (!offer || !offer.id) {
      return NextResponse.json(
        { error: "Offer letter not found or already deleted after 5 working days expiry." },
        { status: 404 }
      );
    }
    if (offer.status === "signed" && offer.employeeSignedAt) {
      return NextResponse.json(
        {
          error: "This offer letter has already been approved and signed.",
          offer: sanitizeOfferForClient(offer),
        },
        { status: 409 }
      );
    }
    if (offer.status === "revoked") {
      return NextResponse.json(
        { error: "This offer letter has been revoked by HR." },
        { status: 403 }
      );
    }
    if (isOfferExpired(offer)) {
      await purgeExpiredOffers();
      return NextResponse.json(
        {
          error:
            "This Offer Letter has expired (5 working days limit passed) and has been automatically deleted. Please contact HR.",
        },
        { status: 410 }
      );
    }

    const plainPassword =
      decryptPendingPassword(offer.pendingPasswordEnc) || generateInitialPortalPassword();
    const nowIso = new Date().toISOString();

    let resolvedUserId = offer.userId?.trim() || "";
    let resolvedEmpCode = offer.employeeCode?.trim() || "";

    if (!resolvedUserId) {
      // Materialize permanent employee in `users` ONLY NOW upon candidate offer acceptance!
      const allUsers = await getCollection<User>("users", undefined, true);
      const emailNorm = String(offer.employeeEmail ?? "").trim().toLowerCase();
      const existingByEmail = allUsers.find(
        (u) => String(u.email ?? "").trim().toLowerCase() === emailNorm
      );

      if (existingByEmail) {
        resolvedUserId = existingByEmail.id;
        resolvedEmpCode = existingByEmail.employeeCode || resolvedEmpCode;
        await updateDoc("users", resolvedUserId, {
          password: hashPassword(plainPassword),
          offerSigned: true,
          ...(candidateAddress ? { address: candidateAddress } : {}),
          ...(phone ? { phone } : {}),
          updatedAt: nowIso,
        }).catch(() => {});
      } else {
        const monthlyAtt = await getCollection<{ records?: Array<{ employeeCode?: string }> }>(
          "monthlyAttendance"
        ).catch(() => []);
        const existingCodes = collectAllEmployeeCodes({
          users: allUsers,
          monthlyAttendance: monthlyAtt,
        });
        const employmentType = offer.employmentType === "intern" ? "intern" : "employee";
        const role = offer.pendingRole === "admin" ? "admin" : "employee";
        if (
          !resolvedEmpCode ||
          resolvedEmpCode === "—" ||
          resolvedEmpCode.toUpperCase() === "AUTO" ||
          existingCodes.has(resolvedEmpCode.toLowerCase())
        ) {
          resolvedEmpCode = generateNextEmployeeCode({
            existingCodes,
            employmentType,
            role,
          });
        }

        const policiesDoc = await getDoc<{ annualLeaves?: number }>("policies", "default").catch(
          () => null
        );
        const defaultLeaves =
          typeof policiesDoc?.annualLeaves === "number" && policiesDoc.annualLeaves > 0
            ? policiesDoc.annualLeaves
            : 22;
        const resolvedLeaves =
          typeof offer.pendingTotalLeaves === "number" && offer.pendingTotalLeaves >= 0
            ? offer.pendingTotalLeaves
            : defaultLeaves;

        // Clean any old deletedAccounts entry for this email
        try {
          const deletedAccounts = await getCollection<{ id: string; email: string }>(
            "deletedAccounts"
          );
          for (const d of deletedAccounts) {
            if (String(d.email ?? "").trim().toLowerCase() === emailNorm) {
              await deleteDoc("deletedAccounts", d.id);
            }
          }
        } catch {
          // ignore
        }

        const newUserDoc: Record<string, unknown> = {
          name: offer.employeeName,
          employeeCode: resolvedEmpCode,
          empCode: resolvedEmpCode,
          temporaryEmployeeId: offer.temporaryEmployeeId || "",
          email: emailNorm,
          password: hashPassword(plainPassword),
          role,
          employmentType,
          ...(employmentType === "intern" ? { stipend: offer.stipend ?? offer.grossSalary } : {}),
          ...(candidateAddress || offer.candidateAddress
            ? { address: candidateAddress || offer.candidateAddress }
            : {}),
          ...(offer.officeLocation ? { officeLocation: offer.officeLocation } : {}),
          ...(phone ? { phone } : {}),
          offerSigned: true,
          dateOfJoining: offer.dateOfJoining || nowIso.slice(0, 10),
          doj: offer.dateOfJoining || nowIso.slice(0, 10),
          designation: offer.designation || "",
          department: offer.department || "Nexgen",
          bankAccount: offer.pendingBankAccount || "",
          ifscCode: offer.pendingIfscCode || "",
          basicSalary: offer.basicSalary,
          basic: offer.basicSalary,
          hra: offer.hra,
          otherAllowances: offer.otherAllowances,
          other: offer.otherAllowances,
          salary: offer.grossSalary,
          totalLeaves: resolvedLeaves,
          leavesTaken: 0,
          absentDays: 0,
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        resolvedUserId = await addDoc("users", newUserDoc);

        try {
          await ensurePayslipsForAllEmployees();
        } catch (attErr) {
          console.warn("Could not sync newly onboarded employee with payslips:", attErr);
        }
      }
    } else {
      await updateDoc("users", resolvedUserId, {
        password: hashPassword(plainPassword),
        offerSigned: true,
        ...(candidateAddress ? { address: candidateAddress } : {}),
        ...(phone ? { phone } : {}),
        updatedAt: nowIso,
      }).catch((err) => {
        console.warn("Failed to activate user password on offer sign:", err);
      });
    }

    const updatedOffer: OfferLetterRecord = {
      ...offer,
      userId: resolvedUserId,
      isPendingCandidate: false,
      employeeCode: resolvedEmpCode || offer.employeeCode,
      ...(candidateAddress ? { candidateAddress } : {}),
      status: "signed",
      employeeSignatureName: signedName,
      employeeSignatureDataUrl: signatureDataUrl,
      employeeSignedAt: nowIso,
      pendingPasswordEnc: "",
      updatedAt: nowIso,
    };

    await updateDoc("offerLetters", offer.id, {
      userId: resolvedUserId,
      isPendingCandidate: false,
      employeeCode: resolvedEmpCode || offer.employeeCode,
      ...(candidateAddress ? { candidateAddress } : {}),
      status: "signed",
      employeeSignatureName: signedName,
      employeeSignatureDataUrl: signatureDataUrl,
      employeeSignedAt: nowIso,
      pendingPasswordEnc: "",
      credentialsEmailSent: false,
      updatedAt: nowIso,
    });

    await recordAuditLog({
      editorId: resolvedUserId,
      editorName: signedName,
      employeeCode: resolvedEmpCode || updatedOffer.temporaryEmployeeId || "—",
      employeeName: updatedOffer.employeeName,
      date: nowIso.slice(0, 10),
      field: "Offer Accepted & Employee Onboarded",
      fromState: `temp (${updatedOffer.temporaryEmployeeId || "pending"})`,
      toState: `employee portal active (${resolvedEmpCode})`,
      changeType: "summary",
    });

    return NextResponse.json(
      {
        success: true,
        offer: sanitizeOfferForClient({
          ...updatedOffer,
          credentialsEmailSent: false,
        }),
        validity: getRemainingWorkingDaysInfo(updatedOffer),
        activatedCredentials: {
          email: updatedOffer.employeeEmail,
          password: plainPassword,
          employeeCode: resolvedEmpCode || updatedOffer.employeeCode || "—",
        },
        message: `Offer Letter signed! You are now added to the Employee Portal (Code: ${resolvedEmpCode || "—"}).`,
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("POST /api/offers/sign error:", error);
    return NextResponse.json({ error: "Failed to complete digital signature." }, { status: 500 });
  }
}

import { NextRequest, NextResponse } from "next/server";
import { getCollection, getDoc } from "@/lib/localdb";
import { computeDocumentSealHash, normalizeVerificationCode } from "@/lib/digitalSignature";
import type { DigitalSignatureConfig, OfferLetterRecord, WarningLetterRecord } from "@/lib/types";

export const dynamic = "force-dynamic";

/**
 * GET /api/signatures/verify?code=DXC-OFR-XXXXXX
 * Public / portal verification endpoint verifying Admin Digital Signature IDs,
 * Offer Letters, and Warning Letters against Firestore records & HMAC seals.
 */
export async function GET(req: NextRequest) {
  try {
    const rawCode = new URL(req.url).searchParams.get("code") || "";
    const code = normalizeVerificationCode(rawCode);
    if (!code) {
      return NextResponse.json({ error: "Verification code is required." }, { status: 400 });
    }

    // 1. Check Official Admin Digital Signature Certificate
    const sigConfig = await getDoc<DigitalSignatureConfig>("hrSignatures", "default");
    if (sigConfig && normalizeVerificationCode(sigConfig.signatureId) === code) {
      return NextResponse.json({
        verified: true,
        kind: "admin_signature",
        certificateId: sigConfig.signatureId,
        signatoryName: sigConfig.signatoryName,
        signatoryTitle: sigConfig.signatoryTitle,
        signatureDataUrl: sigConfig.signatureDataUrl,
        updatedAt: sigConfig.updatedAt,
        updatedBy: sigConfig.updatedBy,
      });
    }

    // 2. Check Issued Offer Letters
    const offers = await getCollection<OfferLetterRecord>("offerLetters");
    const matchedOffer = offers.find(
      (o) => normalizeVerificationCode(o.verificationCode) === code
    );
    if (matchedOffer) {
      const expectedSeal = computeDocumentSealHash({
        type: "OFFER_LETTER",
        verificationCode: matchedOffer.verificationCode,
        userId: matchedOffer.userId,
        employeeEmail: matchedOffer.employeeEmail,
        grossSalary: matchedOffer.grossSalary,
        dateOfJoining: matchedOffer.dateOfJoining || "",
        adminSignatureCode: matchedOffer.adminSignatureCode || "",
      });
      const sealValid = expectedSeal === matchedOffer.sealHash;
      return NextResponse.json({
        verified: sealValid,
        sealValid,
        kind: "offer_letter",
        certificateId: matchedOffer.verificationCode,
        status: matchedOffer.status,
        employeeName: matchedOffer.employeeName,
        employeeCode: matchedOffer.employeeCode,
        designation: matchedOffer.designation,
        department: matchedOffer.department,
        dateOfJoining: matchedOffer.dateOfJoining,
        grossSalary: matchedOffer.grossSalary,
        annualCtc: matchedOffer.annualCtc,
        signatoryName: matchedOffer.adminSignatoryName || matchedOffer.adminApprovedBy,
        signatoryTitle: matchedOffer.adminSignatoryTitle || "Authorized HR Signatory",
        adminSignatureCode: matchedOffer.adminSignatureCode,
        employeeSignedAt: matchedOffer.employeeSignedAt || null,
        employeeSignatureName: matchedOffer.employeeSignatureName || null,
        issuedAt: matchedOffer.createdAt,
      });
    }

    // 3. Check Issued Warning Letters
    const warnings = await getCollection<WarningLetterRecord>("warningLetters");
    const matchedWarning = warnings.find(
      (w) => normalizeVerificationCode(w.verificationCode) === code
    );
    if (matchedWarning) {
      const expectedSeal = computeDocumentSealHash({
        type: "WARNING_LETTER",
        verificationCode: matchedWarning.verificationCode,
        userId: matchedWarning.userId,
        warningLevel: matchedWarning.warningLevel,
        subject: matchedWarning.subject,
        incidentDate: matchedWarning.incidentDate,
        adminSignatureCode: matchedWarning.adminSignatureCode || "",
      });
      const sealValid = expectedSeal === matchedWarning.sealHash;
      return NextResponse.json({
        verified: sealValid,
        sealValid,
        kind: "warning_letter",
        certificateId: matchedWarning.verificationCode,
        warningLevel: matchedWarning.warningLevel,
        subject: matchedWarning.subject,
        incidentDate: matchedWarning.incidentDate,
        employeeName: matchedWarning.employeeName,
        employeeCode: matchedWarning.employeeCode,
        designation: matchedWarning.designation,
        department: matchedWarning.department,
        signatoryName: matchedWarning.adminSignatoryName || matchedWarning.issuedBy,
        signatoryTitle: matchedWarning.adminSignatoryTitle || "Authorized HR Signatory",
        adminSignatureCode: matchedWarning.adminSignatureCode,
        acknowledgedByEmployee: Boolean(matchedWarning.acknowledgedByEmployee),
        acknowledgedAt: matchedWarning.acknowledgedAt || null,
        issuedAt: matchedWarning.issuedAt,
      });
    }

    return NextResponse.json(
      { verified: false, error: `No verified Droxcare signature or document matches code "${code}".` },
      { status: 404 }
    );
  } catch (error) {
    console.error("GET /api/signatures/verify error:", error);
    return NextResponse.json({ error: "Verification lookup failed." }, { status: 500 });
  }
}

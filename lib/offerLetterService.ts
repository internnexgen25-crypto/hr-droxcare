import { randomBytes } from "crypto";
import { addDoc, getDoc } from "@/lib/localdb";
import { computeDocumentSealHash, generateVerificationCode } from "@/lib/digitalSignature";
import { createOfferLetterPdfBytes } from "@/lib/hrLettersPdf";
import { sendOfferLetterEmail } from "@/lib/emailService";
import { resolveSalaryConfig } from "@/lib/salaryBreakdown";
import { encryptPendingPassword } from "@/lib/onboardingSecret";
import { recordAuditLog } from "@/lib/auditLogger";
import type { DigitalSignatureConfig, OfferLetterRecord, User } from "@/lib/types";

export function buildOfferUrls(signToken: string, verificationCode: string) {
  const baseUrl = (process.env.NEXT_PUBLIC_BASE_URL || "https://hrdroxcare.vercel.app").replace(
    /\/$/,
    ""
  );
  return {
    signUrl: `${baseUrl}/offer/${encodeURIComponent(signToken)}`,
    signupUrl: `${baseUrl}/signup`,
    loginUrl: `${baseUrl}/login`,
    verifyUrl: `${baseUrl}/verify?code=${encodeURIComponent(verificationCode)}`,
  };
}

/**
 * Generates an official Offer Letter record with optional Admin Digital Signature,
 * builds its PDF, saves to Firestore `offerLetters`, logs an audit event, and dispatches
 * the Offer Letter email with Approve & Sign link.
 */
export async function createAndSendOfferLetterForUser(params: {
  user: User;
  adminUser: { id: string; name?: string; email?: string };
  initialPassword?: string;
}): Promise<{
  offer: OfferLetterRecord;
  emailSent: boolean;
  emailError?: string;
}> {
  const { user, adminUser, initialPassword } = params;
  const sigConfig = await getDoc<DigitalSignatureConfig>("hrSignatures", "default").catch(
    () => null
  );

  const sal = resolveSalaryConfig(user);
  const employmentType = user.employmentType === "intern" ? "intern" : "employee";
  const basicSalary = Math.round(sal.basic);
  const hra = employmentType === "intern" ? 0 : Math.round(sal.hra);
  const otherAllowances = employmentType === "intern" ? 0 : Math.round(sal.other);
  const grossSalary = basicSalary + hra + otherAllowances;
  const annualCtc = grossSalary * 12;

  const nowIso = new Date().toISOString();
  const verificationCode = generateVerificationCode("OFR", `${user.id}:${user.email}`);
  const signToken = randomBytes(24).toString("hex");
  const empCode = user.employeeCode || user.empCode || "—";

  const sealHash = computeDocumentSealHash({
    type: "OFFER_LETTER",
    verificationCode,
    userId: user.id,
    employeeEmail: user.email,
    grossSalary,
    dateOfJoining: user.dateOfJoining || user.doj || "",
    adminSignatureCode: sigConfig?.signatureId || "",
  });

  const baseRecord: OfferLetterRecord = {
    userId: user.id,
    employeeName: user.name,
    employeeEmail: user.email,
    employeeCode: empCode,
    designation: user.designation || (employmentType === "intern" ? "Intern" : "Associate"),
    department: user.department || "General",
    dateOfJoining: user.dateOfJoining || user.doj || nowIso.slice(0, 10),
    employmentType,
    stipend: employmentType === "intern" ? grossSalary : undefined,
    basicSalary,
    hra,
    otherAllowances,
    grossSalary,
    annualCtc,
    status: "pending_signature",
    verificationCode,
    sealHash,
    signToken,
    adminApprovedBy: adminUser.name || "HR Administration",
    adminApprovedAt: nowIso,
    adminSignatoryName: sigConfig?.signatoryName || adminUser.name || "HR Administrator",
    adminSignatoryTitle: sigConfig?.signatoryTitle || "Authorized HR Signatory",
    adminSignatureUrl: sigConfig?.signatureDataUrl || "",
    adminSignatureCode: sigConfig?.signatureId || "",
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const pdfBytes = await createOfferLetterPdfBytes(baseRecord);
  const { signUrl, signupUrl, verifyUrl } = buildOfferUrls(signToken, verificationCode);

  const emailRes = await sendOfferLetterEmail({
    employeeName: user.name,
    employeeEmail: user.email,
    designation: baseRecord.designation,
    department: baseRecord.department,
    dateOfJoining: baseRecord.dateOfJoining,
    employmentType,
    grossSalary,
    annualCtc,
    verificationCode,
    signUrl,
    signupUrl,
    verifyUrl,
    adminName: baseRecord.adminSignatoryName,
    adminEmail: adminUser.email,
    pdfBytes,
  });

  const pendingPasswordEnc = initialPassword ? encryptPendingPassword(initialPassword) : "";
  const toPersist: OfferLetterRecord = {
    ...baseRecord,
    ...(pendingPasswordEnc ? { pendingPasswordEnc } : {}),
    emailSent: emailRes.success,
    emailError: emailRes.error || "",
  };

  const offerId = await addDoc("offerLetters", toPersist as unknown as Record<string, unknown>);
  await recordAuditLog({
    editorId: adminUser.id || "admin",
    editorName: adminUser.name || "Administrator",
    employeeCode: empCode,
    employeeName: user.name,
    date: nowIso.slice(0, 10),
    field: "Offer Letter Issued",
    fromState: "new hire",
    toState: `${verificationCode} (Email ${emailRes.success ? "sent" : "failed"})`,
    changeType: "summary",
  });

  const { pendingPasswordEnc: _enc, ...safeOffer } = toPersist;
  return {
    offer: { ...safeOffer, id: offerId },
    emailSent: emailRes.success,
    emailError: emailRes.error,
  };
}

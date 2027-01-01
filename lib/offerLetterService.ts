import { randomBytes } from "crypto";
import { addDoc, deleteDoc, getCollection, getDoc, updateDoc } from "@/lib/localdb";
import { computeDocumentSealHash, generateVerificationCode } from "@/lib/digitalSignature";
import { createOfferLetterPdfBytes } from "@/lib/hrLettersPdf";
import { sendOfferLetterEmail } from "@/lib/emailService";
import { resolveSalaryConfig } from "@/lib/salaryBreakdown";
import {
  decryptPendingPassword,
  encryptPendingPassword,
  generateInitialPortalPassword,
} from "@/lib/onboardingSecret";
import { hashPassword } from "@/lib/password";
import { collectAllEmployeeCodes, generateNextEmployeeCode } from "@/lib/employeeCode";
import { ensurePayslipsForAllEmployees } from "@/lib/payroll";
import { recordAuditLog } from "@/lib/auditLogger";
import {
  DEFAULT_OFFER_VALIDITY_WORKING_DAYS,
  DEFAULT_OFFICE_LOCATION,
  DEFAULT_PROBATION_MONTHS,
  KRUNAL_SIGNATORY_NAME,
  KRUNAL_SIGNATORY_TITLE,
  addWorkingDaysIst,
  isOfferExpired,
} from "@/lib/offerValidity";
import type { DigitalSignatureConfig, OfferLetterRecord, User } from "@/lib/types";

export function buildOfferUrls(
  signToken: string,
  verificationCode: string,
  temporaryEmployeeId?: string
) {
  const baseUrl = "https://hrdroxcare.vercel.app";
  const onboardingQuery = temporaryEmployeeId
    ? `?tempId=${encodeURIComponent(temporaryEmployeeId)}`
    : "";
  return {
    signUrl: `${baseUrl}/offer/${encodeURIComponent(signToken)}`,
    onboardingUrl: `${baseUrl}/onboarding${onboardingQuery}`,
    signupUrl: `${baseUrl}/onboarding${onboardingQuery}`,
    loginUrl: `${baseUrl}/`,
    verifyUrl: `${baseUrl}/verify?code=${encodeURIComponent(verificationCode)}`,
  };
}

/**
 * Generates the next unique Temporary Employee ID (e.g., TMP-2026-001)
 * that new joinees enter on the Onboarding page to view & sign their Offer Letter.
 */
export function generateTemporaryEmployeeId(
  existingOffers: Array<{ temporaryEmployeeId?: string }>,
  existingUsers: Array<{ temporaryEmployeeId?: string }> = []
): string {
  const year = new Date().getFullYear();
  const prefix = `TMP-${year}-`;
  let maxSeq = 0;
  const used = new Set<string>();

  for (const item of [...existingOffers, ...existingUsers]) {
    const raw = String(item.temporaryEmployeeId ?? "").trim().toUpperCase();
    if (!raw) continue;
    used.add(raw);
    if (raw.startsWith(prefix)) {
      const n = Number.parseInt(raw.slice(prefix.length), 10);
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
  }

  let next = maxSeq + 1;
  while (used.has(`${prefix}${String(next).padStart(3, "0")}`)) {
    next += 1;
  }
  return `${prefix}${String(next).padStart(3, "0")}`;
}

export function generateOfferRefNumber(
  existingOffers: Array<{ refNumber?: string }>
): string {
  const now = new Date();
  const yr = now.getFullYear();
  const mo = now.getMonth() + 1; // 1..12
  const fyStart = mo >= 4 ? yr % 100 : (yr - 1) % 100;
  const fyEnd = (fyStart + 1) % 100;
  const fySuffix = `${String(fyStart).padStart(2, "0")}-${String(fyEnd).padStart(2, "0")}`;
  const prefix = "NCES/HRD/";
  let maxSeq = 0;
  for (const item of existingOffers) {
    const raw = String(item.refNumber ?? "").trim().toUpperCase();
    const match = raw.match(/^NCES\/HR(?:D)?\/(\d+)/);
    if (match) {
      const n = Number.parseInt(match[1], 10);
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
  }
  return `${prefix}${String(maxSeq + 1).padStart(3, "0")}/${fySuffix}`;
}

const PURGE_EXPIRED_THROTTLE_MS = 10 * 60_000;
const globalOfferPurge = globalThis as unknown as {
  __hrOfferPurgeAt?: number;
};

/**
 * Automatically purges any unsigned Offer Letters whose 5-working-day validity has expired
 * and cleans up their un-onboarded provisional user accounts (offerSigned === false).
 */
export async function purgeExpiredOffers(now = new Date(), force = false): Promise<{
  deletedOfferIds: string[];
  deletedTempIds: string[];
  deletedUserIds: string[];
}> {
  const deletedOfferIds: string[] = [];
  const deletedTempIds: string[] = [];
  const deletedUserIds: string[] = [];

  const nowMs = now.getTime();
  if (!force && globalOfferPurge.__hrOfferPurgeAt && nowMs - globalOfferPurge.__hrOfferPurgeAt < PURGE_EXPIRED_THROTTLE_MS) {
    return { deletedOfferIds, deletedTempIds, deletedUserIds };
  }

  try {
    const offers = await getCollection<OfferLetterRecord>("offerLetters", undefined, force);
    globalOfferPurge.__hrOfferPurgeAt = nowMs;
    const expiredOffers = offers.filter((o) => Boolean(o.id) && isOfferExpired(o, now));
    if (expiredOffers.length === 0) {
      return { deletedOfferIds, deletedTempIds, deletedUserIds };
    }

    const users = await getCollection<User>("users");
    const userById = new Map(users.map((u) => [u.id, u]));

    for (const offer of expiredOffers) {
      if (!offer.id) continue;
      await deleteDoc("offerLetters", offer.id).catch(() => {});
      deletedOfferIds.push(offer.id);
      if (offer.temporaryEmployeeId) {
        deletedTempIds.push(offer.temporaryEmployeeId);
      }

      if (offer.userId) {
        const linkedUser = userById.get(offer.userId);
        // Only auto-delete un-activated onboarding candidates (never active/existing staff)
        if (
          linkedUser &&
          linkedUser.role !== "admin" &&
          linkedUser.offerSigned === false &&
          !linkedUser.isExEmployee
        ) {
          await deleteDoc("users", linkedUser.id).catch(() => {});
          deletedUserIds.push(linkedUser.id);
        }
      }

      await recordAuditLog({
        editorId: "system",
        editorName: "Auto-Cleanup (5 Working Days Expiry)",
        employeeCode: offer.temporaryEmployeeId || offer.employeeCode || "—",
        employeeName: offer.employeeName,
        date: now.toISOString().slice(0, 10),
        field: "Expired Offer Auto-Deleted",
        fromState: `pending (${offer.temporaryEmployeeId || offer.verificationCode})`,
        toState: "auto-deleted after 5 working days unsigned",
        changeType: "summary",
      }).catch(() => {});
    }
  } catch (err) {
    console.warn("purgeExpiredOffers warning:", err);
  }

  return { deletedOfferIds, deletedTempIds, deletedUserIds };
}

export interface OfferCandidateInput {
  id?: string;
  name: string;
  email: string;
  employeeCode?: string;
  empCode?: string;
  temporaryEmployeeId?: string;
  designation?: string;
  department?: string;
  dateOfJoining?: string;
  doj?: string;
  employmentType?: "employee" | "intern";
  stipend?: number;
  basicSalary?: number;
  basic?: number;
  hra?: number;
  otherAllowances?: number;
  other?: number;
  salary?: number;
  address?: string;
  officeLocation?: string;
  role?: "employee" | "admin";
  totalLeaves?: number;
  bankAccount?: string;
  ifscCode?: string;
  customClauses?: string;
}

/**
 * Core generator for official 2-page Offer Letters (with Temporary Employee ID & 5-working-day validity).
 * When `isPendingCandidate` is true (`!candidate.id`), NO user row is created yet — the employee
 * stays strictly in Temp Stage until they accept & sign on the Onboarding Portal.
 */
export async function createAndSendOfferLetterForUser(params: {
  user: OfferCandidateInput;
  adminUser: { id: string; name?: string; email?: string };
  initialPassword?: string;
  officeLocation?: string;
  candidateAddress?: string;
  customClauses?: string;
  sendEmail?: boolean;
}): Promise<{
  offer: OfferLetterRecord;
  emailSent: boolean;
  emailError?: string;
}> {
  const { user, adminUser, initialPassword, sendEmail = false } = params;
  const isExistingUser = Boolean(user.id);
  const [sigConfig, existingOffers, existingUsers] = await Promise.all([
    getDoc<DigitalSignatureConfig>("hrSignatures", "default").catch(() => null),
    getCollection<OfferLetterRecord>("offerLetters", undefined, true).catch(() => []),
    getCollection<User>("users", undefined, true).catch(() => []),
  ]);

  const sal = resolveSalaryConfig(user as unknown as User);
  const employmentType = user.employmentType === "intern" ? "intern" : "employee";
  const basicSalary = Math.round(sal.basic);
  const hra = employmentType === "intern" ? 0 : Math.round(sal.hra);
  const otherAllowances = employmentType === "intern" ? 0 : Math.round(sal.other);
  const grossSalary = basicSalary + hra + otherAllowances;
  const annualCtc = grossSalary * 12;

  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAtIso = addWorkingDaysIst(now, DEFAULT_OFFER_VALIDITY_WORKING_DAYS).toISOString();
  const verificationCode = generateVerificationCode("OFR", `${user.id || "temp"}:${user.email}`);
  const signToken = randomBytes(24).toString("hex");
  const empCode = user.employeeCode || user.empCode || "AUTO";
  const temporaryEmployeeId =
    user.temporaryEmployeeId?.trim() || generateTemporaryEmployeeId(existingOffers, existingUsers);
  const refNumber = generateOfferRefNumber(existingOffers);
  const resolvedLocation =
    params.officeLocation?.trim() || user.officeLocation?.trim() || DEFAULT_OFFICE_LOCATION;
  const resolvedAddress =
    params.candidateAddress?.trim() || user.address?.trim() || user.email || "";

  const sealHash = computeDocumentSealHash({
    type: "OFFER_LETTER",
    verificationCode,
    temporaryEmployeeId,
    refNumber,
    userId: user.id || temporaryEmployeeId,
    employeeEmail: user.email,
    grossSalary,
    dateOfJoining: user.dateOfJoining || user.doj || "",
    adminSignatureCode: sigConfig?.signatureId || "",
  });

  const baseRecord: OfferLetterRecord = {
    userId: user.id || "",
    isPendingCandidate: !isExistingUser,
    temporaryEmployeeId,
    refNumber,
    employeeName: user.name,
    employeeEmail: user.email,
    candidateAddress: resolvedAddress,
    officeLocation: resolvedLocation,
    employeeCode: empCode,
    designation: user.designation || (employmentType === "intern" ? "Intern" : "Associate"),
    department: user.department || "General",
    dateOfJoining: user.dateOfJoining || user.doj || nowIso.slice(0, 10),
    employmentType,
    ...(employmentType === "intern" ? { stipend: grossSalary } : {}),
    basicSalary,
    hra,
    otherAllowances,
    grossSalary,
    annualCtc,
    probationMonths: DEFAULT_PROBATION_MONTHS,
    workingDaysValidity: DEFAULT_OFFER_VALIDITY_WORKING_DAYS,
    expiresAt: expiresAtIso,
    ...(!isExistingUser
      ? {
          pendingRole: user.role === "admin" ? "admin" : "employee",
          ...(typeof user.totalLeaves === "number" ? { pendingTotalLeaves: user.totalLeaves } : {}),
          pendingBankAccount: user.bankAccount || "",
          pendingIfscCode: user.ifscCode || "",
        }
      : {}),
    ...(params.customClauses?.trim() || user.customClauses?.trim()
      ? { customClauses: (params.customClauses ?? user.customClauses ?? "").trim() }
      : {}),
    status: "pending_signature",
    verificationCode,
    sealHash,
    signToken,
    adminApprovedBy: adminUser.name || KRUNAL_SIGNATORY_NAME,
    adminApprovedAt: nowIso,
    adminSignatoryName: KRUNAL_SIGNATORY_NAME,
    adminSignatoryTitle: KRUNAL_SIGNATORY_TITLE,
    adminSignatureUrl: sigConfig?.signatureDataUrl || "",
    adminSignatureCode: sigConfig?.signatureId || "",
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  if (isExistingUser && user.id && !user.temporaryEmployeeId) {
    await updateDoc("users", user.id, {
      temporaryEmployeeId,
      officeLocation: resolvedLocation,
      ...(resolvedAddress && resolvedAddress !== user.email ? { address: resolvedAddress } : {}),
    }).catch(() => {});
  }

  let emailRes: { success: boolean; error?: string } = { success: false };
  if (sendEmail) {
    const pdfBytes = await createOfferLetterPdfBytes(baseRecord);
    const { signUrl, onboardingUrl, verifyUrl } = buildOfferUrls(
      signToken,
      verificationCode,
      temporaryEmployeeId
    );
    emailRes = await sendOfferLetterEmail({
      employeeName: user.name,
      employeeEmail: user.email,
      temporaryEmployeeId,
      refNumber,
      officeLocation: resolvedLocation,
      expiresAt: expiresAtIso,
      designation: baseRecord.designation,
      department: baseRecord.department,
      dateOfJoining: baseRecord.dateOfJoining,
      employmentType,
      grossSalary,
      annualCtc,
      verificationCode,
      signUrl,
      signupUrl: onboardingUrl,
      verifyUrl,
      adminName: baseRecord.adminSignatoryName,
      adminEmail: adminUser.email,
      pdfBytes,
    });
  }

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
    editorName: adminUser.name || KRUNAL_SIGNATORY_NAME,
    employeeCode: temporaryEmployeeId,
    employeeName: user.name,
    date: nowIso.slice(0, 10),
    field: isExistingUser ? "Offer Letter Generated" : "Temporary Onboarding Offer Generated",
    fromState: "temp offer",
    toState: `${temporaryEmployeeId} | ${refNumber} (No email sent — PDF ready)`,
    changeType: "summary",
  });

  const { pendingPasswordEnc: _enc, ...safeOffer } = toPersist;
  return {
    offer: { ...safeOffer, id: offerId },
    emailSent: emailRes.success,
    emailError: emailRes.error,
  };
}

/**
 * Promotes a candidate-accepted Offer Letter into a permanent Employee Portal account
 * (`users` + Attendance + Payroll) ONLY AFTER Krunal clicks Approve in the Admin Panel.
 */
export async function materializeApprovedEmployeeFromOffer(params: {
  offer: OfferLetterRecord;
  approverName?: string;
  overrideEmployeeCode?: string;
}): Promise<{
  updatedOffer: OfferLetterRecord;
  activatedCredentials: {
    email: string;
    password: string;
    employeeCode: string;
  };
}> {
  const { offer, approverName, overrideEmployeeCode } = params;
  if (!offer.id) {
    throw new Error("Offer ID is missing.");
  }

  const plainPassword =
    decryptPendingPassword(offer.pendingPasswordEnc) || generateInitialPortalPassword();
  const nowIso = new Date().toISOString();
  const emailNorm = String(offer.employeeEmail ?? "").trim().toLowerCase();

  let resolvedUserId = offer.userId?.trim() || "";
  let resolvedEmpCode = overrideEmployeeCode?.trim() || offer.employeeCode?.trim() || "";

  if (!resolvedUserId) {
    const allUsers = await getCollection<User>("users", undefined, true);
    const existingByEmail = allUsers.find(
      (u) => String(u.email ?? "").trim().toLowerCase() === emailNorm
    );

    if (existingByEmail) {
      resolvedUserId = existingByEmail.id;
      resolvedEmpCode = existingByEmail.employeeCode || resolvedEmpCode;
      await updateDoc("users", resolvedUserId, {
        password: hashPassword(plainPassword),
        offerSigned: true,
        ...(offer.candidateAddress ? { address: offer.candidateAddress } : {}),
        ...(offer.officeLocation ? { officeLocation: offer.officeLocation } : {}),
        updatedAt: nowIso,
      }).catch(() => {});
    } else {
      const monthlyAtt = await getCollection<{ records?: Array<{ employeeCode?: string }> }>(
        "monthlyAttendance",
        undefined,
        true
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
        (!overrideEmployeeCode && existingCodes.has(resolvedEmpCode.toLowerCase()))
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
        ...(offer.candidateAddress ? { address: offer.candidateAddress } : {}),
        ...(offer.officeLocation ? { officeLocation: offer.officeLocation } : {}),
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
        console.warn("Could not sync newly approved employee with payslips:", attErr);
      }
    }
  } else {
    await updateDoc("users", resolvedUserId, {
      password: hashPassword(plainPassword),
      offerSigned: true,
      updatedAt: nowIso,
    }).catch(() => {});
  }

  const finalUpdates: Partial<OfferLetterRecord> = {
    userId: resolvedUserId,
    isPendingCandidate: false,
    employeeCode: resolvedEmpCode || offer.employeeCode,
    status: "signed",
    adminFinalApproved: true,
    adminFinalApprovedBy: approverName || KRUNAL_SIGNATORY_NAME,
    adminFinalApprovedAt: nowIso,
    pendingPasswordEnc: "",
    credentialsEmailSent: false,
    updatedAt: nowIso,
  };

  await updateDoc("offerLetters", offer.id, finalUpdates as Record<string, unknown>);

  await recordAuditLog({
    editorId: resolvedUserId,
    editorName: approverName || KRUNAL_SIGNATORY_NAME,
    employeeCode: resolvedEmpCode || offer.temporaryEmployeeId || "—",
    employeeName: offer.employeeName,
    date: nowIso.slice(0, 10),
    field: "Offer Approved & Added to Employee Portal",
    fromState: `candidate_accepted (${offer.temporaryEmployeeId || "temp"})`,
    toState: `employee active (${resolvedEmpCode})`,
    changeType: "summary",
  }).catch(() => {});

  const { pendingPasswordEnc: _enc, ...restOffer } = {
    ...offer,
    ...finalUpdates,
  };

  return {
    updatedOffer: restOffer,
    activatedCredentials: {
      email: offer.employeeEmail,
      password: plainPassword,
      employeeCode: resolvedEmpCode || offer.employeeCode || "—",
    },
  };
}

/**
 * Generates and emails the official 2-page Offer Letter PDF for an existing Offer Letter record
 * when Krunal clicks the "Send Email" button.
 */
export async function sendExistingOfferLetterEmail(params: {
  offerId: string;
  adminUser: { id: string; name?: string; email?: string };
}): Promise<{
  offer: OfferLetterRecord;
  emailSent: boolean;
  sentTo?: string;
  emailError?: string;
}> {
  const { offerId, adminUser } = params;
  const offer = await getDoc<OfferLetterRecord>("offerLetters", offerId, true);
  if (!offer || !offer.id) {
    throw new Error("Offer letter not found.");
  }
  if (offer.status === "revoked") {
    throw new Error("Cannot email a revoked offer letter.");
  }
  if (isOfferExpired(offer)) {
    throw new Error("This offer letter has expired after 5 working days.");
  }
  if (!offer.employeeEmail || !offer.employeeEmail.includes("@")) {
    throw new Error("Candidate email address is missing or invalid.");
  }

  const pdfBytes = await createOfferLetterPdfBytes(offer);
  const { signUrl, onboardingUrl, verifyUrl } = buildOfferUrls(
    offer.signToken,
    offer.verificationCode,
    offer.temporaryEmployeeId
  );

  const emailRes = await sendOfferLetterEmail({
    employeeName: offer.employeeName,
    employeeEmail: offer.employeeEmail,
    temporaryEmployeeId: offer.temporaryEmployeeId,
    refNumber: offer.refNumber,
    officeLocation: offer.officeLocation || DEFAULT_OFFICE_LOCATION,
    expiresAt: offer.expiresAt,
    designation: offer.designation,
    department: offer.department,
    dateOfJoining: offer.dateOfJoining,
    employmentType: offer.employmentType === "intern" ? "intern" : "employee",
    grossSalary: Number(offer.grossSalary) || 0,
    annualCtc: Number(offer.annualCtc) || 0,
    verificationCode: offer.verificationCode,
    signUrl,
    signupUrl: onboardingUrl,
    verifyUrl,
    adminName: offer.adminSignatoryName || adminUser.name || KRUNAL_SIGNATORY_NAME,
    adminEmail: adminUser.email,
    pdfBytes,
  });

  const nowIso = new Date().toISOString();
  const updates: Partial<OfferLetterRecord> = {
    emailSent: emailRes.success || Boolean(offer.emailSent),
    ...(emailRes.success ? { emailSentAt: nowIso, emailError: "" } : { emailError: emailRes.error || "Email dispatch failed." }),
    updatedAt: nowIso,
  };

  await updateDoc("offerLetters", offer.id, updates as Record<string, unknown>);

  if (emailRes.success) {
    await recordAuditLog({
      editorId: adminUser.id || "admin",
      editorName: adminUser.name || KRUNAL_SIGNATORY_NAME,
      employeeCode: offer.temporaryEmployeeId || offer.employeeCode || "—",
      employeeName: offer.employeeName,
      date: nowIso.slice(0, 10),
      field: "Offer Letter Email Sent",
      fromState: offer.refNumber || offer.verificationCode,
      toState: `Emailed to ${emailRes.sentTo || offer.employeeEmail}`,
      changeType: "summary",
    }).catch(() => {});
  }

  const { pendingPasswordEnc: _enc, ...safeOffer } = {
    ...offer,
    ...updates,
  };

  return {
    offer: safeOffer,
    emailSent: emailRes.success,
    sentTo: emailRes.sentTo,
    emailError: emailRes.error,
  };
}

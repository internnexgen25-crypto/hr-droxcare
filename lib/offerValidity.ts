export const NEXGEN_ENTITY_NAME = "NEXGEN CONSUMER ELECTRONIC SERVICES PVT. LTD.";
export const DEFAULT_OFFICE_LOCATION = "Malad West, Mumbai";
export const DEFAULT_OFFER_VALIDITY_WORKING_DAYS = 5;
export const DEFAULT_PROBATION_MONTHS = 6;
export const KRUNAL_SIGNATORY_NAME = "Krunal Mistry";
export const KRUNAL_SIGNATORY_TITLE = "Authorized Signatory";

/**
 * Only Krunal (role === "admin" with "krunal" in name or email) is authorized
 * to generate and manage Offer Letters.
 */
export function isKrunalOfferAdmin(
  user?: { role?: string; name?: string; email?: string } | null
): boolean {
  if (!user || user.role !== "admin") return false;
  const n = String(user.name ?? "").trim().toLowerCase();
  const e = String(user.email ?? "").trim().toLowerCase();
  return n.includes("krunal") || e.includes("krunal");
}

const IST_OFFSET_MS = 330 * 60 * 1000;

export interface CompanyRuleSection {
  number: string;
  title: string;
  body: string;
}

export const COMPANY_RULES_SECTIONS: CompanyRuleSection[] = [
  {
    number: "1",
    title: "Working Hours, Attendance & Biometric Verification",
    body: "All employees are required to adhere to standard working hours assigned by their department and mark daily check-in via the office eSSL Biometric / Face Recognition system. Daily attendance is computed from the first verified check-in of the day. Late arrivals, Work From Home (WFH), or outdoor duty must be logged and approved on the HRIS Portal.",
  },
  {
    number: "2",
    title: "Probation Period & Confirmation of Employment",
    body: "You will serve an initial probation period of Six (6) months from your Date of Joining. Confirmation as a regular employee is subject to satisfactory performance, punctuality, adherence to company discipline, and management review. During probation, either party may separate with notice terms per company HR policy.",
  },
  {
    number: "3",
    title: "Leave Policy, Holidays & Absence Management",
    body: "Annual leave entitlement (22 paid days per calendar year for confirmed/eligible staff unless specified otherwise) is tracked on the HRIS Portal. Planned or Casual Leave must be applied in advance for approval. Unapproved or excess absences beyond available balance are treated as Loss of Pay (LOP).",
  },
  {
    number: "4",
    title: "Compensation, Payroll Schedule & Statutory Compliance",
    body: "Monthly compensation is processed on the 5th of every following month (or the next working day) strictly based on verified HRIS attendance records and statutory compliance (Income Tax / TDS, Professional Tax, etc. as applicable). Individual compensation terms are strictly confidential.",
  },
  {
    number: "5",
    title: "Confidentiality, Data Protection & Intellectual Property",
    body: "All business strategies, client lists, pricing, product designs, source code, and operational records accessed during employment remain the exclusive property of NEXGEN CONSUMER ELECTRONIC SERVICES PVT. LTD. Unauthorized sharing or external disclosure during or after service is strictly prohibited.",
  },
  {
    number: "6",
    title: "Company Assets, Code of Conduct & 5-Working-Day Offer Acceptance",
    body: "Company laptops, ID cards, credentials, and equipment must be handled responsibly and returned in full upon separation. This Offer Letter must be digitally signed on the HRIS Onboarding Portal using your Temporary Employee ID within five (5) working days of issuance; unsigned offers automatically expire and are deleted from the system.",
  },
];

function getIstParts(date: Date): { year: number; month: number; day: number; dayOfWeek: number } {
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
    dayOfWeek: shifted.getUTCDay(), // 0 = Sun, 6 = Sat
  };
}

/**
 * Adds N working days (Monday-Friday) in IST and returns end-of-day (23:59:59 IST)
 * on that final working day.
 */
export function addWorkingDaysIst(startDate: Date, workingDays = DEFAULT_OFFER_VALIDITY_WORKING_DAYS): Date {
  const base = Number.isNaN(startDate.getTime()) ? new Date() : new Date(startDate.getTime());
  let { year, month, day } = getIstParts(base);
  let remaining = Math.max(1, Math.round(workingDays));

  // Walk calendar days forward until N Mon-Fri days have elapsed
  let cursorUtc = Date.UTC(year, month, day, 12, 0, 0);
  while (remaining > 0) {
    cursorUtc += 24 * 60 * 60 * 1000;
    const dow = new Date(cursorUtc).getUTCDay();
    if (dow !== 0 && dow !== 6) {
      remaining -= 1;
    }
  }

  const endDate = new Date(cursorUtc);
  year = endDate.getUTCFullYear();
  month = endDate.getUTCMonth();
  day = endDate.getUTCDate();

  // Convert 23:59:59 IST back to UTC ms
  const endIstAsUtc = Date.UTC(year, month, day, 23, 59, 59, 999);
  return new Date(endIstAsUtc - IST_OFFSET_MS);
}

export function resolveOfferExpiryIso(offer: {
  expiresAt?: string;
  createdAt?: string;
  workingDaysValidity?: number;
}): string {
  if (offer.expiresAt) {
    const parsed = new Date(offer.expiresAt);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  const issued = offer.createdAt ? new Date(offer.createdAt) : new Date();
  const validDays =
    typeof offer.workingDaysValidity === "number" && offer.workingDaysValidity > 0
      ? offer.workingDaysValidity
      : DEFAULT_OFFER_VALIDITY_WORKING_DAYS;
  return addWorkingDaysIst(issued, validDays).toISOString();
}

export function isOfferExpired(
  offer: {
    status?: string;
    employeeSignedAt?: string;
    expiresAt?: string;
    createdAt?: string;
    workingDaysValidity?: number;
  },
  now = new Date()
): boolean {
  if (
    offer.status === "signed" ||
    offer.status === "candidate_accepted" ||
    Boolean(offer.employeeSignedAt)
  ) {
    return false;
  }
  if (offer.status === "revoked") return false;
  const expiryIso = resolveOfferExpiryIso(offer);
  const expiryMs = new Date(expiryIso).getTime();
  return Number.isFinite(expiryMs) && now.getTime() > expiryMs;
}

export function getRemainingWorkingDaysInfo(
  offer: {
    status?: string;
    employeeSignedAt?: string;
    expiresAt?: string;
    createdAt?: string;
    workingDaysValidity?: number;
  },
  now = new Date()
): {
  expired: boolean;
  remainingWorkingDays: number;
  expiresDateStr: string;
  label: string;
} {
  const expiryIso = resolveOfferExpiryIso(offer);
  const expiryDate = new Date(expiryIso);
  const expiresDateStr = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(expiryDate);

  if (offer.status === "signed") {
    return {
      expired: false,
      remainingWorkingDays: 0,
      expiresDateStr,
      label: "Approved & Added to Employee Portal",
    };
  }

  if (offer.status === "candidate_accepted" || Boolean(offer.employeeSignedAt)) {
    return {
      expired: false,
      remainingWorkingDays: 0,
      expiresDateStr,
      label: "Candidate Signed · Awaiting HR Approval",
    };
  }

  if (isOfferExpired(offer, now)) {
    return {
      expired: true,
      remainingWorkingDays: 0,
      expiresDateStr,
      label: `Expired (${expiresDateStr})`,
    };
  }

  const nowParts = getIstParts(now);
  const expParts = getIstParts(expiryDate);
  let cursor = Date.UTC(nowParts.year, nowParts.month, nowParts.day, 12, 0, 0);
  const endCursor = Date.UTC(expParts.year, expParts.month, expParts.day, 12, 0, 0);

  let workingDaysLeft = 0;
  while (cursor <= endCursor) {
    const dow = new Date(cursor).getUTCDay();
    if (dow !== 0 && dow !== 6) {
      workingDaysLeft += 1;
    }
    cursor += 24 * 60 * 60 * 1000;
  }

  const label =
    workingDaysLeft <= 1
      ? `Last working day today (${expiresDateStr})`
      : `${workingDaysLeft} working days left (Valid until ${expiresDateStr})`;

  return {
    expired: false,
    remainingWorkingDays: workingDaysLeft,
    expiresDateStr,
    label,
  };
}

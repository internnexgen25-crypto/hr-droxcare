import { isPredefinedBankHoliday } from "@/lib/bankHolidays";
import type { AttendanceDayEntry } from "@/types/attendance";

export type DailyLikeEntry = {
  date: string;
  time?: string;
  status: string;
  isManual?: boolean;
  leaveType?: "SL" | "PL" | "CL";
};

export function normalizeAttendanceName(value: string): string {
  const norm = (value || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (norm === "vishal shau") return "vishal sahu";
  if (norm === "dharam" || norm === "dharam mehera") return "dharam mehra";
  return norm;
}

export function resolveCanonicalDisplayName(value: string): string {
  const norm = normalizeAttendanceName(value);
  if (norm === "dharam mehra") return "DHARAM MEHRA";
  return String(value || "").trim();
}

export type AttendanceUserCandidate = {
  id?: string;
  name?: string;
  employeeCode?: string;
  empCode?: string;
  role?: string;
  isExEmployee?: boolean;
};

/** Normalize an Employee Code for matching; returns "" for blank / placeholder codes. */
export function normalizeEmployeeCodeKey(value?: string | number | null): string {
  const raw = String(value ?? "").trim().toUpperCase();
  if (!raw || raw === "-" || raw === "—" || raw === "N/A" || raw === "NULL" || raw === "UNDEFINED" || raw === "AUTO") {
    return "";
  }
  return raw;
}

function tokenizeAttendanceName(value: string): string[] {
  return normalizeAttendanceName(value)
    .replace(/[^a-z0-9@._\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 3);
}

/**
 * Match an attendance row against registered Employee Portal users using
 * EITHER same Employee Code OR Name (exact/alias or unambiguous token match).
 * Prioritizes active non-admin employees first, then remaining users.
 */
export function matchAttendanceRecordToUser<T extends AttendanceUserCandidate>(
  record: { employeeCode?: string; employeeName?: string },
  users: T[]
): T | null {
  if (!Array.isArray(users) || users.length === 0) return null;

  const recName = normalizeAttendanceName(String(record.employeeName ?? ""));
  const recCode = normalizeEmployeeCodeKey(record.employeeCode);

  const activeNonAdmins = users.filter((u) => !u.isExEmployee && u.role !== "admin");
  const activeAll = users.filter((u) => !u.isExEmployee);
  const tiers: T[][] = [activeNonAdmins, activeAll, users];

  // 1. Exact normalized name / canonical alias match
  if (recName) {
    for (const pool of tiers) {
      const exact = pool.find((u) => normalizeAttendanceName(String(u.name ?? "")) === recName);
      if (exact) return exact;
    }
  }

  // 2. Unambiguous unique token/first-name match (e.g. "Jash" <-> "Jash Bharat Chothani")
  //    Only matches when ALL tokens (>=3 chars) of the shorter name appear in the longer name
  //    and exactly ONE user in the tier matches (prevents cross-matching Priya Tiwari <-> Priya Sharma).
  const recTokens = tokenizeAttendanceName(String(record.employeeName ?? ""));
  if (recTokens.length > 0 && !/^\d+$/.test(recName)) {
    for (const pool of tiers) {
      const matches = pool.filter((u) => {
        const userTokens = tokenizeAttendanceName(String(u.name ?? ""));
        if (userTokens.length === 0) return false;
        const [shorter, longer] =
          recTokens.length <= userTokens.length ? [recTokens, userTokens] : [userTokens, recTokens];
        return shorter.every((tok) => longer.includes(tok));
      });
      if (matches.length === 1) return matches[0];
    }
  }

  // 3. Exact same Employee Code match (e.g. code "7" -> Jash Bharat Chothani, or newly added emp code)
  if (recCode) {
    for (const pool of tiers) {
      const byCode = pool.find(
        (u) => normalizeEmployeeCodeKey(u.employeeCode ?? u.empCode) === recCode
      );
      if (byCode) return byCode;
    }
  }

  return null;
}

/** Historical & roster employee code fallback map when an attendance sheet/profile has blank or "—" code. */
export const KNOWN_HISTORICAL_EMPLOYEE_CODES: Record<string, string> = {
  "akshay parakh": "1",
  "kunal poojari": "2",
  "anaya dhuri": "3",
  "anaya anand dhuri": "3",
  "shweta tiwari": "4",
  "juhi singh": "5",
  "dharam mehra": "6",
  "jash bharat chothani": "7",
  "priya sharma": "8",
  "vijaya": "9",
  "akansha": "10",
  "priya tiwari": "11",
  "abhishek mishra": "12",
  "raj ranka": "14",
  "vishal sahu": "15",
  "vaishali vemdala": "16",
  "ravindra morya": "17",
  "ketan sir": "18",
  "maid": "19",
  "sushila parasnath boudh": "19",
  "krunal": "20",
  "jenil sir": "21",
  "hasmukh bhai": "22",
  "pandurang": "23",
  "pandurang r. darute": "23",
  "sunny": "24",
  "sunny s.gupta": "24",
  "pralhad": "25",
  "pralhad bhiku khot": "25",
  "nilesh mistry": "26",
  "nilesh ramanlal mistry": "26",
  "intern@employee": "INT-01",
  "akshay admin": "ADM-01",
  "raj admin": "ADM-02",
  "krunal admin": "ADM-03",
  "intern admin": "ADM-04",
};

/** Resolve a canonical employee code fallback for a known employee name, or "" if unknown. */
export function resolveFallbackEmployeeCode(name?: string | null): string {
  const norm = normalizeAttendanceName(String(name ?? ""));
  if (!norm) return "";
  return KNOWN_HISTORICAL_EMPLOYEE_CODES[norm] || "";
}

/** Natural sort comparator for employee codes: numeric codes (1..N) first, then INT-*, then ADM-*, then others. */
export function compareEmployeeCodes(a?: string | null, b?: string | null): number {
  const ca = normalizeEmployeeCodeKey(a);
  const cb = normalizeEmployeeCodeKey(b);
  if (!ca && !cb) return 0;
  if (!ca) return 1;
  if (!cb) return -1;
  const na = /^\d+$/.test(ca) ? Number(ca) : null;
  const nb = /^\d+$/.test(cb) ? Number(cb) : null;
  if (na !== null && nb !== null) return na - nb;
  if (na !== null) return -1;
  if (nb !== null) return 1;
  const groupRank = (c: string) => (c.startsWith("INT-") ? 1 : c.startsWith("ADM-") ? 2 : 3);
  const ga = groupRank(ca);
  const gb = groupRank(cb);
  if (ga !== gb) return ga - gb;
  return ca.localeCompare(cb, undefined, { numeric: true });
}

/** Numeric biometric slot / non-employee Excel upload artifacts to exclude from attendance & employee lists. */
export const NON_EMPLOYEE_ESSL_NAMES = new Set([
  "25",
  "31",
  "kavita",
  "kartika",
  "safiya",
  "rahul",
  "total",
  "grand total",
  "printed",
  "name",
  "emp name",
  "employee name",
]);

/**
 * Return true if an attendance row represents a real employee/intern rather than a numeric
 * eSSL slot artifact (e.g. "25", "31") or non-employee biometric visitor/temp row.
 */
export function isValidAttendanceEmployeeRow(
  record: { employeeName?: string; employeeCode?: string },
  allowedNormalizedNames?: Set<string>
): boolean {
  const rawName = String(record.employeeName ?? "").trim();
  const norm = normalizeAttendanceName(rawName);
  if (!norm || norm.length <= 2) return false;
  if (/^\d+$/.test(norm)) return false;
  if (NON_EMPLOYEE_ESSL_NAMES.has(norm)) return false;
  if (allowedNormalizedNames && allowedNormalizedNames.size > 0) {
    return allowedNormalizedNames.has(norm);
  }
  return true;
}

export function roundHalf(value: number): number {
  return Math.round((Number(value) || 0) * 2) / 2;
}

export function getDaysInMonthLabel(monthLabel: string): { year: number; monthIndex: number; daysInMonth: number } | null {
  const parsed = new Date(`01 ${String(monthLabel || "").trim()}`);
  if (Number.isNaN(parsed.getTime())) return null;
  const year = parsed.getFullYear();
  const monthIndex = parsed.getMonth();
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  return { year, monthIndex, daysInMonth };
}

export function isAttendanceHoliday(
  dateStr: string,
  bankHolidays?: Set<string> | string[],
  companyHolidays?: Set<string> | string[]
): boolean {
  if (isPredefinedBankHoliday(dateStr)) return true;
  if (bankHolidays) {
    if (Array.isArray(bankHolidays) ? bankHolidays.includes(dateStr) : bankHolidays.has(dateStr)) {
      return true;
    }
  }
  if (companyHolidays) {
    if (Array.isArray(companyHolidays) ? companyHolidays.includes(dateStr) : companyHolidays.has(dateStr)) {
      return true;
    }
  }
  return false;
}

export interface ComputeDailyCountsInput {
  daily: DailyLikeEntry[];
  monthLabel: string;
  bankHolidays?: Set<string> | string[];
  companyHolidays?: Set<string> | string[];
  leaveDates?: Set<string>;
  wfhDates?: Set<string>;
  leaveLimit?: number;
}

/**
 * Single source of truth for computing monthly `present`, `absent`, and `leaves`
 * totals from `daily[]` entries + holiday/leave/WFH overlays.
 *
 * Rules:
 * - `present` / `wfh` -> +1 present
 * - `absent` -> +1 absent
 * - `leave` -> +1 leave (overflows to absent only when a finite `leaveLimit` is provided & exceeded)
 * - `halfday` -> +0.5 present and +0.5 leave (overflows to absent if finite `leaveLimit` is exceeded)
 * - `holiday` (or Sunday / bank / company holiday) -> paid (+1 present) ONLY when the employee has >0 active worked/leave days in the month; 0-attendance employees remain at `present = 0` so they are not paid for holidays alone.
 */
export function computeCountsFromDaily({
  daily,
  monthLabel,
  bankHolidays,
  companyHolidays,
  leaveDates,
  wfhDates,
  leaveLimit = Number.POSITIVE_INFINITY,
}: ComputeDailyCountsInput): { present: number; absent: number; leaves: number } {
  const byDate = new Map<string, DailyLikeEntry>();
  for (const entry of daily || []) {
    if (entry?.date) byDate.set(entry.date, entry);
  }

  const monthInfo = getDaysInMonthLabel(monthLabel);
  const fullSheetThreshold = daily.length >= 15;

  const statuses: string[] = [];

  if (monthInfo && (fullSheetThreshold || (leaveDates?.size ?? 0) > 0 || (wfhDates?.size ?? 0) > 0)) {
    for (let day = 1; day <= monthInfo.daysInMonth; day += 1) {
      const dateStr = `${monthInfo.year}-${String(monthInfo.monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const entry = byDate.get(dateStr);
      const isHol =
        entry?.status === "holiday" ||
        (!entry?.isManual && isAttendanceHoliday(dateStr, bankHolidays, companyHolidays));

      if (isHol) {
        if (entry || fullSheetThreshold) statuses.push("holiday");
        continue;
      }

      if (entry?.isManual && entry.status) {
        statuses.push(entry.status);
        continue;
      }

      if (leaveDates?.has(dateStr)) {
        statuses.push("leave");
        continue;
      }

      if (wfhDates?.has(dateStr)) {
        statuses.push("wfh");
        continue;
      }

      if (entry?.status) {
        statuses.push(entry.status);
      }
    }
  } else {
    for (const entry of byDate.values()) {
      if (entry?.status) statuses.push(entry.status);
    }
  }

  let rawPresent = 0;
  let rawAbsent = 0;
  let rawLeave = 0;
  let rawHalfday = 0;
  let holidayCount = 0;

  for (const status of statuses) {
    if (status === "present" || status === "wfh") rawPresent += 1;
    else if (status === "absent") rawAbsent += 1;
    else if (status === "leave") rawLeave += 1;
    else if (status === "halfday") rawHalfday += 1;
    else if (status === "holiday") holidayCount += 1;
  }

  const hasAnyActiveDay = rawPresent + rawLeave + rawHalfday > 0;
  const presentFromDays = rawPresent + rawHalfday * 0.5 + (hasAnyActiveDay ? holidayCount : 0);

  let leavesCount = 0;
  let absentFromLeaves = 0;
  let consumedLeave = 0;

  for (let i = 0; i < rawLeave; i += 1) {
    const leavePart = Math.max(0, Math.min(1, leaveLimit - consumedLeave));
    leavesCount += leavePart;
    consumedLeave += leavePart;
    absentFromLeaves += 1 - leavePart;
  }

  for (let i = 0; i < rawHalfday; i += 1) {
    const leavePart = Math.max(0, Math.min(0.5, leaveLimit - consumedLeave));
    leavesCount += leavePart;
    consumedLeave += leavePart;
    absentFromLeaves += 0.5 - leavePart;
  }

  return {
    present: roundHalf(presentFromDays),
    absent: roundHalf(rawAbsent + absentFromLeaves),
    leaves: roundHalf(leavesCount),
  };
}

export function safeLeavesCount(
  rec: { leaves?: number; daily?: DailyLikeEntry[] },
  monthLabel: string
): number {
  if (Array.isArray(rec.daily) && rec.daily.length > 0) {
    return roundHalf(
      rec.daily.filter((d) => d.status === "leave").length +
        rec.daily.filter((d) => d.status === "halfday").length * 0.5
    );
  }
  const info = getDaysInMonthLabel(monthLabel);
  const dim = info?.daysInMonth ?? 31;
  return Math.min(dim, Math.max(0, roundHalf(Number(rec.leaves) || 0)));
}

/**
 * Merge duplicate employee rows within a month.
 * If daily entries exist, merges daily by date and recomputes exact summary counts from daily[]
 * so totals can never be double-counted.
 */
export function mergeNormalizedAttendanceRecords<
  T extends {
    employeeCode: string;
    employeeName: string;
    present: number;
    absent: number;
    leaves: number;
    daily?: DailyLikeEntry[];
  }
>(records: T[], monthLabel = ""): T[] {
  const map = new Map<string, T>();
  for (const rec of records) {
    const key = normalizeAttendanceName(rec.employeeName);
    const existing = map.get(key);
    if (!existing) {
      map.set(key, {
        ...rec,
        employeeName: resolveCanonicalDisplayName(rec.employeeName),
        ...(Array.isArray(rec.daily) ? { daily: [...rec.daily] } : {}),
      });
    } else {
      existing.employeeName = resolveCanonicalDisplayName(
        existing.employeeName.length >= rec.employeeName.length ? existing.employeeName : rec.employeeName
      );
      const hasExistingDaily = Array.isArray(existing.daily) && existing.daily.length > 0;
      const hasNewDaily = Array.isArray(rec.daily) && rec.daily.length > 0;

      if (hasExistingDaily || hasNewDaily) {
        const dayMap = new Map<string, DailyLikeEntry>();
        for (const d of existing.daily ?? []) dayMap.set(d.date, d);
        for (const d of rec.daily ?? []) {
          const prev = dayMap.get(d.date);
          if (!prev || d.isManual || (!prev.isManual && d.status !== "absent")) {
            dayMap.set(d.date, d);
          }
        }
        const mergedDaily = Array.from(dayMap.values()).sort((a, b) => a.date.localeCompare(b.date));
        existing.daily = mergedDaily as AttendanceDayEntry[];
        const counts = computeCountsFromDaily({ daily: mergedDaily, monthLabel });
        existing.present = counts.present;
        existing.absent = counts.absent;
        existing.leaves = counts.leaves;
      } else {
        existing.present = Math.max(existing.present || 0, rec.present || 0);
        existing.absent = Math.max(existing.absent || 0, rec.absent || 0);
        existing.leaves = Math.max(existing.leaves || 0, rec.leaves || 0);
      }

      if ((existing.employeeCode === "—" || existing.employeeCode === "-") && rec.employeeCode && rec.employeeCode !== "—" && rec.employeeCode !== "-") {
        existing.employeeCode = rec.employeeCode;
      }
    }
  }
  return Array.from(map.values());
}

/**
 * Resolve attendance rows against registered Employee Portal users (by Employee Code OR Name),
 * filter out non-employee eSSL artifacts, and merge duplicates cleanly.
 */
export function resolveAttendanceRecordsWithUsers<
  T extends {
    employeeCode: string;
    employeeName: string;
    present: number;
    absent: number;
    leaves: number;
    daily?: DailyLikeEntry[];
  }
>(records: T[], users: AttendanceUserCandidate[], monthLabel = ""): T[] {
  const resolved: T[] = [];
  for (const rec of records || []) {
    const matched = matchAttendanceRecordToUser(
      { employeeCode: rec.employeeCode, employeeName: rec.employeeName },
      users
    );
    if (matched) {
      const canonicalCode = normalizeEmployeeCodeKey(matched.employeeCode ?? matched.empCode);
      const rawRecCode = normalizeEmployeeCodeKey(rec.employeeCode);
      const fallbackCode = resolveFallbackEmployeeCode(matched.name || rec.employeeName);
      resolved.push({
        ...rec,
        employeeCode: canonicalCode || rawRecCode || fallbackCode || rec.employeeCode || "—",
        employeeName: resolveCanonicalDisplayName(String(matched.name || rec.employeeName)),
      });
      continue;
    }
    if (isValidAttendanceEmployeeRow({ employeeName: rec.employeeName, employeeCode: rec.employeeCode })) {
      const rawRecCode = normalizeEmployeeCodeKey(rec.employeeCode);
      const fallbackCode = resolveFallbackEmployeeCode(rec.employeeName);
      resolved.push({
        ...rec,
        employeeCode: rawRecCode || fallbackCode || rec.employeeCode || "—",
      });
    }
  }
  return mergeNormalizedAttendanceRecords(resolved, monthLabel);
}

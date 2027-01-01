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

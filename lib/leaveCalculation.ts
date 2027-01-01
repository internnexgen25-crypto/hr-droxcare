/**
 * lib/leaveCalculation.ts
 *
 * Unified leave calculation utility for Antigravity HR Management.
 * Guarantees that Admin pages, Employee personal panels, and API services
 * compute leave quotas, taken leaves, and remaining balances identically.
 */

import { isPredefinedBankHoliday } from "@/lib/bankHolidays";
import type { AttendanceRecord, MonthlyAttendanceData } from "@/types/attendance";
import type { LeaveRequest, Policies, User } from "@/lib/types";

/**
 * Standardize employee name for robust matching across systems and Excel uploads.
 * Also handles known alias/typo corrections (e.g., "vishal shau" -> "vishal sahu").
 */
export function normalizeName(value: string): string {
  const norm = (value || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (norm === "vishal shau") return "vishal sahu";
  if (norm === "dharam" || norm === "dharam mehera") return "dharam mehra";
  return norm;
}

/**
 * Resolve the annual leave quota for an employee.
 * 1. Organization policy annualLeaves (> 0, e.g. 22) takes priority so policy changes apply uniformly.
 * 2. Fall back to employee's explicit totalLeaves (> 0).
 * 3. Default to 22.
 */
export function getEmployeeLeaveLimit(
  emp?: { totalLeaves?: number } | null,
  policies?: { annualLeaves?: number } | null
): number {
  if (typeof policies?.annualLeaves === "number" && policies.annualLeaves > 0) {
    return policies.annualLeaves;
  }
  if (typeof emp?.totalLeaves === "number" && emp.totalLeaves > 0) {
    return emp.totalLeaves;
  }
  return 22;
}

/**
 * Count working days in a date range (inclusive), excluding Sundays,
 * predefined bank holidays, and configured company/bank holidays.
 */
export function countWorkingDays(
  fromDate: string,
  toDate: string,
  bankHolidays: string[] = [],
  companyHolidays: string[] = []
): number {
  if (!fromDate || !toDate) return 0;
  const [safeFrom, safeTo] = fromDate <= toDate ? [fromDate, toDate] : [toDate, fromDate];
  const end = new Date(safeTo + "T00:00:00");
  const current = new Date(safeFrom + "T00:00:00");
  if (isNaN(end.getTime()) || isNaN(current.getTime())) return 0;

  const bankSet = new Set(bankHolidays);
  const companySet = new Set(companyHolidays);

  let total = 0;
  while (current <= end) {
    const yyyy = current.getFullYear();
    const mm = String(current.getMonth() + 1).padStart(2, "0");
    const dd = String(current.getDate()).padStart(2, "0");
    const dateStr = `${yyyy}-${mm}-${dd}`;

    const isHoliday = bankSet.has(dateStr) || companySet.has(dateStr) || isPredefinedBankHoliday(dateStr);
    if (!isHoliday) {
      total += 1;
    }
    current.setDate(current.getDate() + 1);
  }
  return total;
}

/**
 * Count working days per month label (e.g., "Jan 2026" -> 2, "Feb 2026" -> 2)
 * across a date range, excluding Sundays and configured holidays.
 */
export function countWorkingDaysByMonth(
  fromDate: string,
  toDate: string,
  bankHolidays: string[] = [],
  companyHolidays: string[] = []
): Map<string, number> {
  const byMonth = new Map<string, number>();
  if (!fromDate || !toDate) return byMonth;
  const [safeFrom, safeTo] = fromDate <= toDate ? [fromDate, toDate] : [toDate, fromDate];
  const end = new Date(safeTo + "T00:00:00");
  const current = new Date(safeFrom + "T00:00:00");
  if (isNaN(end.getTime()) || isNaN(current.getTime())) return byMonth;

  const bankSet = new Set(bankHolidays);
  const companySet = new Set(companyHolidays);

  while (current <= end) {
    const yyyy = current.getFullYear();
    const mm = String(current.getMonth() + 1).padStart(2, "0");
    const dd = String(current.getDate()).padStart(2, "0");
    const dateStr = `${yyyy}-${mm}-${dd}`;
    const isHoliday = bankSet.has(dateStr) || companySet.has(dateStr) || isPredefinedBankHoliday(dateStr);
    if (!isHoliday) {
      const mLabel = current.toLocaleString("en-US", { month: "short", year: "numeric" });
      byMonth.set(mLabel, (byMonth.get(mLabel) ?? 0) + 1);
    }
    current.setDate(current.getDate() + 1);
  }
  return byMonth;
}

/**
 * Extract integer year from a YYYY-MM-DD date string safely without timezone drift.
 */
export function getDateYear(dateStr?: string | null, fallback = new Date().getFullYear()): number {
  const match = String(dateStr ?? "").trim().match(/^(\d{4})-/);
  if (match) {
    const parsed = Number(match[1]);
    if (Number.isFinite(parsed) && parsed > 1900 && parsed < 3000) return parsed;
  }
  const d = new Date(String(dateStr ?? "") + "T00:00:00");
  return !isNaN(d.getTime()) ? d.getFullYear() : fallback;
}

/**
 * Count working days per calendar year across a date range (e.g., { 2026 => 2, 2027 => 1 }),
 * excluding Sundays and configured bank/company holidays.
 */
export function countWorkingDaysByYear(
  fromDate: string,
  toDate: string,
  bankHolidays: string[] = [],
  companyHolidays: string[] = []
): Map<number, number> {
  const byYear = new Map<number, number>();
  if (!fromDate || !toDate) return byYear;
  const [safeFrom, safeTo] = fromDate <= toDate ? [fromDate, toDate] : [toDate, fromDate];
  const end = new Date(safeTo + "T00:00:00");
  const current = new Date(safeFrom + "T00:00:00");
  if (isNaN(end.getTime()) || isNaN(current.getTime())) return byYear;

  const bankSet = new Set(bankHolidays);
  const companySet = new Set(companyHolidays);

  while (current <= end) {
    const yyyy = current.getFullYear();
    const mm = String(current.getMonth() + 1).padStart(2, "0");
    const dd = String(current.getDate()).padStart(2, "0");
    const dateStr = `${yyyy}-${mm}-${dd}`;
    const isHoliday = bankSet.has(dateStr) || companySet.has(dateStr) || isPredefinedBankHoliday(dateStr);
    if (!isHoliday) {
      byYear.set(yyyy, (byYear.get(yyyy) ?? 0) + 1);
    }
    current.setDate(current.getDate() + 1);
  }
  return byYear;
}

export interface EmployeeLeaveStats {
  annualLimit: number;
  annualTaken: number;
  annualRemaining: number;
  monthTaken: number;
  slLimit: number;
  slTaken: number;
  slRemaining: number;
  plLimit: number;
  plTaken: number;
  plRemaining: number;
  clLimit: number;
  clTaken: number;
  clRemaining: number;
  byType: Record<"SL" | "PL" | "CL", { limit: number; taken: number; remaining: number }>;
}

export interface CalculateLeaveStatsParams {
  employeeName: string;
  employeeCode?: string;
  userId?: string;
  userTotalLeaves?: number;
  policies?: Policies | { annualLeaves?: number; sickLeaves?: number; paidLeaves?: number; casualLeaves?: number; bankHolidays?: string[]; companyHolidays?: string[] } | null;
  monthlyAttendance: MonthlyAttendanceData[];
  leaveRequests?: LeaveRequest[];
  targetYear?: number;
  monthFilter?: string | null;
}

/**
 * List all dates between two YYYY-MM-DD strings inclusive
 */
export function listDateRange(fromDate: string, toDate: string): string[] {
  if (!fromDate || !toDate) return [];
  const [safeFrom, safeTo] = fromDate <= toDate ? [fromDate, toDate] : [toDate, fromDate];
  const start = new Date(safeFrom + "T00:00:00");
  const end = new Date(safeTo + "T00:00:00");
  if (isNaN(start.getTime()) || isNaN(end.getTime())) return [];
  const dates: string[] = [];
  const current = new Date(start);
  while (current <= end) {
    const yyyy = current.getFullYear();
    const mm = String(current.getMonth() + 1).padStart(2, "0");
    const dd = String(current.getDate()).padStart(2, "0");
    dates.push(`${yyyy}-${mm}-${dd}`);
    current.setDate(current.getDate() + 1);
  }
  return dates;
}

/**
 * Unified calculation of an employee's leave statistics for a specific year and optional month filter.
 */
export function calculateEmployeeLeaveStats({
  employeeName,
  employeeCode,
  userId,
  userTotalLeaves,
  policies,
  monthlyAttendance,
  leaveRequests = [],
  targetYear = new Date().getFullYear(),
  monthFilter = null,
}: CalculateLeaveStatsParams): EmployeeLeaveStats {
  const normTargetName = normalizeName(employeeName);
  const normTargetCode = String(employeeCode ?? "").trim().toLowerCase();
  const hasValidTargetCode =
    Boolean(normTargetCode) &&
    normTargetCode !== "—" &&
    normTargetCode !== "-" &&
    normTargetCode !== "n/a";
  const annualLimit = getEmployeeLeaveLimit({ totalLeaves: userTotalLeaves }, policies);
  const slLimit = typeof (policies as any)?.sickLeaves === "number" ? (policies as any).sickLeaves : 6;
  const plLimit = typeof (policies as any)?.paidLeaves === "number" ? (policies as any).paidLeaves : 12;
  const clLimit = typeof (policies as any)?.casualLeaves === "number" ? (policies as any).casualLeaves : 4;

  const bankHolidays = policies?.bankHolidays || [];
  const companyHolidays = policies?.companyHolidays || [];

  // Filter months belonging to targetYear
  const yearMonths = (monthlyAttendance || []).filter((m) => {
    const d = new Date("01 " + m.monthLabel);
    return !isNaN(d.getTime()) && d.getFullYear() === targetYear;
  });

  const uploadedMonthLabels = new Set(yearMonths.map((m) => m.monthLabel));

  // Build a map of approved leave requests by date for leaveType lookup
  const approvedDateToType = new Map<string, "SL" | "PL" | "CL">();
  for (const lr of leaveRequests || []) {
    const lrUserMatch = (userId && lr.userId === userId) || (lr.userId === undefined && normalizeName((lr as any).userName || "") === normTargetName);
    if (!lrUserMatch || lr.status !== "approved") continue;
    const isDeleted = lr.deletionRequested && (lr.deletionStatus === "approved" || String(lr.deletionStatus || "").startsWith("overlap_"));
    if (isDeleted) continue;
    if (lr.leaveType === "UL") continue; // Unpaid leave does not consume paid annual quota
    const lt = (lr.leaveType === "SL" || lr.leaveType === "PL" || lr.leaveType === "CL") ? lr.leaveType : "PL";
    const dates = listDateRange(lr.fromDate, lr.toDate);
    for (const d of dates) {
      if (!approvedDateToType.has(d)) approvedDateToType.set(d, lt);
    }
  }

  let slTaken = 0;
  let plTaken = 0;
  let clTaken = 0;
  let monthTaken = 0;

  for (const m of yearMonths) {
    const d = new Date("01 " + m.monthLabel);
    const dim = !isNaN(d.getTime()) ? new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() : 31;

    for (const r of m.records || []) {
      const recCode = String(r.employeeCode ?? "").trim().toLowerCase();
      const codeMatch = hasValidTargetCode && recCode && recCode === normTargetCode;
      if (!codeMatch && normalizeName(r.employeeName) !== normTargetName) continue;

      let monthLeaves = 0;
      if (r.daily && r.daily.length > 0) {
        for (const day of r.daily) {
          if (day.status === "leave" || day.status === "halfday") {
            const mult = day.status === "halfday" ? 0.5 : 1;
            monthLeaves += mult;
            const type = day.leaveType || approvedDateToType.get(day.date) || (plTaken < plLimit ? "PL" : (slTaken < slLimit ? "SL" : "CL"));
            if (type === "SL") slTaken += mult;
            else if (type === "CL") clTaken += mult;
            else plTaken += mult;
          }
        }
      } else {
        let rem = Math.min(dim, Math.max(0, Number(r.leaves) || 0));
        monthLeaves += rem;
        while (rem > 0) {
          const step = Math.min(1, rem);
          if (plTaken < plLimit) plTaken += step;
          else if (slTaken < slLimit) slTaken += step;
          else clTaken += step;
          rem -= step;
        }
      }

      if (monthFilter && m.monthLabel === monthFilter) {
        monthTaken += monthLeaves;
      }
    }
  }

  // Next: include approved leaveRequests that fall outside uploaded months
  // (Prevents double counting for months already in monthlyAttendance)
  for (const lr of leaveRequests || []) {
    const lrUserMatch = (userId && lr.userId === userId) || (lr.userId === undefined && normalizeName((lr as any).userName || "") === normTargetName);
    if (!lrUserMatch) continue;
    if (lr.status !== "approved") continue;

    const isDeleted = lr.deletionRequested && (lr.deletionStatus === "approved" || String(lr.deletionStatus || "").startsWith("overlap_"));
    if (isDeleted) continue;
    if (lr.leaveType === "UL") continue; // Unpaid leave does not consume paid annual quota

    const fromD = new Date(lr.fromDate + "T00:00:00");
    const toD = new Date(lr.toDate + "T00:00:00");
    if (isNaN(fromD.getTime()) || isNaN(toD.getTime())) continue;
    if (toD.getFullYear() < targetYear || fromD.getFullYear() > targetYear) continue;

    const daysByMonth = countWorkingDaysByMonth(lr.fromDate, lr.toDate, bankHolidays, companyHolidays);
    const type = (lr.leaveType === "SL" || lr.leaveType === "PL" || lr.leaveType === "CL") ? lr.leaveType : "PL";
    for (const [mLabel, days] of Array.from(daysByMonth.entries())) {
      const mDate = new Date("01 " + mLabel);
      if (isNaN(mDate.getTime()) || mDate.getFullYear() !== targetYear) continue;
      if (!uploadedMonthLabels.has(mLabel)) {
        if (type === "SL") slTaken += days;
        else if (type === "CL") clTaken += days;
        else plTaken += days;

        if (monthFilter && mLabel === monthFilter) {
          monthTaken += days;
        }
      }
    }
  }

  // Ensure precision to 1 decimal place (e.g. 10.5)
  slTaken = Math.round(slTaken * 10) / 10;
  plTaken = Math.round(plTaken * 10) / 10;
  clTaken = Math.round(clTaken * 10) / 10;

  const annualTaken = Math.round((slTaken + plTaken + clTaken) * 10) / 10;
  monthTaken = Math.round(monthTaken * 10) / 10;
  const annualRemaining = Math.max(0, Math.round((annualLimit - annualTaken) * 10) / 10);

  const slRemaining = Math.min(annualRemaining, Math.max(0, Math.round((slLimit - slTaken) * 10) / 10));
  const plRemaining = Math.min(annualRemaining, Math.max(0, Math.round((plLimit - plTaken) * 10) / 10));
  const clRemaining = Math.min(annualRemaining, Math.max(0, Math.round((clLimit - clTaken) * 10) / 10));

  return {
    annualLimit,
    annualTaken,
    annualRemaining,
    monthTaken,
    slLimit,
    slTaken,
    slRemaining,
    plLimit,
    plTaken,
    plRemaining,
    clLimit,
    clTaken,
    clRemaining,
    byType: {
      SL: { limit: slLimit, taken: slTaken, remaining: slRemaining },
      PL: { limit: plLimit, taken: plTaken, remaining: plRemaining },
      CL: { limit: clLimit, taken: clTaken, remaining: clRemaining },
    },
  };
}

export function toDocId(monthLabel: string): string {
  return monthLabel.replace(/\s+/g, "-");
}

export interface LeaveYearAllocation {
  year: number;
  workingDays: number;
  stats: EmployeeLeaveStats;
  appliedLeaves: number;
  appliedAbsent: number;
  typeRemainingBefore: number;
  typeLimit: number;
}

export interface YearAwareLeaveAllocationResult {
  primaryYear: number;
  totalWorkingDays: number;
  appliedLeaves: number;
  appliedAbsent: number;
  quotaByYear: Record<string, { workingDays: number; appliedLeaves: number; appliedAbsent: number }>;
  perYear: LeaveYearAllocation[];
  errorMessage?: string;
  warningMessage?: string;
  exceedsOnlyQuota: boolean;
}

/**
 * Evaluate a leave request (`fromDate`..`toDate`) against each spanned calendar year's
 * own leave quota (so 2026 dates cut from the 2026 old quota, 2027 from 2027, and cross-year
 * leaves split accurately across both years).
 */
export function computeYearAwareLeaveAllocation(params: {
  employeeName: string;
  employeeCode?: string;
  userId?: string;
  userTotalLeaves?: number;
  policies?: CalculateLeaveStatsParams["policies"];
  monthlyAttendance: MonthlyAttendanceData[];
  leaveRequests?: LeaveRequest[];
  fromDate: string;
  toDate: string;
  leaveType: "SL" | "PL" | "CL" | "UL";
  excludeLeaveId?: string;
}): YearAwareLeaveAllocationResult {
  const {
    employeeName,
    employeeCode,
    userId,
    userTotalLeaves,
    policies,
    monthlyAttendance,
    leaveRequests = [],
    fromDate,
    toDate,
    leaveType,
    excludeLeaveId,
  } = params;

  const bankHolidays = policies?.bankHolidays ?? [];
  const companyHolidays = policies?.companyHolidays ?? [];
  const byYear = countWorkingDaysByYear(fromDate, toDate, bankHolidays, companyHolidays);
  const filteredRequests = excludeLeaveId
    ? leaveRequests.filter((l) => l.id !== excludeLeaveId)
    : leaveRequests;

  const primaryYear = getDateYear(fromDate);
  if (byYear.size === 0) {
    const fallbackStats = calculateEmployeeLeaveStats({
      employeeName,
      employeeCode,
      userId,
      userTotalLeaves,
      policies,
      monthlyAttendance,
      leaveRequests: filteredRequests,
      targetYear: primaryYear,
    });
    const fallbackType = leaveType === "UL" ? "PL" : leaveType;
    return {
      primaryYear,
      totalWorkingDays: 0,
      appliedLeaves: 0,
      appliedAbsent: 0,
      quotaByYear: {},
      perYear: [
        {
          year: primaryYear,
          workingDays: 0,
          stats: fallbackStats,
          appliedLeaves: 0,
          appliedAbsent: 0,
          typeRemainingBefore: fallbackStats.byType[fallbackType].remaining,
          typeLimit: fallbackStats.byType[fallbackType].limit,
        },
      ],
      exceedsOnlyQuota: false,
    };
  }

  const perYear: LeaveYearAllocation[] = [];
  const quotaByYear: Record<string, { workingDays: number; appliedLeaves: number; appliedAbsent: number }> = {};
  let totalWorkingDays = 0;
  let totalAppliedLeaves = 0;
  let totalAppliedAbsent = 0;
  let errorMessage: string | undefined;
  const warningParts: string[] = [];

  for (const [yr, yrDays] of Array.from(byYear.entries()).sort((a, b) => a[0] - b[0])) {
    const stats = calculateEmployeeLeaveStats({
      employeeName,
      employeeCode,
      userId,
      userTotalLeaves,
      policies,
      monthlyAttendance,
      leaveRequests: filteredRequests,
      targetYear: yr,
    });

    totalWorkingDays += yrDays;

    if (leaveType === "UL") {
      quotaByYear[String(yr)] = { workingDays: yrDays, appliedLeaves: 0, appliedAbsent: yrDays };
      totalAppliedAbsent += yrDays;
      perYear.push({
        year: yr,
        workingDays: yrDays,
        stats,
        appliedLeaves: 0,
        appliedAbsent: yrDays,
        typeRemainingBefore: stats.byType.PL.remaining,
        typeLimit: stats.plLimit,
      });
      if (stats.byType.PL.remaining <= 0) {
        warningParts.push(
          `${yr} Paid Leave quota is exhausted (0 / ${stats.plLimit} left). ${yrDays} day(s) in ${yr} will count as Unpaid Leave (Loss of Pay).`
        );
      }
      continue;
    }

    const typeInfo = stats.byType[leaveType];
    const allowedCap = Math.min(stats.annualRemaining, typeInfo.remaining);
    const yrPaid = Math.min(yrDays, Math.max(0, allowedCap));
    const yrUnpaid = Math.max(0, yrDays - yrPaid);

    if ((leaveType === "SL" || leaveType === "CL") && !errorMessage) {
      const typeLabel = leaveType === "SL" ? "Sick Leave (SL)" : "Casual Leave (CL)";
      if (typeInfo.remaining <= 0) {
        errorMessage = `${typeLabel} quota for ${yr} is exhausted (0 / ${typeInfo.limit} left). Select Paid Leave to apply beyond quota as Unpaid Leave.`;
      } else if (yrDays > typeInfo.remaining) {
        errorMessage = `${typeLabel} limit exceeded for ${yr}. You have ${typeInfo.remaining} day(s) remaining (${typeInfo.taken}/${typeInfo.limit} used in ${yr}). Select Paid Leave if you want beyond-quota days as Unpaid Leave.`;
      }
    }

    if (leaveType === "PL" && yrUnpaid > 0) {
      if (typeInfo.remaining <= 0) {
        warningParts.push(
          `${yr} Paid Leave quota is exhausted (0 / ${stats.plLimit} left). ${yrDays} day(s) in ${yr} will automatically count as Unpaid Leave (Loss of Pay).`
        );
      } else {
        warningParts.push(
          `Only ${typeInfo.remaining} Paid Leave day(s) left in ${yr}. The remaining ${yrUnpaid} day(s) in ${yr} will automatically count as Unpaid Leave (Loss of Pay).`
        );
      }
    }

    quotaByYear[String(yr)] = {
      workingDays: yrDays,
      appliedLeaves: yrPaid,
      appliedAbsent: yrUnpaid,
    };
    totalAppliedLeaves += yrPaid;
    totalAppliedAbsent += yrUnpaid;
    perYear.push({
      year: yr,
      workingDays: yrDays,
      stats,
      appliedLeaves: yrPaid,
      appliedAbsent: yrUnpaid,
      typeRemainingBefore: typeInfo.remaining,
      typeLimit: typeInfo.limit,
    });
  }

  return {
    primaryYear,
    totalWorkingDays,
    appliedLeaves: totalAppliedLeaves,
    appliedAbsent: totalAppliedAbsent,
    quotaByYear,
    perYear,
    ...(errorMessage ? { errorMessage } : {}),
    ...(warningParts.length > 0 ? { warningMessage: warningParts.join(" ") } : {}),
    exceedsOnlyQuota: totalAppliedAbsent > 0,
  };
}

/**
 * Determine how much of a leave request's `leaves` / `absent` impact belongs to a specific
 * calendar year (used so `users.leavesTaken` / `users.absentDays` ONLY reflect current-year leaves
 * and 2026 leaves never deduct from 2027's user counters).
 */
export function getLeaveYearImpact(params: {
  leave: {
    fromDate: string;
    toDate: string;
    status?: string;
    appliedLeaves?: number;
    appliedAbsent?: number;
    quotaByYear?: Record<string, { workingDays: number; appliedLeaves: number; appliedAbsent: number }>;
  };
  targetYear: number;
  bankHolidays?: string[];
  companyHolidays?: string[];
  annualCap?: number;
}): { leaves: number; absent: number } {
  const { leave, targetYear, bankHolidays = [], companyHolidays = [], annualCap = Number.MAX_SAFE_INTEGER } = params;
  const yearEntry = leave.quotaByYear?.[String(targetYear)];
  if (yearEntry) {
    return {
      leaves: Math.max(0, Number(yearEntry.appliedLeaves) || 0),
      absent: Math.max(0, Number(yearEntry.appliedAbsent) || 0),
    };
  }

  const byYear = countWorkingDaysByYear(leave.fromDate, leave.toDate, bankHolidays, companyHolidays);
  const yearWorking = byYear.get(targetYear) ?? 0;
  if (yearWorking <= 0) return { leaves: 0, absent: 0 };

  const totalWorking = Array.from(byYear.values()).reduce((s, n) => s + n, 0);
  const totalLeaves =
    typeof leave.appliedLeaves === "number"
      ? leave.appliedLeaves
      : leave.status === "approved"
      ? Math.min(totalWorking, annualCap)
      : 0;
  const totalAbsent =
    typeof leave.appliedAbsent === "number"
      ? leave.appliedAbsent
      : leave.status === "approved"
      ? Math.max(0, totalWorking - totalLeaves)
      : leave.status === "rejected"
      ? totalWorking
      : 0;

  if (byYear.size === 1) {
    return { leaves: totalLeaves, absent: totalAbsent };
  }

  // Fallback proportional split for legacy cross-year requests without quotaByYear
  const sortedYears = Array.from(byYear.entries()).sort((a, b) => a[0] - b[0]);
  let remL = totalLeaves;
  let remA = totalAbsent;
  for (const [yr, days] of sortedYears) {
    const takeL = Math.min(days, remL);
    remL -= takeL;
    const room = Math.max(0, days - takeL);
    const takeA = Math.min(room, remA);
    remA -= takeA;
    if (yr === targetYear) return { leaves: takeL, absent: takeA };
  }
  return { leaves: 0, absent: 0 };
}


/**
 * lib/leaveServer.ts
 *
 * Server-only leave utilities that require Firestore (firebase-admin).
 * This file must NEVER be imported by client components ("use client").
 * Client components should import from @/lib/leaveCalculation instead.
 */

import { getDoc, getCollection, updateDoc } from "@/lib/localdb";
import { countWorkingDaysByMonth, listDateRange, normalizeName } from "@/lib/leaveCalculation";
import { computeCountsFromDaily, isAttendanceHoliday } from "@/lib/attendanceCount";
import type { AttendanceRecord } from "@/types/attendance";

export function toDocId(monthLabel: string): string {
  return monthLabel.replace(/\s+/g, "-");
}

function getMonthLabelYear(monthLabel: string): number | null {
  const parsed = new Date("01 " + String(monthLabel ?? "").trim());
  return Number.isNaN(parsed.getTime()) ? null : parsed.getFullYear();
}

/**
 * If `yearHistory/<year>` exists (e.g., 2026 historical snapshot), sync any updated month
 * into that snapshot too so Attendance History stays in lockstep with live retroactive 2026 edits.
 */
async function syncMonthToYearHistoryIfPresent(monthLabel: string): Promise<void> {
  const yr = getMonthLabelYear(monthLabel);
  if (!yr) return;
  try {
    const [monthDoc, histDoc] = await Promise.all([
      getDoc<{ monthLabel: string; rawRange: string; fileName: string; records: AttendanceRecord[] }>(
        "monthlyAttendance",
        toDocId(monthLabel),
        true
      ),
      getDoc<{ year: number; months?: Array<{ monthLabel: string }> }>("yearHistory", String(yr), false),
    ]);
    if (!monthDoc || !histDoc || !Array.isArray(histDoc.months)) return;
    const { id: _id, ...monthSnapshot } = monthDoc as Record<string, unknown> & { id?: string };
    void _id;
    const idx = histDoc.months.findIndex((m) => m.monthLabel === monthLabel);
    const nextMonths = [...histDoc.months];
    if (idx >= 0) nextMonths[idx] = monthSnapshot as { monthLabel: string };
    else nextMonths.push(monthSnapshot as { monthLabel: string });
    await updateDoc("yearHistory", String(yr), { year: yr, months: nextMonths });
  } catch {
    // Non-fatal
  }
}

function recordMatchesEmployee(
  record: Pick<AttendanceRecord, "employeeCode" | "employeeName">,
  userName: string,
  employeeCode?: string
): boolean {
  const code = String(employeeCode ?? "").trim().toLowerCase();
  const recCode = String(record.employeeCode ?? "").trim().toLowerCase();
  if (code && code !== "—" && code !== "-" && recCode && recCode === code) {
    return true;
  }
  return normalizeName(record.employeeName) === normalizeName(userName);
}

export async function adjustMonthlyAttendance(
  userName: string,
  monthLabel: string,
  deltaLeaves: number,
  deltaAbsent: number,
  employeeCode?: string
): Promise<void> {
  const docId = toDocId(monthLabel);
  let monthDoc = await getDoc<{
    monthLabel: string;
    rawRange: string;
    fileName: string;
    records: AttendanceRecord[];
  }>("monthlyAttendance", docId, true);

  if (!monthDoc) {
    // Build a zero-filled roster from the chronologically latest uploaded month
    const allMonths = await getCollection<{
      monthLabel: string;
      rawRange: string;
      fileName: string;
      records: AttendanceRecord[];
    }>("monthlyAttendance", undefined, true);
    allMonths.sort(
      (a, b) => new Date("01 " + a.monthLabel).getTime() - new Date("01 " + b.monthLabel).getTime()
    );
    const lastMonth = allMonths.length > 0 ? allMonths[allMonths.length - 1] : null;
    const templateRecords: AttendanceRecord[] = (lastMonth?.records ?? []).map((r) => ({
      employeeCode: r.employeeCode,
      employeeName: r.employeeName,
      present: 0,
      absent: 0,
      leaves: 0,
      balance: 0,
    }));

    if (!templateRecords.some((r) => recordMatchesEmployee(r, userName, employeeCode))) {
      templateRecords.push({
        employeeCode: employeeCode || "—",
        employeeName: userName,
        present: 0,
        absent: 0,
        leaves: 0,
        balance: 0,
      });
    }
    await updateDoc("monthlyAttendance", docId, {
      monthLabel,
      rawRange: "",
      fileName: "leave-generated",
      records: templateRecords as unknown as Record<string, unknown>[],
    });
    monthDoc = await getDoc("monthlyAttendance", docId, true);
  }

  if (!monthDoc) return;

  const records = Array.isArray(monthDoc.records)
    ? [...(monthDoc.records as AttendanceRecord[])]
    : [];
  const hasMatch = records.some((r) => recordMatchesEmployee(r, userName, employeeCode));
  if (!hasMatch) {
    records.push({
      employeeCode: employeeCode || "—",
      employeeName: userName,
      present: 0,
      absent: 0,
      leaves: 0,
      balance: 0,
    });
  }
  const updated = records.map((r) => {
    if (!recordMatchesEmployee(r, userName, employeeCode)) return r;
    return {
      ...r,
      leaves: Math.max(0, (Number(r.leaves) || 0) + deltaLeaves),
      absent: Math.max(0, (Number(r.absent) || 0) + deltaAbsent),
    };
  });
  await updateDoc("monthlyAttendance", docId, {
    records: updated as unknown as Record<string, unknown>[],
  });
  await syncMonthToYearHistoryIfPresent(monthLabel);
}

/**
 * Distribute leave/absent/present adjustments across all months spanned by fromDate..toDate.
 * When `quotaByYear` is passed, allocates each calendar year's exact leaves/absent deltas only
 * across months inside that year (so 2026 & 2027 quotas stay strictly separate).
 */
export async function adjustMonthlyAttendanceForRange(params: {
  userName: string;
  employeeCode?: string;
  fromDate: string;
  toDate: string;
  bankHolidays: string[];
  companyHolidays: string[];
  totalLeavesDelta: number;
  totalAbsentDelta: number;
  totalPresentDelta?: number;
  quotaByYear?: Record<string, { workingDays: number; appliedLeaves: number; appliedAbsent: number }>;
  quotaSign?: 1 | -1;
}): Promise<string[]> {
  const {
    userName,
    employeeCode,
    fromDate,
    toDate,
    bankHolidays,
    companyHolidays,
    totalLeavesDelta,
    totalAbsentDelta,
    totalPresentDelta = 0,
    quotaByYear,
    quotaSign = 1,
  } = params;

  const byMonth = countWorkingDaysByMonth(fromDate, toDate, bankHolidays, companyHolidays);
  const entries = Array.from(byMonth.entries());
  if (entries.length === 0) return [];

  const totalWorking = entries.reduce((sum, [, days]) => sum + days, 0);
  if (totalWorking <= 0) return [];

  const monthAllocations = new Map<string, { leaves: number; absent: number; present: number }>();

  if (quotaByYear && Object.keys(quotaByYear).length > 0) {
    // Group months by year and distribute each year's exact appliedLeaves / appliedAbsent
    const monthsByYear = new Map<number, Array<[string, number]>>();
    for (const [mLabel, days] of entries) {
      const yr = getMonthLabelYear(mLabel) ?? new Date(fromDate + "T00:00:00").getFullYear();
      const arr = monthsByYear.get(yr) ?? [];
      arr.push([mLabel, days]);
      monthsByYear.set(yr, arr);
    }

    let remPresent = totalPresentDelta;
    for (const [yr, yrMonths] of Array.from(monthsByYear.entries()).sort((a, b) => a[0] - b[0])) {
      const yrQuota = quotaByYear[String(yr)];
      let remL = yrQuota ? quotaSign * yrQuota.appliedLeaves : 0;
      let remA = yrQuota ? quotaSign * yrQuota.appliedAbsent : 0;

      for (let i = 0; i < yrMonths.length; i += 1) {
        const [mLabel, monthDays] = yrMonths[i];
        const isLastInYear = i === yrMonths.length - 1;
        let mLeaves = 0;
        let mAbsent = 0;
        if (remL >= 0 && remA >= 0) {
          mLeaves = isLastInYear ? remL : Math.min(monthDays, remL);
          remL -= mLeaves;
          const room = Math.max(0, monthDays - mLeaves);
          mAbsent = isLastInYear ? remA : Math.min(room, remA);
          remA -= mAbsent;
        } else {
          const takeL = isLastInYear ? Math.abs(remL) : Math.min(monthDays, Math.abs(remL));
          mLeaves = (remL < 0 ? -1 : 1) * takeL;
          remL -= mLeaves;
          const room = Math.max(0, monthDays - takeL);
          const takeA = isLastInYear ? Math.abs(remA) : Math.min(room, Math.abs(remA));
          mAbsent = (remA < 0 ? -1 : 1) * takeA;
          remA -= mAbsent;
        }

        let mPresent = 0;
        if (totalPresentDelta !== 0) {
          const takeP = Math.min(monthDays, Math.abs(remPresent));
          mPresent = (remPresent < 0 ? -1 : 1) * takeP;
          remPresent -= mPresent;
        }
        monthAllocations.set(mLabel, { leaves: mLeaves, absent: mAbsent, present: mPresent });
      }
    }
  } else {
    let remLeaves = totalLeavesDelta;
    let remAbsent = totalAbsentDelta;
    let remPresent = totalPresentDelta;

    for (let i = 0; i < entries.length; i += 1) {
      const [monthLabel, monthDays] = entries[i];
      const isLast = i === entries.length - 1;
      let mLeaves = 0;
      let mAbsent = 0;
      let mPresent = 0;

      if (totalLeavesDelta >= 0 && totalAbsentDelta >= 0) {
        mLeaves = isLast ? remLeaves : Math.min(monthDays, remLeaves);
        remLeaves -= mLeaves;
        const room = Math.max(0, monthDays - mLeaves);
        mAbsent = isLast ? remAbsent : Math.min(room, remAbsent);
        remAbsent -= mAbsent;
      } else {
        const signL = totalLeavesDelta < 0 ? -1 : 1;
        const absRemL = Math.abs(remLeaves);
        const takeL = isLast ? absRemL : Math.min(monthDays, absRemL);
        mLeaves = signL * takeL;
        remLeaves -= mLeaves;

        const signA = totalAbsentDelta < 0 ? -1 : 1;
        const absRemA = Math.abs(remAbsent);
        const room = Math.max(0, monthDays - takeL);
        const takeA = isLast ? absRemA : Math.min(room, absRemA);
        mAbsent = signA * takeA;
        remAbsent -= mAbsent;
      }

      if (totalPresentDelta !== 0) {
        const signP = totalPresentDelta < 0 ? -1 : 1;
        const absRemP = Math.abs(remPresent);
        const takeP = isLast ? absRemP : Math.min(monthDays, absRemP);
        mPresent = signP * takeP;
        remPresent -= mPresent;
      }
      monthAllocations.set(monthLabel, { leaves: mLeaves, absent: mAbsent, present: mPresent });
    }
  }

  for (const [monthLabel] of entries) {
    const alloc = monthAllocations.get(monthLabel) ?? { leaves: 0, absent: 0, present: 0 };
    await adjustMonthlyAttendance(userName, monthLabel, alloc.leaves, alloc.absent, employeeCode);
    if (alloc.present !== 0) {
      const docId = toDocId(monthLabel);
      const monthDoc = await getDoc<{ records: AttendanceRecord[] }>("monthlyAttendance", docId, true);
      if (monthDoc && Array.isArray(monthDoc.records)) {
        const updated = monthDoc.records.map((r) =>
          recordMatchesEmployee(r, userName, employeeCode)
            ? { ...r, present: Math.max(0, (Number(r.present) || 0) + alloc.present) }
            : r
        );
        await updateDoc("monthlyAttendance", docId, {
          records: updated as unknown as Record<string, unknown>[],
        });
        await syncMonthToYearHistoryIfPresent(monthLabel);
      }
    }
  }

  return entries.map(([m]) => m);
}

export type DailyStatusUpdateItem = {
  date: string;
  status: "leave" | "absent" | "wfh";
  leaveType?: "SL" | "PL" | "CL";
};

export function mergeMonthlyRecordWithLeaveDates(params: {
  record: AttendanceRecord;
  monthLabel: string;
  dateStatuses: DailyStatusUpdateItem[];
  bankHolidays: string[];
  companyHolidays: string[];
}): AttendanceRecord {
  const { record, monthLabel, dateStatuses, bankHolidays, companyHolidays } = params;
  const existingDaily = Array.isArray(record.daily) ? [...record.daily] : [];
  const wasFullSheet = existingDaily.length >= 15;
  const byDate = new Map(existingDaily.map((entry) => [entry.date, entry]));

  for (const item of dateStatuses) {
    if (isAttendanceHoliday(item.date, bankHolidays, companyHolidays)) continue;
    const existing = byDate.get(item.date);
    byDate.set(item.date, {
      ...(existing ?? {}),
      date: item.date,
      time: "",
      status: item.status,
      isManual: true,
      ...(item.status === "leave" && item.leaveType ? { leaveType: item.leaveType } : {}),
    });
  }

  const mergedDaily = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));

  if (!wasFullSheet) {
    // Summary Excel sheets or partial months (<15 daily rows) already received exact numeric deltas via
    // adjustMonthlyAttendanceForRange; do NOT wipe out summary `present` counts using partial daily[].
    return {
      ...record,
      daily: mergedDaily,
    };
  }

  return {
    ...record,
    daily: mergedDaily,
    ...computeCountsFromDaily({
      daily: mergedDaily,
      monthLabel,
      bankHolidays,
      companyHolidays,
    }),
  };
}

async function applyDateStatusesAcrossMonths(params: {
  userName: string;
  employeeCode?: string;
  items: DailyStatusUpdateItem[];
  bankHolidays: string[];
  companyHolidays: string[];
}): Promise<void> {
  const { userName, employeeCode, items, bankHolidays, companyHolidays } = params;
  const byMonth = new Map<string, DailyStatusUpdateItem[]>();

  for (const item of items) {
    const dObj = new Date(item.date + "T00:00:00");
    if (Number.isNaN(dObj.getTime())) continue;
    const monthLabel = dObj.toLocaleString("en-US", { month: "short", year: "numeric" });
    const list = byMonth.get(monthLabel) ?? [];
    list.push(item);
    byMonth.set(monthLabel, list);
  }

  for (const [monthLabel, dateStatuses] of Array.from(byMonth.entries())) {
    const docId = toDocId(monthLabel);
    const monthDoc = await getDoc<{ records: AttendanceRecord[] }>("monthlyAttendance", docId, true);
    if (!monthDoc || !Array.isArray(monthDoc.records)) continue;

    const updated = monthDoc.records.map((record) =>
      recordMatchesEmployee(record, userName, employeeCode)
        ? mergeMonthlyRecordWithLeaveDates({
            record,
            monthLabel,
            dateStatuses,
            bankHolidays,
            companyHolidays,
          })
        : record
    );

    await updateDoc("monthlyAttendance", docId, {
      records: updated as unknown as Record<string, unknown>[],
    });
    await syncMonthToYearHistoryIfPresent(monthLabel);
  }
}

export async function applyLeaveDailyStatusAcrossMonths(params: {
  userName: string;
  employeeCode?: string;
  fromDate: string;
  toDate: string;
  status: "approved" | "rejected";
  appliedLeaves: number;
  bankHolidays: string[];
  companyHolidays: string[];
  leaveType?: "SL" | "PL" | "CL" | "UL";
  quotaByYear?: Record<string, { workingDays: number; appliedLeaves: number; appliedAbsent: number }>;
}): Promise<void> {
  const {
    userName,
    employeeCode,
    fromDate,
    toDate,
    status,
    appliedLeaves,
    bankHolidays,
    companyHolidays,
    leaveType,
    quotaByYear,
  } = params;

  const workingDates = listDateRange(fromDate, toDate).filter(
    (d) => !isAttendanceHoliday(d, bankHolidays, companyHolidays)
  );
  if (workingDates.length === 0) return;

  let items: DailyStatusUpdateItem[];
  if (quotaByYear && Object.keys(quotaByYear).length > 0) {
    const usedPaidPerYear = new Map<string, number>();
    items = workingDates.map((dateStr) => {
      const yr = dateStr.slice(0, 4);
      const yrPaidAllowance =
        status === "approved" && leaveType !== "UL"
          ? Math.max(0, Math.floor(quotaByYear[yr]?.appliedLeaves ?? 0))
          : 0;
      const used = usedPaidPerYear.get(yr) ?? 0;
      const dayStatus: "leave" | "absent" = used < yrPaidAllowance ? "leave" : "absent";
      if (dayStatus === "leave") usedPaidPerYear.set(yr, used + 1);
      const validType =
        dayStatus === "leave" && (leaveType === "SL" || leaveType === "PL" || leaveType === "CL")
          ? leaveType
          : undefined;
      return { date: dateStr, status: dayStatus, leaveType: validType };
    });
  } else {
    const paidSlots = status === "approved" && leaveType !== "UL" ? Math.max(0, Math.floor(appliedLeaves)) : 0;
    items = workingDates.map((dateStr, idx) => {
      const dayStatus: "leave" | "absent" = idx < paidSlots ? "leave" : "absent";
      const validType =
        dayStatus === "leave" && (leaveType === "SL" || leaveType === "PL" || leaveType === "CL")
          ? leaveType
          : undefined;
      return { date: dateStr, status: dayStatus, leaveType: validType };
    });
  }

  await applyDateStatusesAcrossMonths({ userName, employeeCode, items, bankHolidays, companyHolidays });
}

export async function applyWfhDailyStatusAcrossMonths(params: {
  userName: string;
  employeeCode?: string;
  fromDate: string;
  toDate: string;
  bankHolidays: string[];
  companyHolidays: string[];
}): Promise<void> {
  const { userName, employeeCode, fromDate, toDate, bankHolidays, companyHolidays } = params;
  const workingDates = listDateRange(fromDate, toDate).filter(
    (d) => !isAttendanceHoliday(d, bankHolidays, companyHolidays)
  );
  if (workingDates.length === 0) return;

  const items: DailyStatusUpdateItem[] = workingDates.map((dateStr) => ({
    date: dateStr,
    status: "wfh",
  }));

  await applyDateStatusesAcrossMonths({ userName, employeeCode, items, bankHolidays, companyHolidays });
}

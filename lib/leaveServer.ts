/**
 * lib/leaveServer.ts
 *
 * Server-only leave utilities that require Firestore (firebase-admin).
 * This file must NEVER be imported by client components ("use client").
 * Client components should import from @/lib/leaveCalculation instead.
 */

import { getDoc, getCollection, updateDoc } from "@/lib/localdb";
import { countWorkingDaysByMonth, normalizeName } from "@/lib/leaveCalculation";
import type { AttendanceRecord } from "@/types/attendance";

export function toDocId(monthLabel: string): string {
  return monthLabel.replace(/\s+/g, "-");
}

export async function adjustMonthlyAttendance(
  userName: string,
  monthLabel: string,
  deltaLeaves: number,
  deltaAbsent: number
): Promise<void> {
  const docId = toDocId(monthLabel);
  let monthDoc = await getDoc<{
    monthLabel: string;
    rawRange: string;
    fileName: string;
    records: AttendanceRecord[];
  }>("monthlyAttendance", docId);

  const normTarget = normalizeName(userName);

  if (!monthDoc) {
    // Build a zero-filled roster from the most recent uploaded month
    const allMonths = await getCollection<{
      monthLabel: string;
      rawRange: string;
      fileName: string;
      records: AttendanceRecord[];
    }>("monthlyAttendance");
    const lastMonth = allMonths.length > 0 ? allMonths[allMonths.length - 1] : null;
    const templateRecords: AttendanceRecord[] = (lastMonth?.records ?? []).map((r) => ({
      employeeCode: r.employeeCode,
      employeeName: r.employeeName,
      present: 0,
      absent: 0,
      leaves: 0,
      balance: 0,
    }));

    if (!templateRecords.some((r) => normalizeName(r.employeeName) === normTarget)) {
      templateRecords.push({
        employeeCode: "—",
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
    monthDoc = await getDoc("monthlyAttendance", docId);
  }

  if (!monthDoc) return;

  const records = Array.isArray(monthDoc.records)
    ? (monthDoc.records as AttendanceRecord[])
    : [];
  const updated = records.map((r) => {
    if (normalizeName(r.employeeName) !== normTarget) return r;
    return {
      ...r,
      leaves: Math.max(0, (Number(r.leaves) || 0) + deltaLeaves),
      absent: Math.max(0, (Number(r.absent) || 0) + deltaAbsent),
    };
  });
  await updateDoc("monthlyAttendance", docId, {
    records: updated as unknown as Record<string, unknown>[],
  });
}

/**
 * Distribute leave/absent/present adjustments across all months spanned by fromDate..toDate.
 */
export async function adjustMonthlyAttendanceForRange(params: {
  userName: string;
  fromDate: string;
  toDate: string;
  bankHolidays: string[];
  companyHolidays: string[];
  totalLeavesDelta: number;
  totalAbsentDelta: number;
  totalPresentDelta?: number;
}): Promise<string[]> {
  const {
    userName,
    fromDate,
    toDate,
    bankHolidays,
    companyHolidays,
    totalLeavesDelta,
    totalAbsentDelta,
    totalPresentDelta = 0,
  } = params;

  const byMonth = countWorkingDaysByMonth(fromDate, toDate, bankHolidays, companyHolidays);
  const entries = Array.from(byMonth.entries());
  if (entries.length === 0) return [];

  const totalWorking = entries.reduce((sum, [, days]) => sum + days, 0);
  if (totalWorking <= 0) return [];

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

    await adjustMonthlyAttendance(userName, monthLabel, mLeaves, mAbsent);
    if (mPresent !== 0) {
      const docId = toDocId(monthLabel);
      const monthDoc = await getDoc<{ records: AttendanceRecord[] }>("monthlyAttendance", docId);
      if (monthDoc && Array.isArray(monthDoc.records)) {
        const normTarget = normalizeName(userName);
        const updated = monthDoc.records.map((r) =>
          normalizeName(r.employeeName) === normTarget
            ? { ...r, present: Math.max(0, (Number(r.present) || 0) + mPresent) }
            : r
        );
        await updateDoc("monthlyAttendance", docId, {
          records: updated as unknown as Record<string, unknown>[],
        });
      }
    }
  }

  return entries.map(([m]) => m);
}

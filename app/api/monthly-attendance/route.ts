import fs from "fs";
import path from "path";
import { NextRequest, NextResponse } from "next/server";
import { getCollection, getDoc, updateDoc, deleteDoc } from "@/lib/localdb";
import { isPredefinedBankHoliday } from "@/lib/bankHolidays";
import { computeCountsFromDaily, isValidAttendanceEmployeeRow, mergeNormalizedAttendanceRecords, normalizeAttendanceName } from "@/lib/attendanceCount";
import { annotateDailyWithFlags, computeAttendanceFlagSummary } from "@/lib/attendanceFlags";
import { createEmployeeMonthlyAttendancePdfBytes } from "@/lib/attendanceReportPdf";
import { sendAttendanceReportEmail } from "@/lib/emailService";
import { DIRECT_PAYSLIP_EMPLOYEES, HARDCODED_SALARY_CONFIG, resolveConfiguredEmployeeEmail } from "@/lib/salaryBreakdown";
import { savePayslipsForMonth, type PayrollAttendanceRecord, type PayrollUser } from "@/lib/payroll";
import { generateMonthlyPayroll } from "@/lib/payrollService";
import { requireAdmin, requireAuth } from "@/lib/authServer";
import type { AttendanceDayEntry } from "@/types/attendance";

export const dynamic = "force-dynamic";

// Each monthly attendance snapshot is stored as a document in
// the "monthlyAttendance" collection, keyed by a sanitised monthLabel
// e.g. "Jan-2026" -> { monthLabel, rawRange, fileName, records: [...] }

function toDocId(monthLabel: string): string {
  return monthLabel.replace(/\s+/g, "-");
}

function isHolidayDate(
  dateStr: string,
  bankHolidays: string[],
  companyHolidays: string[]
): boolean {
  return isPredefinedBankHoliday(dateStr) || bankHolidays.includes(dateStr) || companyHolidays.includes(dateStr);
}

function listDateRange(fromDate: string, toDate: string): string[] {
  const [safeFrom, safeTo] = fromDate <= toDate ? [fromDate, toDate] : [toDate, fromDate];
  const start = new Date(safeFrom + "T00:00:00");
  const end = new Date(safeTo + "T00:00:00");
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return [];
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

function filterDatesForMonth(monthLabel: string, dates: string[]): string[] {
  const base = new Date("01 " + monthLabel);
  if (Number.isNaN(base.getTime())) return dates;
  const targetYear = base.getFullYear();
  const targetMonth = base.getMonth();
  return dates.filter((dateStr) => {
    const date = new Date(dateStr + "T00:00:00");
    return date.getFullYear() === targetYear && date.getMonth() === targetMonth;
  });
}

type AttRecord = {
  employeeCode: string;
  employeeName: string;
  present: number;
  absent: number;
  leaves: number;
  balance: number;
  daily?: AttendanceDayEntry[];
  [key: string]: unknown;
};

type LeaveDoc = {
  id?: string;
  userId: string;
  fromDate: string;
  toDate: string;
  status: "pending" | "approved" | "rejected";
  deletionRequested?: boolean;
  leaveType?: "SL" | "CL" | "PL" | "UL";
};

type WfhDoc = {
  id?: string;
  userId: string;
  fromDate: string;
  toDate: string;
  status: "pending" | "approved" | "rejected";
  deletionRequested?: boolean;
};

type UserDoc = {
  id: string;
  name: string;
  email?: string;
  employeeCode?: string;
  designation?: string;
  department?: string;
  role?: string;
  isExEmployee?: boolean;
};

function readDroxcareLogoBytes(): Uint8Array | null {
  try {
    const p = path.join(process.cwd(), "public", "droxcare-logo.png");
    if (fs.existsSync(p)) return new Uint8Array(fs.readFileSync(p));
  } catch {
    // Non-fatal
  }
  return null;
}

function buildAllowedAttendanceNameSet(users?: UserDoc[]): Set<string> | undefined {
  if (!Array.isArray(users) || users.length === 0) return undefined;
  const set = new Set<string>();
  for (const u of users) {
    if (u?.name) set.add(normalizeAttendanceName(u.name));
  }
  for (const key of Object.keys(HARDCODED_SALARY_CONFIG)) {
    set.add(normalizeAttendanceName(key));
  }
  for (const key of DIRECT_PAYSLIP_EMPLOYEES) {
    set.add(normalizeAttendanceName(key));
  }
  return set;
}

function enrichRecordsWithLateFlags(
  records: AttRecord[],
  monthLabel = "",
  allowedNames?: Set<string>
): AttRecord[] {
  const validOnly = records.filter((rec) =>
    isValidAttendanceEmployeeRow(
      { employeeName: rec.employeeName, employeeCode: rec.employeeCode },
      allowedNames
    )
  );
  const merged = mergeNormalizedAttendanceRecords(validOnly, monthLabel);
  return merged.map((rec) => {
    const annotatedDaily = Array.isArray(rec.daily) ? annotateDailyWithFlags(rec.daily) : undefined;
    const summary = computeAttendanceFlagSummary({
      present: Number(rec.present) || 0,
      absent: Number(rec.absent) || 0,
      leaves: Number(rec.leaves) || 0,
      daily: annotatedDaily,
    });
    return {
      ...rec,
      onTimeDays: summary.onTimeDays,
      lateYellowDays: summary.lateYellowDays,
      lateRedDays: summary.lateRedDays,
      wfhDays: summary.wfhDays,
      ...(annotatedDaily ? { daily: annotatedDaily } : {}),
    };
  });
}

async function dispatchAttendanceReportEmailsForMonth(params: {
  monthLabel: string;
  rawRange?: string;
  records: AttRecord[];
  users: UserDoc[];
}): Promise<{ attempted: number; sent: number; skipped: number; failed: number; errors: string[] }> {
  const { monthLabel, rawRange, records, users } = params;
  const userByName = new Map<string, UserDoc>();
  const userByCode = new Map<string, UserDoc>();
  for (const u of users) {
    if (u.name) userByName.set(normalizeAttendanceName(u.name), u);
    if (u.employeeCode) userByCode.set(String(u.employeeCode).trim().toUpperCase(), u);
  }

  const logoBytes = readDroxcareLogoBytes();
  let attempted = 0;
  let sent = 0;
  let skipped = 0;
  let failed = 0;
  const errors: string[] = [];

  for (const rec of records) {
    const matchedUser =
      userByName.get(normalizeAttendanceName(rec.employeeName)) ||
      (rec.employeeCode ? userByCode.get(String(rec.employeeCode).trim().toUpperCase()) : undefined);

    const email = String(
      matchedUser?.email || resolveConfiguredEmployeeEmail(rec.employeeName) || ""
    )
      .trim()
      .toLowerCase();
    if (!email || !email.includes("@") || matchedUser?.isExEmployee) {
      skipped += 1;
      continue;
    }

    attempted += 1;
    try {
      const summary = computeAttendanceFlagSummary({
        present: Number(rec.present) || 0,
        absent: Number(rec.absent) || 0,
        leaves: Number(rec.leaves) || 0,
        daily: rec.daily,
      });

      const pdfBytes = await createEmployeeMonthlyAttendancePdfBytes({
        employeeName: rec.employeeName || matchedUser?.name || "Employee",
        employeeCode: rec.employeeCode || matchedUser?.employeeCode || "-",
        designation: matchedUser?.designation,
        department: matchedUser?.department,
        email,
        monthLabel,
        rawRange,
        present: Number(rec.present) || 0,
        leaves: Number(rec.leaves) || 0,
        absent: Number(rec.absent) || 0,
        daily: rec.daily,
        logoBytes,
      });

      const res = await sendAttendanceReportEmail({
        employeeName: rec.employeeName || matchedUser?.name || "Employee",
        employeeEmail: email,
        employeeCode: rec.employeeCode || matchedUser?.employeeCode || "-",
        designation: matchedUser?.designation,
        department: matchedUser?.department,
        monthLabel,
        present: Number(rec.present) || 0,
        onTimeDays: summary.onTimeDays + summary.untrackedPresentDays,
        lateYellowDays: summary.lateYellowDays,
        lateRedDays: summary.lateRedDays,
        wfhDays: summary.wfhDays,
        leaves: Number(rec.leaves) || 0,
        absent: Number(rec.absent) || 0,
        attendanceRate: summary.attendanceRate,
        punctualityRate: summary.punctualityRate,
        flaggedDays: summary.flaggedEntries.map((f) => ({
          date: f.date,
          formattedTime: f.formattedTime,
          flag: f.flag,
          lateMinutes: f.lateMinutes,
        })),
        pdfBytes,
      });

      if (res.success) {
        sent += 1;
      } else {
        failed += 1;
        errors.push(`${rec.employeeName}: ${res.error || "Send failed"}`);
      }
    } catch (err) {
      failed += 1;
      errors.push(`${rec.employeeName}: ${err instanceof Error ? err.message : "Error"}`);
    }
  }

  return { attempted, sent, skipped, failed, errors: errors.slice(0, 10) };
}

function applyDailyStatusIdempotent(
  records: AttRecord[],
  userName: string,
  dates: string[],
  status: "leave" | "wfh" | "absent",
  bankHolidays: string[],
  companyHolidays: string[],
  leaveType?: "SL" | "PL" | "CL"
): AttRecord[] {
  if (dates.length === 0) return records;
  const nameKey = normalizeAttendanceName(userName);
  let matched = false;

  const updated = records.map((record) => {
    if (normalizeAttendanceName(String(record.employeeName ?? "")) !== nameKey) return record;
    matched = true;
    const daily = Array.isArray(record.daily) ? [...record.daily] : [];
    const byDate = new Map(daily.map((entry) => [entry.date, entry]));

    for (const dateStr of dates) {
      if (isHolidayDate(dateStr, bankHolidays, companyHolidays)) continue;
      const existing = byDate.get(dateStr);
      // Respect explicit manual Admin day overrides
      if (existing?.isManual) continue;
      byDate.set(dateStr, {
        ...(existing ?? {}),
        date: dateStr,
        time: status === "wfh" ? "WFH" : "",
        status,
        ...(leaveType ? { leaveType } : {}),
      });
    }

    return {
      ...record,
      daily: Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date)),
    };
  });

  if (!matched) {
    const newDaily: AttendanceDayEntry[] = [];
    for (const dateStr of dates) {
      if (isHolidayDate(dateStr, bankHolidays, companyHolidays)) continue;
      newDaily.push({
        date: dateStr,
        time: status === "wfh" ? "WFH" : "",
        status,
        ...(leaveType ? { leaveType } : {}),
      });
    }
    if (newDaily.length > 0) {
      updated.push({
        employeeCode: "-",
        employeeName: userName,
        present: 0,
        absent: 0,
        leaves: 0,
        balance: 0,
        daily: newDaily.sort((a, b) => a.date.localeCompare(b.date)),
      });
    }
  }

  return updated;
}

function reconcileMonthRecords(params: {
  monthLabel: string;
  records: AttRecord[];
  userNameById: Map<string, string>;
  leaves: LeaveDoc[];
  wfhRequests: WfhDoc[];
  bankHolidays: string[];
  companyHolidays: string[];
}): AttRecord[] {
  const { monthLabel, records, userNameById, leaves, wfhRequests, bankHolidays, companyHolidays } = params;
  let adjustedRecords = Array.isArray(records) ? records.map((r) => ({ ...r })) : [];

  // 1a. Mark rejected or Unpaid (UL) leave requests as "absent" (Unpaid Leave / LOP)
  for (const leave of leaves) {
    if (leave.deletionRequested) continue;
    const isRejected = leave.status === "rejected";
    const isApprovedUnpaid = leave.status === "approved" && leave.leaveType === "UL";
    if (!isRejected && !isApprovedUnpaid) continue;
    if (!leave.fromDate || !leave.toDate) continue;
    const leaveDates = filterDatesForMonth(monthLabel, listDateRange(leave.fromDate, leave.toDate));
    if (leaveDates.length === 0) continue;
    const userName = userNameById.get(leave.userId);
    if (!userName) continue;

    adjustedRecords = applyDailyStatusIdempotent(
      adjustedRecords,
      userName,
      leaveDates,
      "absent",
      bankHolidays,
      companyHolidays
    );
  }

  // 1b. Idempotently overlay approved paid leaves (PL / SL / CL) spanning any day inside monthLabel
  for (const leave of leaves) {
    if (leave.status !== "approved" || leave.deletionRequested || leave.leaveType === "UL") continue;
    if (!leave.fromDate || !leave.toDate) continue;
    const leaveDates = filterDatesForMonth(monthLabel, listDateRange(leave.fromDate, leave.toDate));
    if (leaveDates.length === 0) continue;
    const userName = userNameById.get(leave.userId);
    if (!userName) continue;

    adjustedRecords = applyDailyStatusIdempotent(
      adjustedRecords,
      userName,
      leaveDates,
      "leave",
      bankHolidays,
      companyHolidays,
      leave.leaveType
    );
  }

  // 2. Idempotently overlay all approved WFH requests spanning any day inside monthLabel
  for (const wfh of wfhRequests) {
    if (wfh.status !== "approved" || wfh.deletionRequested) continue;
    if (!wfh.fromDate || !wfh.toDate) continue;
    const wfhDates = filterDatesForMonth(monthLabel, listDateRange(wfh.fromDate, wfh.toDate));
    if (wfhDates.length === 0) continue;
    const userName = userNameById.get(wfh.userId);
    if (!userName) continue;

    adjustedRecords = applyDailyStatusIdempotent(
      adjustedRecords,
      userName,
      wfhDates,
      "wfh",
      bankHolidays,
      companyHolidays
    );
  }

  // 3. Derive authoritative present / absent / leaves counts directly from daily[] when present,
  //    or safely cap legacy summary-only rows to actual days in the month.
  const monthDateForDays = new Date("01 " + monthLabel);
  const daysInMonth = !Number.isNaN(monthDateForDays.getTime())
    ? new Date(monthDateForDays.getFullYear(), monthDateForDays.getMonth() + 1, 0).getDate()
    : 31;

  return adjustedRecords.map((r) => {
    if (Array.isArray(r.daily) && r.daily.length > 0) {
      const counts = computeCountsFromDaily({
        daily: r.daily,
        monthLabel,
        bankHolidays,
        companyHolidays,
      });
      return {
        ...r,
        present: counts.present,
        absent: counts.absent,
        leaves: counts.leaves,
      };
    }

    const p = Math.max(0, Number(r.present) || 0);
    const a = Math.max(0, Number(r.absent) || 0);
    const l = Math.max(0, Number(r.leaves) || 0);
    const sum = p + a + l;
    if (sum <= daysInMonth) return { ...r, present: p, absent: a, leaves: l };
    const excess = sum - daysInMonth;
    const absentRed = Math.min(a, excess);
    const newAbsent = Math.max(0, a - absentRed);
    const rem = excess - absentRed;
    const newPresent = Math.max(0, p - rem);
    return { ...r, present: newPresent, absent: newAbsent, leaves: l };
  });
}

// GET /api/monthly-attendance — return all saved months, sorted oldest -> newest
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;
    const fresh = new URL(req.url).searchParams.get("fresh") === "1";
    const [docs, users] = await Promise.all([
      getCollection<{ id: string; monthLabel?: string; records?: AttRecord[] }>(
        "monthlyAttendance",
        undefined,
        fresh
      ),
      getCollection<UserDoc>("users", undefined, fresh),
    ]);
    const allowedNames = buildAllowedAttendanceNameSet(users);
    docs.sort((a, b) => {
      const ta = new Date("01 " + String(a.monthLabel ?? ""));
      const tb = new Date("01 " + String(b.monthLabel ?? ""));
      return ta.getTime() - tb.getTime();
    });
    const normalizedDocs = docs.map((d) => ({
      ...d,
      records: Array.isArray(d.records)
        ? mergeNormalizedAttendanceRecords(
            d.records.filter((r) =>
              isValidAttendanceEmployeeRow(
                { employeeName: r.employeeName, employeeCode: r.employeeCode },
                allowedNames
              )
            ),
            String(d.monthLabel ?? "")
          )
        : [],
    }));
    return NextResponse.json({ months: normalizedDocs }, { status: 200 });
  } catch (error) {
    console.error("GET monthly-attendance error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

// POST /api/monthly-attendance — upsert a month's data accurately (without double-counting leaves/WFH)
export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    const body = await req.json();
    const { monthLabel, rawRange, fileName, records, sendEmails = true } = body;

    if (!monthLabel || !Array.isArray(records)) {
      return NextResponse.json(
        { error: "monthLabel and records are required." },
        { status: 400 }
      );
    }

    const [users, policiesDoc, leaves, wfhRequests] = await Promise.all([
      getCollection<UserDoc>("users"),
      getDoc<{
        bankHolidays?: string[];
        companyHolidays?: string[];
        hraRate?: number;
        daRate?: number;
        allowanceRate?: number;
        pfRate?: number;
        taxRate?: number;
      }>("policies", "default"),
      getCollection<LeaveDoc>("leaveRequests"),
      getCollection<WfhDoc>("wfhRequests"),
    ]);

    const userNameById = new Map<string, string>();
    for (const user of users) {
      if (user?.id && user?.name) userNameById.set(user.id, user.name);
    }

    const bankHolidays = policiesDoc?.bankHolidays ?? [];
    const companyHolidays = policiesDoc?.companyHolidays ?? [];
    const payrollConfig: Record<string, number> = {};
    if (typeof policiesDoc?.hraRate === "number") payrollConfig.hraRate = policiesDoc.hraRate;
    if (typeof policiesDoc?.daRate === "number") payrollConfig.daRate = policiesDoc.daRate;
    if (typeof policiesDoc?.allowanceRate === "number") payrollConfig.allowanceRate = policiesDoc.allowanceRate;
    if (typeof policiesDoc?.pfRate === "number") payrollConfig.pfRate = policiesDoc.pfRate;
    if (typeof policiesDoc?.taxRate === "number") payrollConfig.taxRate = policiesDoc.taxRate;

    const allowedNames = buildAllowedAttendanceNameSet(users);
    const adjustedRecords = enrichRecordsWithLateFlags(
      reconcileMonthRecords({
        monthLabel,
        records: (records as AttRecord[]).filter((r) =>
          isValidAttendanceEmployeeRow(
            { employeeName: r.employeeName, employeeCode: r.employeeCode },
            allowedNames
          )
        ),
        userNameById,
        leaves,
        wfhRequests,
        bankHolidays,
        companyHolidays,
      }),
      monthLabel,
      allowedNames
    );

    const docId = toDocId(monthLabel);
    await updateDoc("monthlyAttendance", docId, { monthLabel, rawRange, fileName, records: adjustedRecords });

    const monthDate = new Date("01 " + monthLabel);
    if (!Number.isNaN(monthDate.getTime())) {
      const payrollUsers = users as unknown as PayrollUser[];
      await savePayslipsForMonth(monthLabel, adjustedRecords as PayrollAttendanceRecord[], payrollUsers, payrollConfig);
      await generateMonthlyPayroll(
        monthDate.getFullYear(),
        monthDate.getMonth() + 1,
        bankHolidays,
        companyHolidays,
        payrollConfig,
        true
      );
    }

    const totalYellowFlags = adjustedRecords.reduce((s, r) => s + (Number(r.lateYellowDays) || 0), 0);
    const totalRedFlags = adjustedRecords.reduce((s, r) => s + (Number(r.lateRedDays) || 0), 0);

    let emailSummary: { attempted: number; sent: number; skipped: number; failed: number; errors: string[] } | null =
      null;
    if (sendEmails !== false) {
      emailSummary = await dispatchAttendanceReportEmailsForMonth({
        monthLabel,
        rawRange,
        records: adjustedRecords,
        users,
      });
    }

    return NextResponse.json(
      {
        message: "Saved.",
        docId,
        records: adjustedRecords,
        lateFlags: { yellow: totalYellowFlags, red: totalRedFlags },
        emailSummary,
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("POST monthly-attendance error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

// PATCH /api/monthly-attendance — recalculate & sync summary totals from daily[] across all months (or one month)
export async function PATCH(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;

    let targetMonthLabel = "";
    try {
      const body = await req.json();
      targetMonthLabel = typeof body?.monthLabel === "string" ? body.monthLabel.trim() : "";
    } catch {
      targetMonthLabel = "";
    }

    const [months, users, policiesDoc, leaves, wfhRequests] = await Promise.all([
      getCollection<{ id: string; monthLabel: string; rawRange?: string; fileName?: string; records: AttRecord[] }>("monthlyAttendance", undefined, true),
      getCollection<UserDoc>("users", undefined, true),
      getDoc<{
        bankHolidays?: string[];
        companyHolidays?: string[];
        hraRate?: number;
        daRate?: number;
        allowanceRate?: number;
        pfRate?: number;
        taxRate?: number;
      }>("policies", "default", true),
      getCollection<LeaveDoc>("leaveRequests", undefined, true),
      getCollection<WfhDoc>("wfhRequests", undefined, true),
    ]);

    const userNameById = new Map<string, string>();
    for (const user of users) {
      if (user?.id && user?.name) userNameById.set(user.id, user.name);
    }

    const bankHolidays = policiesDoc?.bankHolidays ?? [];
    const companyHolidays = policiesDoc?.companyHolidays ?? [];
    const payrollConfig: Record<string, number> = {};
    if (typeof policiesDoc?.hraRate === "number") payrollConfig.hraRate = policiesDoc.hraRate;
    if (typeof policiesDoc?.daRate === "number") payrollConfig.daRate = policiesDoc.daRate;
    if (typeof policiesDoc?.allowanceRate === "number") payrollConfig.allowanceRate = policiesDoc.allowanceRate;
    if (typeof policiesDoc?.pfRate === "number") payrollConfig.pfRate = policiesDoc.pfRate;
    if (typeof policiesDoc?.taxRate === "number") payrollConfig.taxRate = policiesDoc.taxRate;

    const toProcess = targetMonthLabel
      ? months.filter((m) => m.monthLabel === targetMonthLabel)
      : months;

    const allowedNames = buildAllowedAttendanceNameSet(users);
    let updatedMonths = 0;
    for (const m of toProcess) {
      const reconciled = enrichRecordsWithLateFlags(
        reconcileMonthRecords({
          monthLabel: m.monthLabel,
          records: (m.records ?? []).filter((r) =>
            isValidAttendanceEmployeeRow(
              { employeeName: r.employeeName, employeeCode: r.employeeCode },
              allowedNames
            )
          ),
          userNameById,
          leaves,
          wfhRequests,
          bankHolidays,
          companyHolidays,
        }),
        m.monthLabel,
        allowedNames
      );
      await updateDoc("monthlyAttendance", m.id, { records: reconciled });
      await savePayslipsForMonth(
        m.monthLabel,
        reconciled as PayrollAttendanceRecord[],
        users as unknown as PayrollUser[],
        payrollConfig
      );
      updatedMonths += 1;
    }

    return NextResponse.json(
      { success: true, updatedMonths, message: `Synchronized ${updatedMonths} month(s).` },
      { status: 200 }
    );
  } catch (error) {
    console.error("PATCH monthly-attendance error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

// DELETE /api/monthly-attendance
//   ?monthLabel=Jan-2026  -> delete that specific month only
//   (no param)            -> delete ALL months (called on year archive)
export async function DELETE(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    const { searchParams } = new URL(req.url);
    const monthLabel = searchParams.get("monthLabel");

    if (monthLabel) {
      const docId = toDocId(monthLabel);
      await deleteDoc("monthlyAttendance", docId);
      return NextResponse.json({ message: "Deleted.", docId }, { status: 200 });
    }

    const docs = await getCollection("monthlyAttendance");
    for (const doc of docs) {
      await deleteDoc("monthlyAttendance", doc.id);
    }
    return NextResponse.json({ message: "Cleared.", count: docs.length }, { status: 200 });
  } catch (error) {
    console.error("DELETE monthly-attendance error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

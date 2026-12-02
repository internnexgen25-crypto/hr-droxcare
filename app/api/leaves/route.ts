import { NextRequest, NextResponse } from "next/server";
import { queryCollection, getCollection, addDoc, getDoc, updateDoc, incrementField, deleteDoc } from "@/lib/localdb";
import { LeaveRequest, Policies, User } from "@/lib/types";
import { isPredefinedBankHoliday } from "@/lib/bankHolidays";
import { notifyAdminAboutLeaveRequest } from "@/lib/leaveService";
import { sendLeaveStatusEmail } from "@/lib/emailService";
import { recordAuditLog } from "@/lib/auditLogger";
import { adjustMonthlyAttendanceForRange } from "@/lib/leaveServer";
import { computeCountsFromDaily } from "@/lib/attendanceCount";
import { requireAdmin, requireAuth } from "@/lib/authServer";
import {
  calculateEmployeeLeaveStats,
  getEmployeeLeaveLimit,
  normalizeName,
} from "@/lib/leaveCalculation";
import type { MonthlyAttendanceData } from "@/types/attendance";

/** Count calendar days between two YYYY-MM-DD strings, inclusive. */
function countDays(fromDate: string, toDate: string): number {
  const start = new Date(fromDate);
  const end = new Date(toDate);
  const diff = end.getTime() - start.getTime();
  return Math.max(1, Math.floor(diff / 86_400_000) + 1);
}

function countWorkingDays(
  fromDate: string,
  toDate: string,
  bankHolidays: string[],
  companyHolidays: string[]
): number {
  const [safeFrom, safeTo] = fromDate <= toDate ? [fromDate, toDate] : [toDate, fromDate];
  const end = new Date(safeTo + "T00:00:00");
  const current = new Date(safeFrom + "T00:00:00");
  let total = 0;
  while (current <= end) {
    const yyyy = current.getFullYear();
    const mm = String(current.getMonth() + 1).padStart(2, "0");
    const dd = String(current.getDate()).padStart(2, "0");
    const dateStr = `${yyyy}-${mm}-${dd}`;
    const isBank = bankHolidays.includes(dateStr) || isPredefinedBankHoliday(dateStr);
    const isCompany = companyHolidays.includes(dateStr);
    if (!isBank && !isCompany) total += 1;
    current.setDate(current.getDate() + 1);
  }
  return total;
}

/** Derive a month label like "Jan 2026" from a YYYY-MM-DD date string. */
function toMonthLabel(dateStr: string): string {
  const d = new Date(dateStr + "T00:00:00");
  return d.toLocaleString("en-US", { month: "short" }) + " " + d.getFullYear();
}

/** Convert month label like "Jan 2026" → "Jan-2026" (doc id format). */
function toDocId(label: string): string {
  return label.replace(/\s+/g, "-");
}

// normalizeName is imported from @/lib/leaveCalculation (includes typo corrections)

function overlapRange(aFrom: string, aTo: string, bFrom: string, bTo: string): [string, string] | null {
  const [safeAFrom, safeATo] = aFrom <= aTo ? [aFrom, aTo] : [aTo, aFrom];
  const [safeBFrom, safeBTo] = bFrom <= bTo ? [bFrom, bTo] : [bTo, bFrom];
  const start = safeAFrom > safeBFrom ? safeAFrom : safeBFrom;
  const end = safeATo < safeBTo ? safeATo : safeBTo;
  return start <= end ? [start, end] : null;
}

function formatOverlapRange(fromDate: string, toDate: string): string {
  return fromDate === toDate ? fromDate : `${fromDate} to ${toDate}`;
}

async function sumRejectedOverlapWorkingDays(
  userId: string,
  fromDate: string,
  toDate: string,
  bankHolidays: string[],
  companyHolidays: string[]
): Promise<number> {
  const all = await queryCollection<Omit<LeaveRequest, "id">>("leaveRequests", "userId", userId);
  let total = 0;
  for (const req of all) {
    if (req.status !== "rejected" || req.deletionRequested) continue;
    const overlap = overlapRange(fromDate, toDate, req.fromDate, req.toDate);
    if (!overlap) continue;
    total += countWorkingDays(overlap[0], overlap[1], bankHolidays, companyHolidays);
  }
  return total;
}

async function sumApprovedLeaveDays(
  userId: string,
  bankHolidays: string[],
  companyHolidays: string[]
): Promise<{ total: number; byType: Record<"SL" | "CL" | "PL", number> }> {
  const all = await queryCollection<Omit<LeaveRequest, "id">>("leaveRequests", "userId", userId);
  const byType: Record<"SL" | "CL" | "PL", number> = { SL: 0, CL: 0, PL: 0 };
  let total = 0;
  for (const req of all) {
    if (req.status !== "approved" || req.deletionRequested) continue;
    const days = countWorkingDays(req.fromDate, req.toDate, bankHolidays, companyHolidays);
    total += days;
    if (req.leaveType === "SL" || req.leaveType === "CL" || req.leaveType === "PL") {
      byType[req.leaveType] += days;
    }
  }
  return { total, byType };
}

type AttRecord = {
  employeeCode: string;
  employeeName: string;
  present: number;
  absent: number;
  leaves: number;
  balance: number;
  [key: string]: unknown;
};

/**
 * Adjust the monthly attendance record for a user in a specific month.
 * If the month doesn’t exist yet, it is created from the most-recent month’s
 * employee list with all numeric fields zeroed.
 */
async function adjustMonthlyAttendance(
  userName: string,
  monthLabel: string,
  deltaLeaves: number,
  deltaAbsent: number
): Promise<void> {
  const docId = toDocId(monthLabel);
  let monthDoc = await getDoc<{ monthLabel: string; rawRange: string; fileName: string; records: AttRecord[] }>("monthlyAttendance", docId);

  if (!monthDoc) {
    // Build a zero-filled roster from the most recent uploaded month
    const allMonths = await getCollection<{ monthLabel: string; rawRange: string; fileName: string; records: AttRecord[] }>("monthlyAttendance");
    const lastMonth = allMonths.length > 0 ? allMonths[allMonths.length - 1] : null;
    const templateRecords: AttRecord[] = (lastMonth?.records ?? []).map((r) => ({
      ...r,
      present: 0,
      absent: 0,
      leaves: 0,
      balance: 0,
    }));
    // Ensure the employee exists in the list
    const nameLower = userName.trim().toLowerCase();
    if (!templateRecords.some((r) => r.employeeName.trim().toLowerCase() === nameLower)) {
      templateRecords.push({ employeeCode: "—", employeeName: userName, present: 0, absent: 0, leaves: 0, balance: 0 });
    }
    await updateDoc("monthlyAttendance", docId, { monthLabel, rawRange: "", fileName: "leave-generated", records: templateRecords as unknown as Record<string, unknown>[] });
    monthDoc = await getDoc("monthlyAttendance", docId);
  }

  if (!monthDoc) return;

  const nameLower = userName.trim().toLowerCase();
  const records = Array.isArray(monthDoc.records) ? (monthDoc.records as AttRecord[]) : [];
  const updated = records.map((r) => {
    if (r.employeeName.trim().toLowerCase() !== nameLower) return r;
    return {
      ...r,
      leaves: Math.max(0, (r.leaves || 0) + deltaLeaves),
      absent: Math.max(0, (r.absent || 0) + deltaAbsent),
    };
  });
  await updateDoc("monthlyAttendance", docId, { records: updated as unknown as Record<string, unknown>[] });
}

async function adjustMonthlyPresence(
  userName: string,
  monthLabel: string,
  deltaPresent: number
): Promise<void> {
  const docId = toDocId(monthLabel);
  const monthDoc = await getDoc<{ records: AttRecord[] }>("monthlyAttendance", docId);
  if (!monthDoc || !Array.isArray(monthDoc.records)) return;

  const nameLower = userName.trim().toLowerCase();
  const updated = (monthDoc.records as AttRecord[]).map((r) => {
    if (r.employeeName.trim().toLowerCase() !== nameLower) return r;
    return {
      ...r,
      present: Math.max(0, (r.present || 0) + deltaPresent),
    };
  });
  await updateDoc("monthlyAttendance", docId, { records: updated as unknown as Record<string, unknown>[] });
}

function listDateRange(fromDate: string, toDate: string): string[] {
  const [safeFrom, safeTo] = fromDate <= toDate ? [fromDate, toDate] : [toDate, fromDate];
  const start = new Date(safeFrom + "T00:00:00");
  const end = new Date(safeTo + "T00:00:00");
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

function isHolidayDate(
  dateStr: string,
  bankHolidays: string[],
  companyHolidays: string[]
): boolean {
  return isPredefinedBankHoliday(dateStr) || bankHolidays.includes(dateStr) || companyHolidays.includes(dateStr);
}

async function updateMonthlyDailyStatus(
  userName: string,
  monthLabel: string,
  fromDate: string,
  toDate: string,
  status: "leave" | "wfh" | "absent",
  bankHolidays: string[],
  companyHolidays: string[],
  leaveType?: "SL" | "PL" | "CL"
): Promise<void> {
  const docId = toDocId(monthLabel);
  let monthDoc = await getDoc<{ monthLabel: string; rawRange: string; fileName: string; records: AttRecord[] }>(
    "monthlyAttendance",
    docId
  );

  if (!monthDoc) {
    await adjustMonthlyAttendance(userName, monthLabel, 0, 0);
    monthDoc = await getDoc("monthlyAttendance", docId);
  }

  if (!monthDoc || !Array.isArray(monthDoc.records)) return;

  const nameLower = normalizeName(userName);
  const dates = filterDatesForMonth(monthLabel, listDateRange(fromDate, toDate));
  const updated = (monthDoc.records as AttRecord[]).map((record) => {
    if (normalizeName(record.employeeName) !== nameLower) return record;
    const daily = Array.isArray(record.daily) ? [...record.daily] : [];
    const byDate = new Map(daily.map((entry) => [entry.date, entry]));
    for (const dateStr of dates) {
      if (isHolidayDate(dateStr, bankHolidays, companyHolidays)) continue;
      const existing = byDate.get(dateStr);
      if (existing) {
        byDate.set(dateStr, { ...existing, status, leaveType: leaveType ?? (existing as any).leaveType, time: "" });
      } else {
        byDate.set(dateStr, { date: dateStr, time: "", status, ...(leaveType ? { leaveType } : {}) });
      }
    }
    const mergedDaily = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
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
  });

  await updateDoc("monthlyAttendance", docId, { records: updated as unknown as Record<string, unknown>[] });
}

// GET /api/leaves — get all leave requests (admin) or by userId (employee)
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;

    const { searchParams } = new URL(req.url);
    const requestedUserId = searchParams.get("userId");
    const targetUserId = auth.user.role === "admin" ? requestedUserId : auth.user.id;

    const leaves = targetUserId
      ? await queryCollection<Omit<LeaveRequest, "id">>("leaveRequests", "userId", targetUserId, "-fromDate")
      : await getCollection<Omit<LeaveRequest, "id">>("leaveRequests", "-fromDate");

    return NextResponse.json({ leaves }, { status: 200 });
  } catch (error) {
    console.error("Get leaves error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

// POST /api/leaves — submit a leave request
export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;

    const { userId, fromDate, toDate, reason, leaveType, modificationOf } = await req.json();

    if (!userId || !fromDate || !toDate || !reason) {
      return NextResponse.json(
        { error: "userId, fromDate, toDate, and reason are required." },
        { status: 400 }
      );
    }

    if (auth.user.role !== "admin" && userId !== auth.user.id) {
      return NextResponse.json({ error: "Forbidden." }, { status: 403 });
    }

    if (toDate < fromDate) {
      return NextResponse.json(
        { error: "'To Date' cannot be before 'From Date'." },
        { status: 400 }
      );
    }

    const policiesDoc = await getDoc<{
      annualLeaves?: number;
      sickLeaves?: number;
      casualLeaves?: number;
      paidLeaves?: number;
      bankHolidays?: string[];
      companyHolidays?: string[];
    }>("policies", "default");
    const bankHolidays = policiesDoc?.bankHolidays ?? [];
    const companyHolidays = policiesDoc?.companyHolidays ?? [];
    const requestedDays = countWorkingDays(fromDate, toDate, bankHolidays, companyHolidays);

    if (requestedDays <= 0) {
      return NextResponse.json(
        { error: "Selected dates only include holidays." },
        { status: 400 }
      );
    }

    const userDocForBalance = await getDoc<User>("users", userId);
    const allMonthlyDocs = await getCollection<MonthlyAttendanceData>("monthlyAttendance");
    const allLeaveDocs = await getCollection<LeaveRequest>("leaveRequests");

    const leaveStats = calculateEmployeeLeaveStats({
      employeeName: userDocForBalance?.name || "",
      userId,
      userTotalLeaves: userDocForBalance?.totalLeaves,
      policies: policiesDoc,
      monthlyAttendance: allMonthlyDocs,
      leaveRequests: allLeaveDocs,
      targetYear: new Date().getFullYear(),
    });

    const exceededAnnualDays = Math.max(0, requestedDays - leaveStats.annualRemaining);

    const requestedLeaveType: "SL" | "CL" | "PL" | "UL" =
      leaveType === "SL" || leaveType === "CL" || leaveType === "PL" || leaveType === "UL"
        ? leaveType
        : "SL";
    const typeLabelMap = {
      PL: "Paid Leave (PL)",
      SL: "Sick Leave (SL)",
      CL: "Casual Leave (CL)",
    } as const;

    let effectiveLeaveType: "SL" | "CL" | "PL" | "UL" = requestedLeaveType;
    let unpaidDays = 0;
    let autoUnpaidWarning = "";

    if (requestedLeaveType === "PL" || requestedLeaveType === "UL") {
      const paidQuotaLeft = leaveStats.byType.PL.remaining;
      if (requestedLeaveType === "UL" || paidQuotaLeft <= 0) {
        effectiveLeaveType = "UL";
        unpaidDays = requestedDays;
        autoUnpaidWarning = `Paid Leave quota is exhausted (0 / ${leaveStats.plLimit} left). Submitted automatically as Unpaid Leave (${requestedDays} day(s) Loss of Pay).`;
      } else if (requestedDays > paidQuotaLeft) {
        effectiveLeaveType = "PL";
        unpaidDays = Math.round((requestedDays - paidQuotaLeft) * 10) / 10;
        autoUnpaidWarning = `Only ${paidQuotaLeft} Paid Leave day(s) left. The remaining ${unpaidDays} day(s) beyond quota will automatically count as Unpaid Leave (Loss of Pay).`;
      }
    } else {
      const typeInfo = leaveStats.byType[requestedLeaveType];
      if (typeInfo) {
        if (typeInfo.remaining <= 0) {
          return NextResponse.json(
            {
              error: `${typeLabelMap[requestedLeaveType]} quota is exhausted (0 days left). Select Paid Leave to apply as Unpaid Leave.`,
            },
            { status: 400 }
          );
        }
        if (requestedDays > typeInfo.remaining) {
          return NextResponse.json(
            {
              error: `${typeLabelMap[requestedLeaveType]} limit exceeded. You have ${typeInfo.remaining} day(s) remaining (${typeInfo.taken}/${typeInfo.limit} used). Select Paid Leave if you want beyond-quota days as Unpaid Leave.`,
            },
            { status: 400 }
          );
        }
      }
    }

    // Block if overlapping with pending WFH requests
    const wfh = await queryCollection<Record<string, unknown>>("wfhRequests", "userId", userId);
    const pendingOverlaps = wfh.filter((r: Record<string, unknown>) => {
      if (r.status !== "pending") return false;
      const deletionRequested = Boolean((r as Record<string, unknown>).deletionRequested);
      const deletionStatus = String((r as Record<string, unknown>).deletionStatus ?? "");
      if (deletionRequested && (deletionStatus === "approved" || deletionStatus.startsWith("overlap_"))) {
        return false;
      }
      const overlap = overlapRange(fromDate, toDate, String(r.fromDate), String(r.toDate));
      return !!overlap;
    });

    if (pendingOverlaps.length > 0) {
      const ranges = pendingOverlaps
        .map((r: Record<string, unknown>) => overlapRange(fromDate, toDate, String(r.fromDate), String(r.toDate)))
        .filter(Boolean)
        .map((o) => formatOverlapRange((o as [string, string])[0], (o as [string, string])[1]));
      return NextResponse.json(
        { error: `Overlaps with pending WFH request(s) on ${ranges.join(", ")}.` },
        { status: 409 }
      );
    }

    const postedOn = new Date().toISOString().split("T")[0];
    const year = new Date().getFullYear();
    const warning =
      autoUnpaidWarning ||
      (exceededAnnualDays > 0
        ? `Annual leave balance exceeded by ${exceededAnnualDays} day(s). Exceeded day(s) will be counted as absent days if this request is approved.`
        : undefined);

    let status: "pending" | "approved" = "pending";
    let appliedLeaves = 0;
    let appliedAbsent = 0;

    if (modificationOf) {
      const originalReq = await getDoc<LeaveRequest>("leaveRequests", modificationOf);
      if (originalReq && originalReq.status === "approved") {
        const originalWorkingDays = countWorkingDays(originalReq.fromDate, originalReq.toDate, bankHolidays, companyHolidays);
        if (requestedDays <= originalWorkingDays) {
          status = "approved";
          const userDoc = await getDoc<{ name: string; totalLeaves?: number; leavesTaken?: number }>("users", userId);
          const cap = typeof policiesDoc?.annualLeaves === "number" ? policiesDoc.annualLeaves : (userDoc?.totalLeaves ?? Number.MAX_SAFE_INTEGER);
          const usedAnnual = typeof userDoc?.leavesTaken === "number" ? userDoc.leavesTaken : 0;
          
          // Revert old request's impact first (temporarily to calculate new impact)
          const oldAppliedLeaves = originalReq.appliedLeaves ?? Math.min(originalWorkingDays, Math.max(0, cap - (usedAnnual - (originalReq.appliedLeaves ?? 0))));
          // Wait, actually it's easier to just calculate delta.
          // New impact:
          const remainingBeforeThisNewReq = Math.max(0, cap - (usedAnnual - (originalReq.appliedLeaves ?? 0)));
          appliedLeaves = Math.min(requestedDays, remainingBeforeThisNewReq);
          appliedAbsent = Math.max(0, requestedDays - appliedLeaves);

          const deltaLeaves = appliedLeaves - (originalReq.appliedLeaves ?? 0);
          const deltaAbsent = appliedAbsent - (originalReq.appliedAbsent ?? 0);

          if (deltaLeaves !== 0) await incrementField("users", userId, "leavesTaken", deltaLeaves);
          if (deltaAbsent !== 0) await incrementField("users", userId, "absentDays", deltaAbsent);

          if (userDoc?.name) {
            await adjustMonthlyAttendanceForRange({
              userName: userDoc.name,
              fromDate: originalReq.fromDate,
              toDate: originalReq.toDate,
              bankHolidays,
              companyHolidays,
              totalLeavesDelta: -(originalReq.appliedLeaves ?? 0),
              totalAbsentDelta: -(originalReq.appliedAbsent ?? 0),
            });
            const spannedMonths = await adjustMonthlyAttendanceForRange({
              userName: userDoc.name,
              fromDate,
              toDate,
              bankHolidays,
              companyHolidays,
              totalLeavesDelta: appliedLeaves,
              totalAbsentDelta: appliedAbsent,
            });
            for (const m of spannedMonths) {
              await updateMonthlyDailyStatus(userDoc.name, m, fromDate, toDate, "leave", bankHolidays, companyHolidays);
            }
          }

          // Hide original request from both admin and employee
          await updateDoc("leaveRequests", modificationOf, { 
            adminHidden: true, 
            employeeHidden: true,
            status: "rejected", 
            reason: originalReq.reason + " (Modified)" 
          });
        }
      }
    }

    const id = await addDoc("leaveRequests", {
      userId,
      fromDate,
      toDate,
      reason,
      status,
      appliedLeaves: status === "approved" ? appliedLeaves : 0,
      appliedAbsent: status === "approved" ? appliedAbsent : 0,
      postedOn,
      year,
      leaveType: effectiveLeaveType,
      unpaidDays,
    });

    // Send email notification to admin + record audit trail
    let emailSent = false;
    let emailError = "";
    try {
      const userDoc = await getDoc<User>("users", userId);
      if (userDoc) {
        await recordAuditLog({
          editorId: auth.user.id,
          editorName: auth.user.name || userDoc.name || "Employee",
          employeeCode: userDoc.employeeCode || userDoc.empCode || "—",
          employeeName: userDoc.name || "Employee",
          date: `${fromDate} to ${toDate}`,
          field: `Leave Request (${effectiveLeaveType})`,
          fromState: "submitted",
          toState: status,
          changeType: "summary",
        });
      }
      if (userDoc?.email && status === "pending") {
        const adminUsers = await queryCollection<User & { id: string }>("users", "role", "admin");
        const activeAdminEmails = adminUsers
          .filter((a) => !a.isExEmployee && a.email)
          .map((a) => String(a.email).trim())
          .filter(Boolean);
        const adminEmail = activeAdminEmails.join(", ");

        const baseUrl = process.env.NEXT_PUBLIC_BASE_URL
          ? process.env.NEXT_PUBLIC_BASE_URL
          : process.env.VERCEL_URL
            ? `https://${process.env.VERCEL_URL}`
            : req.nextUrl.origin;

        emailSent = await notifyAdminAboutLeaveRequest(
          { ...{ status: "pending", postedOn, year, leaveType: effectiveLeaveType, id }, fromDate, toDate, reason, userId } as LeaveRequest & { id: string },
          userDoc.name,
          userDoc.email,
          adminEmail,
          baseUrl
        );
      }
    } catch (error) {
      console.error("Error sending leave notification:", error);
      emailError = error instanceof Error ? error.message : "Unknown email error";
    }

    return NextResponse.json(
      { id, message: "Leave request submitted.", warning, effectiveLeaveType, unpaidDays, emailSent, emailError },
      { status: 201 }
    );
  } catch (error) {
    console.error("Submit leave error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

// PATCH /api/leaves — approve/reject a leave, or mark deletion requested
export async function PATCH(req: NextRequest) {
  try {
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;

    const body = await req.json();
    const isEmployeeAction = body.action === "employee_hide" || body.action === "request_deletion";
    if (!isEmployeeAction && auth.user.role !== "admin") {
      return NextResponse.json({ error: "Forbidden. Admin access required." }, { status: 403 });
    }

    // ── Admin-only hide (bulk or single) ────────────────────────────────
    if (body.action === "admin_hide") {
      const ids: string[] = body.leaveIds
        ? (body.leaveIds as string[])
        : body.leaveId
        ? [body.leaveId]
        : [];

      if (ids.length === 0) {
        return NextResponse.json({ error: "leaveId or leaveIds is required." }, { status: 400 });
      }

      for (const id of ids) {
        await updateDoc("leaveRequests", id, { adminHidden: true });
      }

      return NextResponse.json({ message: "Leave request(s) hidden in admin." }, { status: 200 });
    }

    // ── Employee-only hide (bulk or single) ─────────────────────────────
    if (body.action === "employee_hide") {
      const ids: string[] = body.leaveIds
        ? (body.leaveIds as string[])
        : body.leaveId
        ? [body.leaveId]
        : [];

      if (ids.length === 0) {
        return NextResponse.json({ error: "leaveId or leaveIds is required." }, { status: 400 });
      }

      for (const id of ids) {
        if (auth.user.role !== "admin") {
          const item = await getDoc<LeaveRequest>("leaveRequests", id);
          if (!item || item.userId !== auth.user.id) {
            return NextResponse.json({ error: "Forbidden." }, { status: 403 });
          }
        }
        await updateDoc("leaveRequests", id, { employeeHidden: true });
      }

      return NextResponse.json({ message: "Leave request(s) hidden in employee history." }, { status: 200 });
    }

    // ── Mark deletion requested (by employee) ──────────────────────────────
    if (body.action === "request_deletion") {
      const { leaveId, deleteReason } = body;
      if (!leaveId) {
        return NextResponse.json({ error: "leaveId is required." }, { status: 400 });
      }
      if (auth.user.role !== "admin") {
        const item = await getDoc<LeaveRequest>("leaveRequests", leaveId);
        if (!item || item.userId !== auth.user.id) {
          return NextResponse.json({ error: "Forbidden." }, { status: 403 });
        }
      }
      await updateDoc("leaveRequests", leaveId, { deletionRequested: true, deleteReason: deleteReason ?? "", deletionStatus: "pending" });
      return NextResponse.json({ message: "Deletion requested." }, { status: 200 });
    }

    // ── Confirm deletion request (admin tick) ─────────────────────────────
    if (body.action === "confirm_deletion") {
      const { leaveId } = body;
      if (!leaveId) {
        return NextResponse.json({ error: "leaveId is required." }, { status: 400 });
      }

      const leave = await getDoc<{ userId: string; fromDate: string; toDate: string; status: string; appliedLeaves?: number; appliedAbsent?: number }>("leaveRequests", leaveId);
      if (!leave) {
        return NextResponse.json({ error: "Leave request not found." }, { status: 404 });
      }

      // Revert counters based on status
      if (leave.status !== "pending") {
        const policiesDoc = await getDoc<{ annualLeaves?: number; bankHolidays?: string[]; companyHolidays?: string[] }>("policies", "default");
        const cap = typeof policiesDoc?.annualLeaves === "number" ? policiesDoc.annualLeaves : Number.MAX_SAFE_INTEGER;
        const bankHolidays = policiesDoc?.bankHolidays ?? [];
        const companyHolidays = policiesDoc?.companyHolidays ?? [];
        const workingDays = countWorkingDays(leave.fromDate, leave.toDate, bankHolidays, companyHolidays);

        const wasLeaves = leave.appliedLeaves ?? (leave.status === "approved" ? Math.min(workingDays, cap) : 0);
        const wasAbsent = leave.appliedAbsent ?? (leave.status === "approved" ? Math.max(0, workingDays - wasLeaves) : leave.status === "rejected" ? workingDays : 0);

        if (leave.status === "approved") {
          if (wasLeaves > 0) await incrementField("users", leave.userId, "leavesTaken", -wasLeaves);
          if (wasAbsent > 0) await incrementField("users", leave.userId, "absentDays", -wasAbsent);
        } else if (leave.status === "rejected") {
          if (wasAbsent > 0) await incrementField("users", leave.userId, "absentDays", -wasAbsent);
        }

        const userDoc = await getDoc<{ name: string }>("users", leave.userId);
        if (userDoc?.name) {
          await adjustMonthlyAttendanceForRange({
            userName: userDoc.name,
            fromDate: leave.fromDate,
            toDate: leave.toDate,
            bankHolidays,
            companyHolidays,
            totalLeavesDelta: leave.status === "approved" ? -wasLeaves : 0,
            totalAbsentDelta: -wasAbsent,
          });
        }
      }

      await updateDoc("leaveRequests", leaveId, { deletionStatus: "approved", deletionRequested: true });
      const deletedUser = await getDoc<User>("users", leave.userId);
      if (deletedUser) {
        await recordAuditLog({
          editorId: auth.user.id,
          editorName: auth.user.name || "Administrator",
          employeeCode: deletedUser.employeeCode || deletedUser.empCode || "—",
          employeeName: deletedUser.name || "Employee",
          date: `${leave.fromDate} to ${leave.toDate}`,
          field: "Leave Deletion Request",
          fromState: "pending",
          toState: "approved",
          changeType: "summary",
        });
      }
      return NextResponse.json({ message: "Deletion request approved." }, { status: 200 });
    }

    // ── Reject deletion request (admin cross) ────────────────────────────────
    if (body.action === "reject_deletion") {
      const { leaveId } = body;
      if (!leaveId) {
        return NextResponse.json({ error: "leaveId is required." }, { status: 400 });
      }
      const existingLeave = await getDoc<LeaveRequest>("leaveRequests", leaveId);
      await updateDoc("leaveRequests", leaveId, { deletionStatus: "rejected", deletionRequested: true });
      if (existingLeave) {
        const targetUser = await getDoc<User>("users", existingLeave.userId);
        if (targetUser) {
          await recordAuditLog({
            editorId: auth.user.id,
            editorName: auth.user.name || "Administrator",
            employeeCode: targetUser.employeeCode || targetUser.empCode || "—",
            employeeName: targetUser.name || "Employee",
            date: `${existingLeave.fromDate} to ${existingLeave.toDate}`,
            field: "Leave Deletion Request",
            fromState: "pending",
            toState: "rejected",
            changeType: "summary",
          });
        }
      }
      return NextResponse.json({ message: "Deletion request rejected." }, { status: 200 });
    }

    // ── Approve / reject (by admin) ────────────────────────────────────────
    const { leaveId, status, userId } = body;

    if (!leaveId || !status || !userId) {
      return NextResponse.json(
        { error: "leaveId, status, and userId are required." },
        { status: 400 }
      );
    }

    if (status !== "approved" && status !== "rejected") {
      return NextResponse.json(
        { error: "Status must be approved or rejected." },
        { status: 400 }
      );
    }

    const leaveRequest = await getDoc<{ fromDate: string; toDate: string; leaveType?: string; status?: string }>("leaveRequests", leaveId);
    const previousStatus = leaveRequest?.status || "pending";
    const days = leaveRequest ? countDays(leaveRequest.fromDate, leaveRequest.toDate) : 1;
    const reqLeaveType = (leaveRequest?.leaveType ?? "SL") as "SL" | "PL" | "CL" | "UL";

    const policiesDoc = await getDoc<{
      annualLeaves?: number;
      sickLeaves?: number;
      casualLeaves?: number;
      paidLeaves?: number;
      bankHolidays?: string[];
      companyHolidays?: string[];
    }>("policies", "default");
    const bankHolidays = policiesDoc?.bankHolidays ?? [];
    const companyHolidays = policiesDoc?.companyHolidays ?? [];
    const workingDays = leaveRequest
      ? countWorkingDays(leaveRequest.fromDate, leaveRequest.toDate, bankHolidays, companyHolidays)
      : days;

    let appliedLeaves = 0;
    let appliedAbsent = 0;

    let convertedFromRejected = 0;
    if (status === "approved") {
      const userDoc = await getDoc<User>("users", userId);
      const allMonthlyDocs = await getCollection<MonthlyAttendanceData>("monthlyAttendance");
      const allLeaveDocs = await getCollection<LeaveRequest>("leaveRequests");

      const leaveStats = calculateEmployeeLeaveStats({
        employeeName: userDoc?.name || "",
        userId,
        userTotalLeaves: userDoc?.totalLeaves,
        policies: policiesDoc,
        monthlyAttendance: allMonthlyDocs,
        leaveRequests: allLeaveDocs.filter((l) => l.id !== leaveId),
        targetYear: leaveRequest ? new Date(leaveRequest.fromDate + "T00:00:00").getFullYear() : new Date().getFullYear(),
      });

      const remaining = leaveStats.annualRemaining;

      if (reqLeaveType === "UL") {
        convertedFromRejected = 0;
        appliedLeaves = 0;
        appliedAbsent = workingDays;
      } else {
        const allowedCap =
          reqLeaveType === "PL"
            ? Math.min(remaining, leaveStats.byType.PL.remaining)
            : reqLeaveType === "SL"
            ? Math.min(remaining, leaveStats.byType.SL.remaining)
            : Math.min(remaining, leaveStats.byType.CL.remaining);

        const rejectedOverlapDays = leaveRequest
          ? await sumRejectedOverlapWorkingDays(userId, leaveRequest.fromDate, leaveRequest.toDate, bankHolidays, companyHolidays)
          : 0;
        convertedFromRejected = Math.min(rejectedOverlapDays, allowedCap, workingDays);

        appliedLeaves = Math.min(workingDays, allowedCap);
        appliedAbsent = Math.max(0, workingDays - appliedLeaves);
      }
    } else {
      appliedLeaves = 0;
      appliedAbsent = workingDays;
    }

    // Handle overlap with WFH requests when leave is approved
    if (status === "approved" && leaveRequest) {
      const wfhRequests = await queryCollection<Record<string, unknown>>("wfhRequests", "userId", userId);
      for (const wfh of wfhRequests) {
        if (wfh.status !== "approved" && wfh.status !== "rejected") continue;
        if (wfh.deletionRequested) continue;
        const overlap = overlapRange(leaveRequest.fromDate, leaveRequest.toDate, String(wfh.fromDate), String(wfh.toDate));
        if (!overlap) continue;

        const overlapWorking = countWorkingDays(overlap[0], overlap[1], bankHolidays, companyHolidays);
        if (wfh.status === "approved" && overlapWorking > 0) {
          const userDoc = await getDoc<{ name: string }>("users", userId);
          if (userDoc?.name) {
            const targetMonth = toMonthLabel(overlap[0]);
            await adjustMonthlyPresence(userDoc.name, targetMonth, -overlapWorking);
          }
        }

        if (wfh.id) {
          await updateDoc("wfhRequests", String(wfh.id), { deletionRequested: true, deletionStatus: "overlap_leave" });
        }
      }
    }

    await updateDoc("leaveRequests", leaveId, {
      status,
      appliedLeaves,
      appliedAbsent,
      reviewedBy: auth.user.name || "Administrator",
      reviewedAt: new Date().toISOString(),
    });

    if (status === "approved") {
      await incrementField("users", userId, "leavesTaken", appliedLeaves);
      if (appliedAbsent > 0) await incrementField("users", userId, "absentDays", appliedAbsent);
      if (convertedFromRejected > 0) {
        await incrementField("users", userId, "absentDays", -convertedFromRejected);
      }
    } else {
      await incrementField("users", userId, "absentDays", appliedAbsent);
    }

    // Update monthly attendance record across all spanned months
    const userDoc = await getDoc<User>("users", userId);
    if (userDoc?.name && leaveRequest) {
      const spannedMonths = await adjustMonthlyAttendanceForRange({
        userName: userDoc.name,
        fromDate: leaveRequest.fromDate,
        toDate: leaveRequest.toDate,
        bankHolidays,
        companyHolidays,
        totalLeavesDelta: appliedLeaves + (status === "approved" ? convertedFromRejected : 0),
        totalAbsentDelta: appliedAbsent - (status === "approved" ? convertedFromRejected : 0),
      });
      const dailyStatus: "leave" | "absent" =
        status === "rejected" || (appliedLeaves === 0 && appliedAbsent > 0) ? "absent" : "leave";
      for (const m of spannedMonths) {
        await updateMonthlyDailyStatus(
          userDoc.name,
          m,
          leaveRequest.fromDate,
          leaveRequest.toDate,
          dailyStatus,
          bankHolidays,
          companyHolidays,
          dailyStatus === "leave" && reqLeaveType !== "UL" ? reqLeaveType : undefined
        );
      }
    }

    let emailSent = false;
    let emailError = "";
    if (userDoc?.email && leaveRequest) {
      emailSent = await sendLeaveStatusEmail(
        userDoc.name || "Employee",
        userDoc.email,
        leaveRequest.fromDate,
        leaveRequest.toDate,
        status,
        auth.user.name || "Administrator"
      );
      if (!emailSent) {
        emailError = `SMTP failed to send notification email to ${userDoc.email}.`;
      }
    } else if (!userDoc?.email) {
      emailError = "Employee has no registered email address.";
    }

    if (userDoc && leaveRequest) {
      await recordAuditLog({
        editorId: auth.user.id,
        editorName: auth.user.name || "Administrator",
        employeeCode: userDoc.employeeCode || userDoc.empCode || "—",
        employeeName: userDoc.name || "Employee",
        date: `${leaveRequest.fromDate} to ${leaveRequest.toDate}`,
        field: `Leave Request (${reqLeaveType})`,
        fromState: previousStatus,
        toState: status,
        changeType: "summary",
      });
    }

    return NextResponse.json(
      { message: `Leave request ${status}.`, emailSent, ...(emailError ? { emailError } : {}) },
      { status: 200 }
    );
  } catch (error) {
    console.error("Update leave error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

// DELETE /api/leaves — admin confirms deletion; reverts counts then removes record
// Supports single `leaveId` or bulk `leaveIds` array
export async function DELETE(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;

    const body = await req.json();

    const ids: string[] = body.leaveIds
      ? (body.leaveIds as string[])
      : body.leaveId
      ? [body.leaveId]
      : [];

    if (ids.length === 0) {
      return NextResponse.json({ error: "leaveId or leaveIds is required." }, { status: 400 });
    }

    const skipRevert = !!body.skipRevert;

    for (const id of ids) {
      const leave = await getDoc<{ userId: string; fromDate: string; toDate: string; status: string; appliedLeaves?: number; appliedAbsent?: number }>("leaveRequests", id);

      if (!leave) continue;

      if (!skipRevert) {
        if (leave.status === "pending") {
          // No counters were applied yet
        } else {
          const days = countDays(leave.fromDate, leave.toDate);
          const policiesDoc = await getDoc<{ annualLeaves?: number; bankHolidays?: string[]; companyHolidays?: string[] }>("policies", "default");
          const cap = typeof policiesDoc?.annualLeaves === "number" ? policiesDoc.annualLeaves : Number.MAX_SAFE_INTEGER;
          const bankHolidays = policiesDoc?.bankHolidays ?? [];
          const companyHolidays = policiesDoc?.companyHolidays ?? [];
          const workingDays = countWorkingDays(leave.fromDate, leave.toDate, bankHolidays, companyHolidays);

          const wasLeaves = leave.appliedLeaves ?? (leave.status === "approved" ? Math.min(workingDays, cap) : 0);
          const wasAbsent = leave.appliedAbsent ?? (leave.status === "approved" ? Math.max(0, workingDays - wasLeaves) : leave.status === "rejected" ? workingDays : 0);

          if (leave.status === "approved") {
            if (wasLeaves > 0) await incrementField("users", leave.userId, "leavesTaken", -wasLeaves);
            if (wasAbsent > 0) await incrementField("users", leave.userId, "absentDays", -wasAbsent);
          } else if (leave.status === "rejected") {
            if (wasAbsent > 0) await incrementField("users", leave.userId, "absentDays", -wasAbsent);
          }

          const userDoc = await getDoc<{ name: string }>("users", leave.userId);
          if (userDoc?.name) {
            await adjustMonthlyAttendanceForRange({
              userName: userDoc.name,
              fromDate: leave.fromDate,
              toDate: leave.toDate,
              bankHolidays,
              companyHolidays,
              totalLeavesDelta: leave.status === "approved" ? -wasLeaves : 0,
              totalAbsentDelta: -wasAbsent,
            });
          }
        }
      }

      await deleteDoc("leaveRequests", id);
    }

    return NextResponse.json({ message: `${ids.length} leave request(s) deleted.` }, { status: 200 });
  } catch (error) {
    console.error("Delete leave error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

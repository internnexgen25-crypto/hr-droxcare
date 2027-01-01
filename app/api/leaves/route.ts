import { NextRequest, NextResponse } from "next/server";
import { queryCollection, getCollection, addDoc, getDoc, updateDoc, incrementField, deleteDoc } from "@/lib/localdb";
import { LeaveRequest, Policies, User } from "@/lib/types";
import { isPredefinedBankHoliday } from "@/lib/bankHolidays";
import { notifyAdminAboutLeaveRequest } from "@/lib/leaveService";
import { sendLeaveStatusEmail } from "@/lib/emailService";
import { recordAuditLog } from "@/lib/auditLogger";
import { adjustMonthlyAttendanceForRange, applyLeaveDailyStatusAcrossMonths } from "@/lib/leaveServer";
import { requireAdmin, requireAuth } from "@/lib/authServer";
import {
  calculateEmployeeLeaveStats,
  computeYearAwareLeaveAllocation,
  getDateYear,
  getEmployeeLeaveLimit,
  getLeaveYearImpact,
  normalizeName,
} from "@/lib/leaveCalculation";
import type { MonthlyAttendanceData } from "@/types/attendance";

export const dynamic = "force-dynamic";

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

type AttRecord = {
  employeeCode: string;
  employeeName: string;
  present: number;
  absent: number;
  leaves: number;
  balance: number;
  [key: string]: unknown;
};

async function adjustMonthlyPresence(
  userName: string,
  monthLabel: string,
  deltaPresent: number
): Promise<void> {
  const docId = toDocId(monthLabel);
  const monthDoc = await getDoc<{ records: AttRecord[] }>("monthlyAttendance", docId, true);
  if (!monthDoc || !Array.isArray(monthDoc.records)) return;

  const nameLower = normalizeName(userName);
  const updated = (monthDoc.records as AttRecord[]).map((r) => {
    if (normalizeName(r.employeeName) !== nameLower) return r;
    return {
      ...r,
      present: Math.max(0, (r.present || 0) + deltaPresent),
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

    // Force refresh so status updates made from another instance or email link appear immediately
    const allLeaves = await getCollection<Omit<LeaveRequest, "id">>("leaveRequests", "-fromDate", true);
    const leaves = targetUserId
      ? allLeaves.filter((l) => l.userId === targetUserId)
      : allLeaves;

    return NextResponse.json(
      { leaves },
      { status: 200, headers: { "Cache-Control": "no-store, max-age=0" } }
    );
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

    const requestedLeaveType: "SL" | "CL" | "PL" | "UL" =
      leaveType === "SL" || leaveType === "CL" || leaveType === "PL" || leaveType === "UL"
        ? leaveType
        : "SL";

    const allocation = computeYearAwareLeaveAllocation({
      employeeName: userDocForBalance?.name || "",
      employeeCode: userDocForBalance?.employeeCode || userDocForBalance?.empCode,
      userId,
      userTotalLeaves: userDocForBalance?.totalLeaves,
      policies: policiesDoc,
      monthlyAttendance: allMonthlyDocs,
      leaveRequests: allLeaveDocs,
      fromDate,
      toDate,
      leaveType: requestedLeaveType,
      excludeLeaveId: typeof modificationOf === "string" && modificationOf ? modificationOf : undefined,
    });

    if (allocation.errorMessage) {
      return NextResponse.json({ error: allocation.errorMessage }, { status: 400 });
    }

    const primaryPerYear = allocation.perYear[0];
    let effectiveLeaveType: "SL" | "CL" | "PL" | "UL" = requestedLeaveType;
    if (
      (requestedLeaveType === "PL" || requestedLeaveType === "UL") &&
      allocation.appliedLeaves === 0 &&
      allocation.appliedAbsent > 0
    ) {
      effectiveLeaveType = "UL";
    }
    const unpaidDays = effectiveLeaveType === "PL" || effectiveLeaveType === "UL" ? allocation.appliedAbsent : 0;
    const exceededAnnualDays = allocation.appliedAbsent;
    const autoUnpaidWarning = allocation.warningMessage || "";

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
    const currentCalendarYear = new Date().getFullYear();
    const year = primaryPerYear ? primaryPerYear.year : getDateYear(fromDate);
    const warning =
      autoUnpaidWarning ||
      (exceededAnnualDays > 0
        ? `Annual leave balance exceeded by ${exceededAnnualDays} day(s). Exceeded day(s) will be counted as absent days if this request is approved.`
        : undefined);

    let status: "pending" | "approved" = "pending";
    let appliedLeaves = 0;
    let appliedAbsent = 0;
    let quotaByYear: Record<string, { workingDays: number; appliedLeaves: number; appliedAbsent: number }> =
      allocation.quotaByYear;

    if (modificationOf) {
      const originalReq = await getDoc<LeaveRequest>("leaveRequests", modificationOf);
      if (originalReq && originalReq.status === "approved") {
        const originalWorkingDays = countWorkingDays(originalReq.fromDate, originalReq.toDate, bankHolidays, companyHolidays);
        if (requestedDays <= originalWorkingDays) {
          status = "approved";
          const userDoc = await getDoc<User>("users", userId);
          const cap = typeof policiesDoc?.annualLeaves === "number" ? policiesDoc.annualLeaves : (userDoc?.totalLeaves ?? Number.MAX_SAFE_INTEGER);
          appliedLeaves = allocation.appliedLeaves;
          appliedAbsent = allocation.appliedAbsent;
          quotaByYear = allocation.quotaByYear;

          const oldCurrentImpact = getLeaveYearImpact({
            leave: originalReq,
            targetYear: currentCalendarYear,
            bankHolidays,
            companyHolidays,
            annualCap: cap,
          });
          const newCurrentImpact = quotaByYear[String(currentCalendarYear)];
          const exactDeltaL = (newCurrentImpact?.appliedLeaves ?? 0) - oldCurrentImpact.leaves;
          const exactDeltaA = (newCurrentImpact?.appliedAbsent ?? 0) - oldCurrentImpact.absent;

          if (exactDeltaL !== 0) await incrementField("users", userId, "leavesTaken", exactDeltaL);
          if (exactDeltaA !== 0) await incrementField("users", userId, "absentDays", exactDeltaA);

          const empCode = userDoc?.employeeCode || userDoc?.empCode;
          if (userDoc?.name) {
            await adjustMonthlyAttendanceForRange({
              userName: userDoc.name,
              employeeCode: empCode,
              fromDate: originalReq.fromDate,
              toDate: originalReq.toDate,
              bankHolidays,
              companyHolidays,
              totalLeavesDelta: -(originalReq.appliedLeaves ?? 0),
              totalAbsentDelta: -(originalReq.appliedAbsent ?? 0),
              quotaByYear: originalReq.quotaByYear,
              quotaSign: -1,
            });
            await adjustMonthlyAttendanceForRange({
              userName: userDoc.name,
              employeeCode: empCode,
              fromDate,
              toDate,
              bankHolidays,
              companyHolidays,
              totalLeavesDelta: appliedLeaves,
              totalAbsentDelta: appliedAbsent,
              quotaByYear,
              quotaSign: 1,
            });
            await applyLeaveDailyStatusAcrossMonths({
              userName: userDoc.name,
              employeeCode: empCode,
              fromDate,
              toDate,
              status: "approved",
              appliedLeaves,
              bankHolidays,
              companyHolidays,
              leaveType: effectiveLeaveType,
              quotaByYear,
            });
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
      ...(status === "approved" ? { quotaByYear } : {}),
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

        const baseUrl = "https://hrdroxcare.vercel.app";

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

      const leave = await getDoc<LeaveRequest>("leaveRequests", leaveId, true);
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
        const currentImpact = getLeaveYearImpact({
          leave,
          targetYear: new Date().getFullYear(),
          bankHolidays,
          companyHolidays,
          annualCap: cap,
        });

        if (leave.status === "approved") {
          if (currentImpact.leaves > 0) await incrementField("users", leave.userId, "leavesTaken", -currentImpact.leaves);
          if (currentImpact.absent > 0) await incrementField("users", leave.userId, "absentDays", -currentImpact.absent);
        } else if (leave.status === "rejected") {
          if (currentImpact.absent > 0) await incrementField("users", leave.userId, "absentDays", -currentImpact.absent);
        }

        const userDoc = await getDoc<{ name: string; employeeCode?: string; empCode?: string }>("users", leave.userId);
        if (userDoc?.name) {
          await adjustMonthlyAttendanceForRange({
            userName: userDoc.name,
            employeeCode: userDoc.employeeCode || userDoc.empCode,
            fromDate: leave.fromDate,
            toDate: leave.toDate,
            bankHolidays,
            companyHolidays,
            totalLeavesDelta: leave.status === "approved" ? -wasLeaves : 0,
            totalAbsentDelta: -wasAbsent,
            quotaByYear: leave.quotaByYear,
            quotaSign: -1,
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

    const leaveRequest = await getDoc<LeaveRequest>("leaveRequests", leaveId, true);

    if (!leaveRequest) {
      return NextResponse.json({ error: "Leave request not found." }, { status: 404 });
    }

    const previousStatus = leaveRequest.status || "pending";
    if (previousStatus === status) {
      return NextResponse.json(
        {
          message: `Leave request is already ${status}.`,
          alreadyProcessed: true,
          emailSent: false,
          updatedLeave: {
            id: leaveId,
            status,
            appliedLeaves: leaveRequest.appliedLeaves ?? 0,
            appliedAbsent: leaveRequest.appliedAbsent ?? 0,
          },
        },
        { status: 200 }
      );
    }

    const effectiveUserId = leaveRequest.userId || userId;
    const reqLeaveType = (leaveRequest.leaveType ?? "SL") as "SL" | "PL" | "CL" | "UL";

    const [policiesDoc, userDoc] = await Promise.all([
      getDoc<{
        annualLeaves?: number;
        sickLeaves?: number;
        casualLeaves?: number;
        paidLeaves?: number;
        bankHolidays?: string[];
        companyHolidays?: string[];
      }>("policies", "default", true),
      getDoc<User>("users", effectiveUserId, true),
    ]);

    const bankHolidays = policiesDoc?.bankHolidays ?? [];
    const companyHolidays = policiesDoc?.companyHolidays ?? [];
    const workingDays = countWorkingDays(
      leaveRequest.fromDate,
      leaveRequest.toDate,
      bankHolidays,
      companyHolidays
    );
    const employeeCode = userDoc?.employeeCode || userDoc?.empCode;

    const currentCalendarYear = new Date().getFullYear();

    // If switching from an already-decided state (e.g. rejected -> approved or approved -> rejected),
    // revert that request's previous counters first so nothing double-counts.
    if (previousStatus === "approved" || previousStatus === "rejected") {
      const cap = typeof policiesDoc?.annualLeaves === "number" ? policiesDoc.annualLeaves : Number.MAX_SAFE_INTEGER;
      const prevLeaves =
        leaveRequest.appliedLeaves ?? (previousStatus === "approved" ? Math.min(workingDays, cap) : 0);
      const prevAbsent =
        leaveRequest.appliedAbsent ??
        (previousStatus === "approved" ? Math.max(0, workingDays - prevLeaves) : workingDays);
      const prevCurrentImpact = getLeaveYearImpact({
        leave: leaveRequest,
        targetYear: currentCalendarYear,
        bankHolidays,
        companyHolidays,
        annualCap: cap,
      });

      if (prevCurrentImpact.leaves > 0) await incrementField("users", effectiveUserId, "leavesTaken", -prevCurrentImpact.leaves);
      if (prevCurrentImpact.absent > 0) await incrementField("users", effectiveUserId, "absentDays", -prevCurrentImpact.absent);

      if (userDoc?.name) {
        await adjustMonthlyAttendanceForRange({
          userName: userDoc.name,
          employeeCode,
          fromDate: leaveRequest.fromDate,
          toDate: leaveRequest.toDate,
          bankHolidays,
          companyHolidays,
          totalLeavesDelta: -prevLeaves,
          totalAbsentDelta: -prevAbsent,
          quotaByYear: leaveRequest.quotaByYear,
          quotaSign: -1,
        });
      }
    }

    let appliedLeaves = 0;
    let appliedAbsent = 0;
    let quotaByYear: Record<string, { workingDays: number; appliedLeaves: number; appliedAbsent: number }> = {};

    if (status === "approved") {
      const [allMonthlyDocs, allLeaveDocs] = await Promise.all([
        getCollection<MonthlyAttendanceData>("monthlyAttendance", undefined, true),
        getCollection<LeaveRequest>("leaveRequests", undefined, true),
      ]);

      const allocation = computeYearAwareLeaveAllocation({
        employeeName: userDoc?.name || "",
        employeeCode,
        userId: effectiveUserId,
        userTotalLeaves: userDoc?.totalLeaves,
        policies: policiesDoc,
        monthlyAttendance: allMonthlyDocs,
        leaveRequests: allLeaveDocs,
        fromDate: leaveRequest.fromDate,
        toDate: leaveRequest.toDate,
        leaveType: reqLeaveType,
        excludeLeaveId: leaveId,
      });

      appliedLeaves = allocation.appliedLeaves;
      appliedAbsent = allocation.appliedAbsent;
      quotaByYear = allocation.quotaByYear;
    } else {
      const allMonthlyDocs = await getCollection<MonthlyAttendanceData>("monthlyAttendance", undefined, true);
      const allocation = computeYearAwareLeaveAllocation({
        employeeName: userDoc?.name || "",
        employeeCode,
        userId: effectiveUserId,
        userTotalLeaves: userDoc?.totalLeaves,
        policies: policiesDoc,
        monthlyAttendance: allMonthlyDocs,
        leaveRequests: [],
        fromDate: leaveRequest.fromDate,
        toDate: leaveRequest.toDate,
        leaveType: "UL",
      });
      appliedLeaves = 0;
      appliedAbsent = workingDays;
      quotaByYear = allocation.quotaByYear;
    }

    // Handle overlap with WFH requests when leave is approved
    if (status === "approved") {
      const allWfh = await getCollection<Record<string, unknown>>("wfhRequests", undefined, true);
      const wfhRequests = allWfh.filter((w) => w.userId === effectiveUserId);
      for (const wfh of wfhRequests) {
        if (wfh.status !== "approved" && wfh.status !== "rejected") continue;
        if (wfh.deletionRequested) continue;
        const overlap = overlapRange(leaveRequest.fromDate, leaveRequest.toDate, String(wfh.fromDate), String(wfh.toDate));
        if (!overlap) continue;

        const overlapWorking = countWorkingDays(overlap[0], overlap[1], bankHolidays, companyHolidays);
        if (wfh.status === "approved" && overlapWorking > 0 && userDoc?.name) {
          const targetMonth = toMonthLabel(overlap[0]);
          await adjustMonthlyPresence(userDoc.name, targetMonth, -overlapWorking);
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
      quotaByYear,
      year: getDateYear(leaveRequest.fromDate),
      reviewedBy: auth.user.name || "Administrator",
      reviewedAt: new Date().toISOString(),
    });

    const currentYearImpact = quotaByYear[String(currentCalendarYear)];
    const currentYearLeavesDelta = currentYearImpact ? currentYearImpact.appliedLeaves : 0;
    const currentYearAbsentDelta = currentYearImpact ? currentYearImpact.appliedAbsent : 0;

    if (status === "approved") {
      if (currentYearLeavesDelta > 0) await incrementField("users", effectiveUserId, "leavesTaken", currentYearLeavesDelta);
      if (currentYearAbsentDelta > 0) await incrementField("users", effectiveUserId, "absentDays", currentYearAbsentDelta);
    } else if (currentYearAbsentDelta > 0) {
      await incrementField("users", effectiveUserId, "absentDays", currentYearAbsentDelta);
    }

    // Update monthly attendance summary & daily status across all spanned months
    if (userDoc?.name) {
      await adjustMonthlyAttendanceForRange({
        userName: userDoc.name,
        employeeCode,
        fromDate: leaveRequest.fromDate,
        toDate: leaveRequest.toDate,
        bankHolidays,
        companyHolidays,
        totalLeavesDelta: appliedLeaves,
        totalAbsentDelta: appliedAbsent,
        quotaByYear,
        quotaSign: 1,
      });
      await applyLeaveDailyStatusAcrossMonths({
        userName: userDoc.name,
        employeeCode,
        fromDate: leaveRequest.fromDate,
        toDate: leaveRequest.toDate,
        status,
        appliedLeaves,
        bankHolidays,
        companyHolidays,
        leaveType: reqLeaveType,
        quotaByYear,
      });
    }

    let emailSent = false;
    let emailError = "";
    if (userDoc?.email) {
      try {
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
      } catch (mailErr) {
        emailSent = false;
        emailError = mailErr instanceof Error ? mailErr.message : "Email dispatch failed.";
      }
    } else {
      emailError = "Employee has no registered email address.";
    }

    if (userDoc) {
      await recordAuditLog({
        editorId: auth.user.id,
        editorName: auth.user.name || "Administrator",
        employeeCode: employeeCode || "—",
        employeeName: userDoc.name || "Employee",
        date: `${leaveRequest.fromDate} to ${leaveRequest.toDate}`,
        field: `Leave Request (${reqLeaveType})`,
        fromState: previousStatus,
        toState: status,
        changeType: "summary",
      });
    }

    return NextResponse.json(
      {
        message: `Leave request ${status}.`,
        emailSent,
        ...(emailError ? { emailError } : {}),
        updatedLeave: {
          id: leaveId,
          status,
          appliedLeaves,
          appliedAbsent,
        },
      },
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
      const leave = await getDoc<LeaveRequest>("leaveRequests", id, true);

      if (!leave) continue;

      if (!skipRevert) {
        if (leave.status === "pending") {
          // No counters were applied yet
        } else {
          const days = countDays(leave.fromDate, leave.toDate);
          void days;
          const policiesDoc = await getDoc<{ annualLeaves?: number; bankHolidays?: string[]; companyHolidays?: string[] }>("policies", "default");
          const cap = typeof policiesDoc?.annualLeaves === "number" ? policiesDoc.annualLeaves : Number.MAX_SAFE_INTEGER;
          const bankHolidays = policiesDoc?.bankHolidays ?? [];
          const companyHolidays = policiesDoc?.companyHolidays ?? [];
          const workingDays = countWorkingDays(leave.fromDate, leave.toDate, bankHolidays, companyHolidays);

          const wasLeaves = leave.appliedLeaves ?? (leave.status === "approved" ? Math.min(workingDays, cap) : 0);
          const wasAbsent = leave.appliedAbsent ?? (leave.status === "approved" ? Math.max(0, workingDays - wasLeaves) : leave.status === "rejected" ? workingDays : 0);
          const currentImpact = getLeaveYearImpact({
            leave,
            targetYear: new Date().getFullYear(),
            bankHolidays,
            companyHolidays,
            annualCap: cap,
          });

          if (leave.status === "approved") {
            if (currentImpact.leaves > 0) await incrementField("users", leave.userId, "leavesTaken", -currentImpact.leaves);
            if (currentImpact.absent > 0) await incrementField("users", leave.userId, "absentDays", -currentImpact.absent);
          } else if (leave.status === "rejected") {
            if (currentImpact.absent > 0) await incrementField("users", leave.userId, "absentDays", -currentImpact.absent);
          }

          const userDoc = await getDoc<{ name: string; employeeCode?: string; empCode?: string }>("users", leave.userId);
          if (userDoc?.name) {
            await adjustMonthlyAttendanceForRange({
              userName: userDoc.name,
              employeeCode: userDoc.employeeCode || userDoc.empCode,
              fromDate: leave.fromDate,
              toDate: leave.toDate,
              bankHolidays,
              companyHolidays,
              totalLeavesDelta: leave.status === "approved" ? -wasLeaves : 0,
              totalAbsentDelta: -wasAbsent,
              quotaByYear: leave.quotaByYear,
              quotaSign: -1,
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

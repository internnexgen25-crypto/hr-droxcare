import { NextRequest, NextResponse } from "next/server";
import { queryCollection, getCollection, addDoc, getDoc, updateDoc, deleteDoc, incrementField } from "@/lib/localdb";
import { WfhRequest, User } from "@/lib/types";
import { isPredefinedBankHoliday } from "@/lib/bankHolidays";
import { notifyAdminAboutWfhRequest } from "@/lib/leaveService";
import { sendWfhStatusEmail } from "@/lib/emailService";
import { recordAuditLog } from "@/lib/auditLogger";
import { adjustMonthlyAttendanceForRange, applyWfhDailyStatusAcrossMonths } from "@/lib/leaveServer";
import { requireAdmin, requireAuth } from "@/lib/authServer";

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

function normalizeName(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Adjust the monthly attendance record for a user in a specific month.
 * If the month doesn’t exist yet, it is created from the most-recent month’s
 * employee list with all numeric fields zeroed.
 */
async function adjustMonthlyAttendance(
  userName: string,
  monthLabel: string,
  deltaPresent: number,
  deltaLeaves = 0,
  deltaAbsent = 0,
  employeeCode?: string
): Promise<void> {
  const docId = toDocId(monthLabel);
  let monthDoc = await getDoc<{ monthLabel: string; rawRange: string; fileName: string; records: AttRecord[] }>("monthlyAttendance", docId, true);

  const codeNorm = String(employeeCode ?? "").trim().toLowerCase();
  const hasCode = Boolean(codeNorm) && codeNorm !== "—" && codeNorm !== "-" && codeNorm !== "n/a";
  const matchesRec = (r: Pick<AttRecord, "employeeCode" | "employeeName">) => {
    const rc = String(r.employeeCode ?? "").trim().toLowerCase();
    if (hasCode && rc && rc === codeNorm) return true;
    return normalizeName(r.employeeName) === normalizeName(userName);
  };

  if (!monthDoc) {
    // Build a zero-filled roster from the chronologically latest uploaded month
    const allMonths = await getCollection<{ monthLabel: string; rawRange: string; fileName: string; records: AttRecord[] }>("monthlyAttendance", undefined, true);
    allMonths.sort(
      (a, b) => new Date("01 " + a.monthLabel).getTime() - new Date("01 " + b.monthLabel).getTime()
    );
    const lastMonth = allMonths.length > 0 ? allMonths[allMonths.length - 1] : null;
    const templateRecords: AttRecord[] = (lastMonth?.records ?? []).map((r) => ({
      ...r,
      present: 0,
      absent: 0,
      leaves: 0,
      balance: 0,
    }));
    // Ensure the employee exists in the list
    if (!templateRecords.some(matchesRec)) {
      templateRecords.push({ employeeCode: employeeCode || "—", employeeName: userName, present: 0, absent: 0, leaves: 0, balance: 0 });
    }
    await updateDoc("monthlyAttendance", docId, { monthLabel, rawRange: "", fileName: "wfh-generated", records: templateRecords as unknown as Record<string, unknown>[] });
    monthDoc = await getDoc("monthlyAttendance", docId, true);
  }

  if (!monthDoc) return;

  const records = Array.isArray(monthDoc.records) ? (monthDoc.records as AttRecord[]) : [];
  const matching = records.filter(matchesRec);
  const nonMatching = records.filter((r) => !matchesRec(r));

  if (matching.length === 0) {
    nonMatching.push({
      employeeCode: employeeCode || "—",
      employeeName: userName,
      present: Math.max(0, deltaPresent),
      absent: Math.max(0, deltaAbsent),
      leaves: Math.max(0, deltaLeaves),
      balance: 0,
    });
  } else {
    const base = { ...matching[0] };
    base.present = Math.max(0, (base.present || 0) + deltaPresent);
    base.leaves = Math.max(0, (base.leaves || 0) + deltaLeaves);
    base.absent = Math.max(0, (base.absent || 0) + deltaAbsent);
    for (let i = 1; i < matching.length; i += 1) {
      const r = matching[i];
      base.present += r.present || 0;
      base.absent += r.absent || 0;
      base.leaves += r.leaves || 0;
      if (base.employeeCode === "—" && r.employeeCode && r.employeeCode !== "—") {
        base.employeeCode = r.employeeCode;
      }
    }
    nonMatching.push(base);
  }

  const updated = nonMatching;

  await updateDoc("monthlyAttendance", docId, { records: updated as unknown as Record<string, unknown>[] });
}

// GET /api/work-from-home — get all WFH requests (admin) or by userId (employee)
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;

    const { searchParams } = new URL(req.url);
    const requestedUserId = searchParams.get("userId");
    const targetUserId = auth.user.role === "admin" ? requestedUserId : auth.user.id;

    // Force refresh so status updates made from email links or another instance show immediately
    const allWfh = await getCollection<Omit<WfhRequest, "id">>("wfhRequests", "-fromDate", true);
    const wfh = targetUserId
      ? allWfh.filter((item) => item.userId === targetUserId)
      : allWfh;

    return NextResponse.json(
      { wfh },
      { status: 200, headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (error) {
    console.error("Get WFH error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

// POST /api/work-from-home — submit a WFH request
export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;

    const { userId, fromDate, toDate, reason, modificationOf } = await req.json();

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

    // Block if overlapping with pending leave requests
    const leaves = await queryCollection<Record<string, unknown>>("leaveRequests", "userId", userId);
    const pendingOverlaps = leaves.filter((r) => {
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
        .map((r) => overlapRange(fromDate, toDate, String(r.fromDate), String(r.toDate)))
        .filter(Boolean)
        .map((o) => formatOverlapRange((o as [string, string])[0], (o as [string, string])[1]));
      return NextResponse.json(
        { error: `Overlaps with pending leave request(s) on ${ranges.join(", ")}.` },
        { status: 409 }
      );
    }

    const postedOn = new Date().toISOString().split("T")[0];
    const year = new Date().getFullYear();

    let status: "pending" | "approved" = "pending";
    let appliedPresent = 0;

    const policiesDoc = await getDoc<{ bankHolidays?: string[]; companyHolidays?: string[] }>("policies", "default");
    const bankHolidays = policiesDoc?.bankHolidays ?? [];
    const companyHolidays = policiesDoc?.companyHolidays ?? [];
    const requestedWorkingDays = countWorkingDays(fromDate, toDate, bankHolidays, companyHolidays);

    if (modificationOf) {
      const originalReq = await getDoc<WfhRequest>("wfhRequests", modificationOf);
      if (originalReq && originalReq.status === "approved") {
        const originalWorkingDays = countWorkingDays(originalReq.fromDate, originalReq.toDate, bankHolidays, companyHolidays);
        if (requestedWorkingDays <= originalWorkingDays) {
          status = "approved";
          appliedPresent = requestedWorkingDays;
          
          const userDoc = await getDoc<{ name: string }>("users", userId);
          if (userDoc?.name) {
            await adjustMonthlyAttendanceForRange({
              userName: userDoc.name,
              fromDate: originalReq.fromDate,
              toDate: originalReq.toDate,
              bankHolidays,
              companyHolidays,
              totalLeavesDelta: 0,
              totalAbsentDelta: 0,
              totalPresentDelta: -(originalReq.appliedPresent ?? 0),
            });
            await adjustMonthlyAttendanceForRange({
              userName: userDoc.name,
              fromDate,
              toDate,
              bankHolidays,
              companyHolidays,
              totalLeavesDelta: 0,
              totalAbsentDelta: 0,
              totalPresentDelta: appliedPresent,
            });
            await applyWfhDailyStatusAcrossMonths({
              userName: userDoc.name,
              fromDate,
              toDate,
              bankHolidays,
              companyHolidays,
            });
          }
          // Hide original from both admin and employee
          await updateDoc("wfhRequests", modificationOf, { 
            adminHidden: true, 
            employeeHidden: true,
            status: "rejected", 
            reason: originalReq.reason + " (Modified)" 
          });
        }
      }
    }

    const id = await addDoc("wfhRequests", {
      userId,
      fromDate,
      toDate,
      reason,
      status,
      postedOn,
      year,
      appliedPresent,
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
          field: "WFH Request",
          fromState: "submitted",
          toState: status,
          changeType: "summary",
        });
      }
      if (userDoc?.email && status === "pending") {
        const admins = await queryCollection<User & { id: string }>("users", "role", "admin");
        const activeAdminEmails = admins
          .filter((a) => !a.isExEmployee && a.email)
          .map((a) => String(a.email).trim())
          .filter(Boolean);
        const adminEmail = activeAdminEmails.join(", ");
        const baseUrl = "https://hrdroxcare.vercel.app";

        emailSent = await notifyAdminAboutWfhRequest(
          { id, userId, fromDate, toDate, reason, status: "pending", postedOn, year, appliedPresent: 0 },
          userDoc.name,
          userDoc.email,
          adminEmail,
          baseUrl
        );
      }
    } catch (err) {
      console.error("WFH Notification Error:", err);
      emailError = err instanceof Error ? err.message : "Unknown email error";
    }

    return NextResponse.json(
      { id, message: "WFH request submitted.", emailSent, emailError },
      { status: 201 }
    );
  } catch (error) {
    console.error("Submit WFH error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

// PATCH /api/work-from-home — approve/reject a WFH, or mark deletion requested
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
      const ids: string[] = body.wfhIds
        ? (body.wfhIds as string[])
        : body.wfhId
        ? [body.wfhId]
        : [];

      if (ids.length === 0) {
        return NextResponse.json({ error: "wfhId or wfhIds is required." }, { status: 400 });
      }

      for (const id of ids) {
        await updateDoc("wfhRequests", id, { adminHidden: true });
      }

      return NextResponse.json({ message: "WFH request(s) hidden in admin." }, { status: 200 });
    }

    // ── Employee-only hide (bulk or single) ─────────────────────────────
    if (body.action === "employee_hide") {
      const ids: string[] = body.wfhIds
        ? (body.wfhIds as string[])
        : body.wfhId
        ? [body.wfhId]
        : [];

      if (ids.length === 0) {
        return NextResponse.json({ error: "wfhId or wfhIds is required." }, { status: 400 });
      }

      for (const id of ids) {
        if (auth.user.role !== "admin") {
          const item = await getDoc<WfhRequest>("wfhRequests", id);
          if (!item || item.userId !== auth.user.id) {
            return NextResponse.json({ error: "Forbidden." }, { status: 403 });
          }
        }
        await updateDoc("wfhRequests", id, { employeeHidden: true });
      }

      return NextResponse.json({ message: "WFH request(s) hidden in employee history." }, { status: 200 });
    }

    // ── Mark deletion requested (by employee) ──────────────────────────────
    if (body.action === "request_deletion") {
      const { wfhId, deleteReason } = body;
      if (!wfhId) {
        return NextResponse.json({ error: "wfhId is required." }, { status: 400 });
      }
      if (auth.user.role !== "admin") {
        const item = await getDoc<WfhRequest>("wfhRequests", wfhId);
        if (!item || item.userId !== auth.user.id) {
          return NextResponse.json({ error: "Forbidden." }, { status: 403 });
        }
      }
      await updateDoc("wfhRequests", wfhId, { deletionRequested: true, deleteReason: deleteReason ?? "", deletionStatus: "pending" });
      return NextResponse.json({ message: "Deletion requested." }, { status: 200 });
    }

    // ── Confirm deletion request (admin tick) ─────────────────────────────
    if (body.action === "confirm_deletion") {
      const { wfhId } = body;
      if (!wfhId) {
        return NextResponse.json({ error: "wfhId is required." }, { status: 400 });
      }

      const wfh = await getDoc<{ userId: string; fromDate: string; toDate: string; status: string; appliedPresent?: number }>("wfhRequests", wfhId, true);
      if (!wfh) {
        return NextResponse.json({ error: "WFH request not found." }, { status: 404 });
      }

      if (wfh.status === "approved") {
        const policiesDoc = await getDoc<{ bankHolidays?: string[]; companyHolidays?: string[] }>("policies", "default");
        const bankHolidays = policiesDoc?.bankHolidays ?? [];
        const companyHolidays = policiesDoc?.companyHolidays ?? [];
        const workingDays = countWorkingDays(wfh.fromDate, wfh.toDate, bankHolidays, companyHolidays);
        const wasPresent = wfh.appliedPresent ?? workingDays;

        const userDoc = await getDoc<{ name: string }>("users", wfh.userId);
        if (userDoc?.name) {
          await adjustMonthlyAttendanceForRange({
            userName: userDoc.name,
            fromDate: wfh.fromDate,
            toDate: wfh.toDate,
            bankHolidays,
            companyHolidays,
            totalLeavesDelta: 0,
            totalAbsentDelta: 0,
            totalPresentDelta: -wasPresent,
          });
        }
      }

      await updateDoc("wfhRequests", wfhId, { deletionStatus: "approved", deletionRequested: true });
      const deletedUser = await getDoc<User>("users", wfh.userId);
      if (deletedUser) {
        await recordAuditLog({
          editorId: auth.user.id,
          editorName: auth.user.name || "Administrator",
          employeeCode: deletedUser.employeeCode || deletedUser.empCode || "—",
          employeeName: deletedUser.name || "Employee",
          date: `${wfh.fromDate} to ${wfh.toDate}`,
          field: "WFH Deletion Request",
          fromState: "pending",
          toState: "approved",
          changeType: "summary",
        });
      }
      return NextResponse.json({ message: "Deletion request approved." }, { status: 200 });
    }

    // ── Reject deletion request (admin cross) ────────────────────────────────
    if (body.action === "reject_deletion") {
      const { wfhId } = body;
      if (!wfhId) {
        return NextResponse.json({ error: "wfhId is required." }, { status: 400 });
      }
      const existingWfh = await getDoc<WfhRequest>("wfhRequests", wfhId);
      await updateDoc("wfhRequests", wfhId, { deletionStatus: "rejected", deletionRequested: true });
      if (existingWfh) {
        const targetUser = await getDoc<User>("users", existingWfh.userId);
        if (targetUser) {
          await recordAuditLog({
            editorId: auth.user.id,
            editorName: auth.user.name || "Administrator",
            employeeCode: targetUser.employeeCode || targetUser.empCode || "—",
            employeeName: targetUser.name || "Employee",
            date: `${existingWfh.fromDate} to ${existingWfh.toDate}`,
            field: "WFH Deletion Request",
            fromState: "pending",
            toState: "rejected",
            changeType: "summary",
          });
        }
      }
      return NextResponse.json({ message: "Deletion request rejected." }, { status: 200 });
    }

    // ── Approve / reject (by admin) ────────────────────────────────────────
    const { wfhId, status, userId } = body;

    if (!wfhId || !status || !userId) {
      return NextResponse.json(
        { error: "wfhId, status, and userId are required." },
        { status: 400 }
      );
    }

    if (status !== "approved" && status !== "rejected") {
      return NextResponse.json(
        { error: "Status must be approved or rejected." },
        { status: 400 }
      );
    }

    const wfhRequest = await getDoc<{
      userId: string;
      fromDate: string;
      toDate: string;
      status?: string;
      appliedPresent?: number;
    }>("wfhRequests", wfhId, true);

    if (!wfhRequest) {
      return NextResponse.json({ error: "WFH request not found." }, { status: 404 });
    }

    const previousWfhStatus = wfhRequest.status || "pending";
    if (previousWfhStatus === status) {
      return NextResponse.json(
        {
          message: `WFH request is already ${status}.`,
          alreadyProcessed: true,
          emailSent: false,
          updatedWfh: {
            id: wfhId,
            status,
            appliedPresent: wfhRequest.appliedPresent ?? 0,
          },
        },
        { status: 200 }
      );
    }

    const effectiveUserId = wfhRequest.userId || userId;
    const [policiesDoc, wfhUserDoc] = await Promise.all([
      getDoc<{ annualLeaves?: number; bankHolidays?: string[]; companyHolidays?: string[] }>("policies", "default", true),
      getDoc<User>("users", effectiveUserId, true),
    ]);
    const bankHolidays = policiesDoc?.bankHolidays ?? [];
    const companyHolidays = policiesDoc?.companyHolidays ?? [];
    const cap = typeof policiesDoc?.annualLeaves === "number" ? policiesDoc.annualLeaves : Number.MAX_SAFE_INTEGER;
    const workingDays = countWorkingDays(wfhRequest.fromDate, wfhRequest.toDate, bankHolidays, companyHolidays);
    const employeeCode = wfhUserDoc?.employeeCode || wfhUserDoc?.empCode;

    // Revert previously applied present days if flipping approved -> rejected
    if (previousWfhStatus === "approved" && status === "rejected" && wfhUserDoc?.name) {
      const prevPresent = wfhRequest.appliedPresent ?? workingDays;
      if (prevPresent > 0) {
        await adjustMonthlyAttendanceForRange({
          userName: wfhUserDoc.name,
          employeeCode,
          fromDate: wfhRequest.fromDate,
          toDate: wfhRequest.toDate,
          bankHolidays,
          companyHolidays,
          totalLeavesDelta: 0,
          totalAbsentDelta: 0,
          totalPresentDelta: -prevPresent,
        });
      }
    }

    const appliedPresent = status === "approved" ? workingDays : 0;

    await updateDoc("wfhRequests", wfhId, {
      status,
      appliedPresent,
      reviewedBy: auth.user.name || "Administrator",
      reviewedAt: new Date().toISOString(),
    });

    if (status === "approved" && wfhUserDoc?.name) {
      await adjustMonthlyAttendanceForRange({
        userName: wfhUserDoc.name,
        employeeCode,
        fromDate: wfhRequest.fromDate,
        toDate: wfhRequest.toDate,
        bankHolidays,
        companyHolidays,
        totalLeavesDelta: 0,
        totalAbsentDelta: 0,
        totalPresentDelta: appliedPresent,
      });
      await applyWfhDailyStatusAcrossMonths({
        userName: wfhUserDoc.name,
        employeeCode,
        fromDate: wfhRequest.fromDate,
        toDate: wfhRequest.toDate,
        bankHolidays,
        companyHolidays,
      });
    }

    // Handle overlap with leave requests when WFH is approved
    if (status === "approved") {
      const allLeaves = await getCollection<Record<string, unknown>>("leaveRequests", undefined, true);
      const leaves = allLeaves.filter((l) => l.userId === effectiveUserId);
      for (const leave of leaves) {
        if (leave.status !== "approved" && leave.status !== "rejected") continue;
        if (leave.deletionRequested) continue;
        const overlap = overlapRange(wfhRequest.fromDate, wfhRequest.toDate, String(leave.fromDate), String(leave.toDate));
        if (!overlap) continue;

        const overlapWorking = countWorkingDays(overlap[0], overlap[1], bankHolidays, companyHolidays);
        if (overlapWorking <= 0) continue;

        const leaveWorking = countWorkingDays(String(leave.fromDate), String(leave.toDate), bankHolidays, companyHolidays);
        const appliedLeaves = typeof leave.appliedLeaves === "number"
          ? leave.appliedLeaves
          : (leave.status === "approved" ? Math.min(leaveWorking, cap) : 0);
        const appliedAbsent = typeof leave.appliedAbsent === "number"
          ? leave.appliedAbsent
          : (leave.status === "approved" ? Math.max(0, leaveWorking - appliedLeaves) : leave.status === "rejected" ? leaveWorking : 0);

        const overlapLeaves = Math.min(appliedLeaves, overlapWorking);
        const overlapAbsent = Math.max(0, overlapWorking - overlapLeaves);
        const overlapYear = new Date(overlap[0] + "T00:00:00").getFullYear();
        const isCurrentCalendarYear = overlapYear === new Date().getFullYear();

        if (isCurrentCalendarYear) {
          if (leave.status === "approved") {
            if (overlapLeaves > 0) await incrementField("users", String(leave.userId), "leavesTaken", -overlapLeaves);
            if (overlapAbsent > 0) await incrementField("users", String(leave.userId), "absentDays", -overlapAbsent);
          } else if (leave.status === "rejected") {
            if (overlapAbsent > 0) await incrementField("users", String(leave.userId), "absentDays", -overlapAbsent);
          }
        }

        const userDoc = await getDoc<{ name: string; employeeCode?: string; empCode?: string }>("users", String(leave.userId), true);
        if (userDoc?.name) {
          const targetMonth = toMonthLabel(overlap[0]);
          if (leave.status === "approved") {
            await adjustMonthlyAttendance(userDoc.name, targetMonth, 0, -overlapLeaves, -overlapAbsent, userDoc.employeeCode || userDoc.empCode);
          } else if (leave.status === "rejected") {
            await adjustMonthlyAttendance(userDoc.name, targetMonth, 0, 0, -overlapAbsent, userDoc.employeeCode || userDoc.empCode);
          }
        }

        if (leave.id) {
          await updateDoc("leaveRequests", String(leave.id), { deletionRequested: true, deletionStatus: "overlap_wfh" });
        }
      }
    }

    let emailSent = false;
    let emailError = "";
    if (wfhUserDoc?.email) {
      try {
        emailSent = await sendWfhStatusEmail(
          wfhUserDoc.name || "Employee",
          wfhUserDoc.email,
          wfhRequest.fromDate,
          wfhRequest.toDate,
          status,
          auth.user.name || "Administrator"
        );
        if (!emailSent) {
          emailError = `SMTP failed to send notification email to ${wfhUserDoc.email}.`;
        }
      } catch (mailErr) {
        emailSent = false;
        emailError = mailErr instanceof Error ? mailErr.message : "Email dispatch failed.";
      }
    } else {
      emailError = "Employee has no registered email address.";
    }

    if (wfhUserDoc) {
      await recordAuditLog({
        editorId: auth.user.id,
        editorName: auth.user.name || "Administrator",
        employeeCode: employeeCode || "—",
        employeeName: wfhUserDoc.name || "Employee",
        date: `${wfhRequest.fromDate} to ${wfhRequest.toDate}`,
        field: "WFH Request",
        fromState: previousWfhStatus,
        toState: status,
        changeType: "summary",
      });
    }

    return NextResponse.json(
      {
        message: `WFH request ${status}.`,
        emailSent,
        ...(emailError ? { emailError } : {}),
        updatedWfh: {
          id: wfhId,
          status,
          appliedPresent,
        },
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("Update WFH error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

// DELETE /api/work-from-home — admin confirms deletion; reverts counts then removes record
// Supports single `wfhId` or bulk `wfhIds` array
export async function DELETE(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;

    const body = await req.json();

    const ids: string[] = body.wfhIds
      ? (body.wfhIds as string[])
      : body.wfhId
      ? [body.wfhId]
      : [];

    if (ids.length === 0) {
      return NextResponse.json({ error: "wfhId or wfhIds is required." }, { status: 400 });
    }

    const skipRevert = !!body.skipRevert;

    for (const id of ids) {
      const wfh = await getDoc<{ userId: string; fromDate: string; toDate: string; status: string; appliedPresent?: number }>("wfhRequests", id, true);

      if (!wfh) continue;

      if (!skipRevert && wfh.status === "approved") {
        const policiesDoc = await getDoc<{ bankHolidays?: string[]; companyHolidays?: string[] }>("policies", "default");
        const bankHolidays = policiesDoc?.bankHolidays ?? [];
        const companyHolidays = policiesDoc?.companyHolidays ?? [];
        const days = countDays(wfh.fromDate, wfh.toDate);
        const workingDays = countWorkingDays(wfh.fromDate, wfh.toDate, bankHolidays, companyHolidays);
        const wasPresent = wfh.appliedPresent ?? (workingDays > 0 ? workingDays : days);

        const userDoc = await getDoc<{ name: string }>("users", wfh.userId);
        if (userDoc?.name) {
          await adjustMonthlyAttendanceForRange({
            userName: userDoc.name,
            fromDate: wfh.fromDate,
            toDate: wfh.toDate,
            bankHolidays,
            companyHolidays,
            totalLeavesDelta: 0,
            totalAbsentDelta: 0,
            totalPresentDelta: -wasPresent,
          });
        }
      }

      await deleteDoc("wfhRequests", id);
    }

    return NextResponse.json({ message: "WFH request(s) deleted." }, { status: 200 });
  } catch (error) {
    console.error("Delete WFH error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

import { NextRequest, NextResponse } from "next/server";
import { queryCollection, getCollection, addDoc, getDoc, updateDoc, deleteDoc, incrementField } from "@/lib/localdb";
import { WfhRequest, User } from "@/lib/types";
import { isPredefinedBankHoliday } from "@/lib/bankHolidays";
import { notifyAdminAboutWfhRequest } from "@/lib/leaveService";
import { sendWfhStatusEmail } from "@/lib/emailService";
import { recordAuditLog } from "@/lib/auditLogger";
import { adjustMonthlyAttendanceForRange } from "@/lib/leaveServer";
import { computeCountsFromDaily } from "@/lib/attendanceCount";
import { requireAdmin, requireAuth } from "@/lib/authServer";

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
  deltaAbsent = 0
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
    const nameLower = normalizeName(userName);
    if (!templateRecords.some((r) => normalizeName(r.employeeName) === nameLower)) {
      templateRecords.push({ employeeCode: "—", employeeName: userName, present: 0, absent: 0, leaves: 0, balance: 0 });
    }
    await updateDoc("monthlyAttendance", docId, { monthLabel, rawRange: "", fileName: "wfh-generated", records: templateRecords as unknown as Record<string, unknown>[] });
    monthDoc = await getDoc("monthlyAttendance", docId);
  }

  if (!monthDoc) return;

  const nameLower = normalizeName(userName);
  const records = Array.isArray(monthDoc.records) ? (monthDoc.records as AttRecord[]) : [];
  const matching = records.filter((r) => normalizeName(r.employeeName) === nameLower);
  const nonMatching = records.filter((r) => normalizeName(r.employeeName) !== nameLower);

  if (matching.length === 0) {
    nonMatching.push({
      employeeCode: "—",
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
  status: "leave" | "wfh",
  bankHolidays: string[],
  companyHolidays: string[]
): Promise<void> {
  const docId = toDocId(monthLabel);
  let monthDoc = await getDoc<{ monthLabel: string; rawRange: string; fileName: string; records: AttRecord[] }>(
    "monthlyAttendance",
    docId
  );

  if (!monthDoc) {
    await adjustMonthlyAttendance(userName, monthLabel, 0, 0, 0);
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
        byDate.set(dateStr, { ...existing, status, time: "" });
      } else {
        byDate.set(dateStr, { date: dateStr, time: "", status });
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

// GET /api/work-from-home — get all WFH requests (admin) or by userId (employee)
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;

    const { searchParams } = new URL(req.url);
    const requestedUserId = searchParams.get("userId");
    const targetUserId = auth.user.role === "admin" ? requestedUserId : auth.user.id;

    const wfh = targetUserId
      ? await queryCollection<Omit<WfhRequest, "id">>("wfhRequests", "userId", targetUserId, "-fromDate")
      : await getCollection<Omit<WfhRequest, "id">>("wfhRequests", "-fromDate");

    return NextResponse.json({ wfh }, { status: 200 });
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
            const spannedMonths = await adjustMonthlyAttendanceForRange({
              userName: userDoc.name,
              fromDate,
              toDate,
              bankHolidays,
              companyHolidays,
              totalLeavesDelta: 0,
              totalAbsentDelta: 0,
              totalPresentDelta: appliedPresent,
            });
            for (const m of spannedMonths) {
              await updateMonthlyDailyStatus(userDoc.name, m, fromDate, toDate, "wfh", bankHolidays, companyHolidays);
            }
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
        const baseUrl = process.env.NEXT_PUBLIC_BASE_URL
          ? process.env.NEXT_PUBLIC_BASE_URL
          : process.env.VERCEL_URL
            ? `https://${process.env.VERCEL_URL}`
            : req.nextUrl.origin;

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

      const wfh = await getDoc<{ userId: string; fromDate: string; toDate: string; status: string; appliedPresent?: number }>("wfhRequests", wfhId);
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

    const wfhRequest = await getDoc<{ fromDate: string; toDate: string; status?: string }>("wfhRequests", wfhId);
    const previousWfhStatus = wfhRequest?.status || "pending";
    const policiesDoc = await getDoc<{ bankHolidays?: string[]; companyHolidays?: string[] }>("policies", "default");
    const bankHolidays = policiesDoc?.bankHolidays ?? [];
    const companyHolidays = policiesDoc?.companyHolidays ?? [];
    const days = wfhRequest ? countDays(wfhRequest.fromDate, wfhRequest.toDate) : 1;
    const workingDays = wfhRequest
      ? countWorkingDays(wfhRequest.fromDate, wfhRequest.toDate, bankHolidays, companyHolidays)
      : days;
    const appliedPresent = status === "approved" ? workingDays : 0;

    await updateDoc("wfhRequests", wfhId, {
      status,
      appliedPresent,
      reviewedBy: auth.user.name || "Administrator",
      reviewedAt: new Date().toISOString(),
    });

    if (status === "approved") {
      const userDoc = await getDoc<{ name: string }>("users", userId);
      if (userDoc?.name && wfhRequest) {
        const spannedMonths = await adjustMonthlyAttendanceForRange({
          userName: userDoc.name,
          fromDate: wfhRequest.fromDate,
          toDate: wfhRequest.toDate,
          bankHolidays,
          companyHolidays,
          totalLeavesDelta: 0,
          totalAbsentDelta: 0,
          totalPresentDelta: appliedPresent,
        });
        for (const m of spannedMonths) {
          await updateMonthlyDailyStatus(
            userDoc.name,
            m,
            wfhRequest.fromDate,
            wfhRequest.toDate,
            "wfh",
            bankHolidays,
            companyHolidays
          );
        }
      }
    }

    // Handle overlap with leave requests when WFH is approved
    if (status === "approved" && wfhRequest) {
      const policiesDoc = await getDoc<{ annualLeaves?: number; bankHolidays?: string[]; companyHolidays?: string[] }>("policies", "default");
      const cap = typeof policiesDoc?.annualLeaves === "number" ? policiesDoc.annualLeaves : Number.MAX_SAFE_INTEGER;
      const bankHolidays = policiesDoc?.bankHolidays ?? [];
      const companyHolidays = policiesDoc?.companyHolidays ?? [];

      const leaves = await queryCollection<Record<string, unknown>>("leaveRequests", "userId", userId);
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

        if (leave.status === "approved") {
          if (overlapLeaves > 0) await incrementField("users", String(leave.userId), "leavesTaken", -overlapLeaves);
          if (overlapAbsent > 0) await incrementField("users", String(leave.userId), "absentDays", -overlapAbsent);
        } else if (leave.status === "rejected") {
          if (overlapAbsent > 0) await incrementField("users", String(leave.userId), "absentDays", -overlapAbsent);
        }

        const userDoc = await getDoc<{ name: string }>("users", String(leave.userId));
        if (userDoc?.name) {
          const targetMonth = toMonthLabel(overlap[0]);
          if (leave.status === "approved") {
            await adjustMonthlyAttendance(userDoc.name, targetMonth, 0, -overlapLeaves, -overlapAbsent);
          } else if (leave.status === "rejected") {
            await adjustMonthlyAttendance(userDoc.name, targetMonth, 0, 0, -overlapAbsent);
          }
        }

        if (leave.id) {
          await updateDoc("leaveRequests", String(leave.id), { deletionRequested: true, deletionStatus: "overlap_wfh" });
        }
      }
    }

    const wfhUserDoc = await getDoc<User>("users", userId);
    let emailSent = false;
    let emailError = "";
    if (wfhUserDoc?.email && wfhRequest) {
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
    } else if (!wfhUserDoc?.email) {
      emailError = "Employee has no registered email address.";
    }

    if (wfhUserDoc && wfhRequest) {
      await recordAuditLog({
        editorId: auth.user.id,
        editorName: auth.user.name || "Administrator",
        employeeCode: wfhUserDoc.employeeCode || wfhUserDoc.empCode || "—",
        employeeName: wfhUserDoc.name || "Employee",
        date: `${wfhRequest.fromDate} to ${wfhRequest.toDate}`,
        field: "WFH Request",
        fromState: previousWfhStatus,
        toState: status,
        changeType: "summary",
      });
    }

    return NextResponse.json(
      { message: `WFH request ${status}.`, emailSent, ...(emailError ? { emailError } : {}) },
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
      const wfh = await getDoc<{ userId: string; fromDate: string; toDate: string; status: string; appliedPresent?: number }>("wfhRequests", id);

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

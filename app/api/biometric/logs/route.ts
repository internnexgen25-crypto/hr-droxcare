import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, requireAuth } from "@/lib/authServer";
import { getCollection, getDoc, updateDoc } from "@/lib/localdb";
import {
  annotateDayPunchesFirstFaceOnly,
  applyBiometricFirstInToMonthRecords,
  monthLabelFromDate,
} from "@/lib/biometricPunch";
import {
  BiometricDayDoc,
  queryBiometricLogsAndSummaries,
} from "@/lib/biometricSyncServer";
import { savePayslipsForMonth, type PayrollAttendanceRecord, type PayrollUser } from "@/lib/payroll";
import type { AttendanceRecord } from "@/types/attendance";
import type { User } from "@/lib/types";

export const dynamic = "force-dynamic";

// GET /api/biometric/logs?date=YYYY-MM-DD&monthLabel=Dec%202026&search=...
// Admin sees ALL employees' logs; regular employee strictly sees ONLY their own logs.
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;

    const { searchParams } = new URL(req.url);
    const date = searchParams.get("date") ?? undefined;
    const monthLabel = searchParams.get("monthLabel") ?? undefined;
    const search = searchParams.get("search") ?? undefined;

    const onlyForUser =
      auth.user.role === "admin"
        ? undefined
        : {
            id: auth.user.id,
            employeeCode: auth.user.employeeCode || auth.user.empCode,
            name: auth.user.name,
          };

    const result = await queryBiometricLogsAndSummaries({
      date,
      monthLabel,
      search,
      onlyForUser,
    });
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    console.error("GET /api/biometric/logs error:", error);
    return NextResponse.json({ error: "Failed to load biometric logs." }, { status: 500 });
  }
}

// POST /api/biometric/logs — reconcile/re-apply 1st-In biometric punches for a month
export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;

    const body = await req.json().catch(() => ({}));
    const targetMonth = String(body?.monthLabel ?? "").trim();

    const [dayDocs, users, policiesDoc] = await Promise.all([
      getCollection<BiometricDayDoc>("biometricPunchDays"),
      getCollection<User>("users"),
      getDoc<{
        bankHolidays?: string[];
        companyHolidays?: string[];
        hraRate?: number;
        daRate?: number;
        allowanceRate?: number;
        pfRate?: number;
        taxRate?: number;
        annualLeaves?: number;
      }>("policies", "default"),
    ]);

    const bankHolidays = policiesDoc?.bankHolidays ?? [];
    const companyHolidays = policiesDoc?.companyHolidays ?? [];
    const defaultLeaveBalance = Number(policiesDoc?.annualLeaves ?? 22);
    const payrollConfig: Record<string, number> = {};
    if (typeof policiesDoc?.hraRate === "number") payrollConfig.hraRate = policiesDoc.hraRate;
    if (typeof policiesDoc?.daRate === "number") payrollConfig.daRate = policiesDoc.daRate;
    if (typeof policiesDoc?.allowanceRate === "number") payrollConfig.allowanceRate = policiesDoc.allowanceRate;
    if (typeof policiesDoc?.pfRate === "number") payrollConfig.pfRate = policiesDoc.pfRate;
    if (typeof policiesDoc?.taxRate === "number") payrollConfig.taxRate = policiesDoc.taxRate;

    const monthsMap = new Map<string, BiometricDayDoc["punches"]>();
    for (const d of dayDocs) {
      const mLabel = d.monthLabel || monthLabelFromDate(d.date);
      if (!mLabel) continue;
      if (targetMonth && mLabel !== targetMonth) continue;
      const list = monthsMap.get(mLabel) ?? [];
      if (Array.isArray(d.punches)) list.push(...d.punches);
      monthsMap.set(mLabel, list);
    }

    let syncedMonths = 0;
    let totalDaysMarked = 0;

    for (const [mLabel, punches] of monthsMap.entries()) {
      if (punches.length === 0) continue;
      const docId = mLabel.replace(/\s+/g, "-");
      const monthDoc = await getDoc<{
        rawRange?: string;
        fileName?: string;
        records?: AttendanceRecord[];
      }>("monthlyAttendance", docId);

      const baseRecords: AttendanceRecord[] = Array.isArray(monthDoc?.records)
        ? monthDoc.records
        : users
            .filter((u) => u.role !== "admin" && !u.isExEmployee)
            .map((u) => ({
              employeeCode: u.employeeCode || "—",
              employeeName: u.name,
              present: 0,
              absent: 0,
              leaves: 0,
              balance: u.totalLeaves ?? defaultLeaveBalance,
              daily: [],
            }));

      const { records: updatedRecords, daysMarked } = applyBiometricFirstInToMonthRecords({
        monthLabel: mLabel,
        existingRecords: baseRecords,
        dayPunches: punches,
        bankHolidays,
        companyHolidays,
        defaultLeaveBalance,
      });

      await updateDoc("monthlyAttendance", docId, {
        monthLabel: mLabel,
        rawRange: monthDoc?.rawRange || `${mLabel} (eSSL Biometric Auto-Sync)`,
        fileName: monthDoc?.fileName || "etimetracklite-parallel-sync",
        records: updatedRecords,
      });
      await savePayslipsForMonth(
        mLabel,
        updatedRecords as unknown as PayrollAttendanceRecord[],
        users as unknown as PayrollUser[],
        payrollConfig
      );
      syncedMonths += 1;
      totalDaysMarked += daysMarked;
    }

    return NextResponse.json(
      {
        ok: true,
        syncedMonths,
        totalDaysMarked,
        message:
          syncedMonths > 0
            ? `Recalculated First-Face attendance across ${syncedMonths} month(s) (${totalDaysMarked} day entry updates).`
            : "No biometric punches found to recalculate.",
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("POST /api/biometric/logs error:", error);
    return NextResponse.json({ error: "Failed to recalculate attendance." }, { status: 500 });
  }
}

// DELETE /api/biometric/logs?date=YYYY-MM-DD&dedupKey=...
export async function DELETE(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;

    const { searchParams } = new URL(req.url);
    const date = String(searchParams.get("date") ?? "").trim();
    const dedupKey = String(searchParams.get("dedupKey") ?? "").trim();

    if (!date || !dedupKey) {
      return NextResponse.json({ error: "date and dedupKey are required." }, { status: 400 });
    }

    const dayDoc = await getDoc<BiometricDayDoc>("biometricPunchDays", date);
    if (!dayDoc) {
      return NextResponse.json({ error: "Punch log date not found." }, { status: 404 });
    }

    const remaining = annotateDayPunchesFirstFaceOnly(
      (dayDoc.punches ?? []).filter((p) => p.dedupKey !== dedupKey)
    );

    await updateDoc("biometricPunchDays", date, {
      date,
      monthLabel: dayDoc.monthLabel || monthLabelFromDate(date),
      punches: remaining,
      updatedAt: new Date().toISOString(),
    });

    return NextResponse.json({ ok: true, remainingCount: remaining.length }, { status: 200 });
  } catch (error) {
    console.error("DELETE /api/biometric/logs error:", error);
    return NextResponse.json({ error: "Failed to delete biometric log." }, { status: 500 });
  }
}

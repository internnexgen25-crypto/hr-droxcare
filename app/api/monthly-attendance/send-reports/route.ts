import fs from "fs";
import path from "path";
import { NextRequest, NextResponse } from "next/server";
import { getCollection, getDoc } from "@/lib/localdb";
import { normalizeAttendanceName } from "@/lib/attendanceCount";
import { computeAttendanceFlagSummary } from "@/lib/attendanceFlags";
import { createEmployeeMonthlyAttendancePdfBytes } from "@/lib/attendanceReportPdf";
import { sendAttendanceReportEmail } from "@/lib/emailService";
import { resolveConfiguredEmployeeEmail } from "@/lib/salaryBreakdown";
import { requireAdmin } from "@/lib/authServer";
import type { AttendanceDayEntry } from "@/types/attendance";

export const dynamic = "force-dynamic";

type AttRecord = {
  employeeCode: string;
  employeeName: string;
  present: number;
  absent: number;
  leaves: number;
  daily?: AttendanceDayEntry[];
};

type UserDoc = {
  id: string;
  name: string;
  email?: string;
  employeeCode?: string;
  designation?: string;
  department?: string;
  isExEmployee?: boolean;
};

function toDocId(monthLabel: string): string {
  return monthLabel.replace(/\s+/g, "-");
}

function readDroxcareLogoBytes(): Uint8Array | null {
  try {
    const p = path.join(process.cwd(), "public", "droxcare-logo.png");
    if (fs.existsSync(p)) return new Uint8Array(fs.readFileSync(p));
  } catch {
    // Non-fatal
  }
  return null;
}

/**
 * POST /api/monthly-attendance/send-reports
 * Sends (or re-sends) branded Attendance Report PDF emails to all registered employees
 * for a given monthLabel (or optionally a single employeeCode/employeeName).
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;

    const body = (await req.json()) as {
      monthLabel?: string;
      employeeName?: string;
      employeeCode?: string;
    };
    const monthLabel = String(body?.monthLabel ?? "").trim();
    if (!monthLabel) {
      return NextResponse.json({ error: "monthLabel is required." }, { status: 400 });
    }

    const [monthDoc, users] = await Promise.all([
      getDoc<{ monthLabel: string; rawRange?: string; records?: AttRecord[] }>(
        "monthlyAttendance",
        toDocId(monthLabel),
        true
      ),
      getCollection<UserDoc>("users", undefined, true),
    ]);

    if (!monthDoc || !Array.isArray(monthDoc.records) || monthDoc.records.length === 0) {
      return NextResponse.json(
        { error: `No attendance records found for ${monthLabel}.` },
        { status: 404 }
      );
    }

    const filterName = body.employeeName ? normalizeAttendanceName(body.employeeName) : "";
    const filterCode = body.employeeCode ? body.employeeCode.trim().toUpperCase() : "";

    const targetRecords = monthDoc.records.filter((r) => {
      if (filterName && normalizeAttendanceName(r.employeeName) !== filterName) return false;
      if (filterCode && String(r.employeeCode || "").trim().toUpperCase() !== filterCode) return false;
      return true;
    });

    if (targetRecords.length === 0) {
      return NextResponse.json({ error: "No matching employee attendance record found." }, { status: 404 });
    }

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

    for (const rec of targetRecords) {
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
          monthLabel: monthDoc.monthLabel || monthLabel,
          rawRange: monthDoc.rawRange,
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
          monthLabel: monthDoc.monthLabel || monthLabel,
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

        if (res.success) sent += 1;
        else {
          failed += 1;
          errors.push(`${rec.employeeName}: ${res.error || "Send failed"}`);
        }
      } catch (err) {
        failed += 1;
        errors.push(`${rec.employeeName}: ${err instanceof Error ? err.message : "Error"}`);
      }
    }

    return NextResponse.json(
      {
        success: true,
        attempted,
        sent,
        skipped,
        failed,
        errors: errors.slice(0, 10),
        message: `Sent ${sent} of ${attempted} attendance report email(s) for ${monthLabel}.${
          skipped > 0 ? ` (${skipped} skipped — no valid email / ex-employee)` : ""
        }${failed > 0 ? ` (${failed} failed)` : ""}`,
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("POST /api/monthly-attendance/send-reports error:", error);
    return NextResponse.json({ error: "Failed to send attendance report emails." }, { status: 500 });
  }
}

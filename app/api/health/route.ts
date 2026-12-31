import { NextResponse } from "next/server";
import { runDueScheduledCatchups } from "@/lib/scheduledCatchup";
import { getNextAutoPayslipScheduleLabel } from "@/lib/payslipScheduleUtils";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/health
 * Public keep-alive & health endpoint that prevents cold-sleep gaps and runs
 * strictly idempotent post-5:00 PM IST scheduled catch-up checks (Holiday Reminder & Monthly Payslips).
 */
export async function GET() {
  try {
    const catchup = await runDueScheduledCatchups();
    const smtpConfigured = Boolean(
      process.env.SMTP_HOST?.trim() &&
        process.env.SMTP_USER?.trim() &&
        process.env.SMTP_PASS?.trim()
    );

    return NextResponse.json(
      {
        ok: true,
        service: "Droxcare HRIS Portal",
        timestamp: new Date().toISOString(),
        smtpConfigured,
        cronSecretConfigured: Boolean(process.env.CRON_SECRET?.trim()),
        schedules: {
          holidayReminder: "Daily 5:00 PM IST (11:30 UTC)",
          monthlyPayslips: getNextAutoPayslipScheduleLabel(),
        },
        catchup,
      },
      { status: 200, headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (error) {
    console.error("Health / keep-alive error:", error);
    return NextResponse.json({ ok: false, error: "Health check failed" }, { status: 500 });
  }
}

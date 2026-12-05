import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/authServer";
import {
  runMonthlyPayslipAutoDispatch,
  ensureDueMonthlyPayslipAutoDispatch,
  getSchedulerConfig,
  type PayslipDispatchRunRecord,
} from "@/lib/payrollScheduler";
import {
  getNextAutoPayslipScheduleLabel,
  getPreviousPayrollMonth,
  isScheduledAutoPayslipWindowReached,
} from "@/lib/payslipScheduleUtils";
import { getDoc } from "@/lib/localdb";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET / POST /api/cron/payroll
 * Serverless-compatible monthly payslip cron endpoint (Vercel Cron with CRON_SECRET or Admin session).
 * Runs automatically on the 5th of every month at 5:00 PM IST (11:30 UTC) to send previous month's payslips.
 */
async function handleCron(req: NextRequest) {
  try {
    const cronSecret = process.env.CRON_SECRET?.trim();
    const bearer = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim();

    if (!(cronSecret && bearer && bearer === cronSecret)) {
      const auth = await requireAdmin(req);
      if (auth.error) return auth.error;
    }

    const { searchParams } = new URL(req.url);
    const isStatusOnly = searchParams.get("status") === "1";

    const config = getSchedulerConfig();
    const targetMonth = getPreviousPayrollMonth(new Date(), config.timezone);
    const runDocId = targetMonth.monthKey.replace(/[^a-z0-9_-]+/gi, "_");
    const smtpConfigured = Boolean(
      process.env.SMTP_HOST?.trim() &&
      process.env.SMTP_USER?.trim() &&
      process.env.SMTP_PASS?.trim()
    );

    if (isStatusOnly) {
      const lastRun = await getDoc<PayslipDispatchRunRecord>("payslipDispatchRuns", runDocId, true);
      return NextResponse.json(
        {
          targetMonthLabel: targetMonth.monthLabel,
          targetMonthKey: targetMonth.monthKey,
          windowDue: isScheduledAutoPayslipWindowReached(new Date(), config.timezone),
          smtpConfigured,
          cronSecretConfigured: Boolean(cronSecret),
          lastRun: lastRun ?? null,
          schedule: {
            cronExpression: config.cronExpression,
            timezone: config.timezone,
            nextScheduledRun: getNextAutoPayslipScheduleLabel(),
          },
        },
        { status: 200, headers: { "Cache-Control": "no-store, max-age=0" } }
      );
    }

    let bodyParams: { year?: number; month?: number; force?: boolean; catchup?: boolean } = {};
    if (req.method === "POST") {
      try {
        bodyParams = (await req.json()) ?? {};
      } catch {
        bodyParams = {};
      }
    }

    const isCatchup =
      bodyParams.catchup === true || searchParams.get("catchup") === "1";

    if (isCatchup) {
      const catchup = await ensureDueMonthlyPayslipAutoDispatch();
      const lastRun = await getDoc<PayslipDispatchRunRecord>("payslipDispatchRuns", runDocId, true);
      return NextResponse.json(
        {
          success: true,
          catchup: true,
          ...catchup,
          targetMonthLabel: targetMonth.monthLabel,
          lastRun: lastRun ?? null,
          schedule: {
            cronExpression: config.cronExpression,
            timezone: config.timezone,
            nextScheduledRun: getNextAutoPayslipScheduleLabel(),
          },
        },
        { status: 200 }
      );
    }

    const rawYear = bodyParams.year ?? searchParams.get("year");
    const rawMonth = bodyParams.month ?? searchParams.get("month");
    const rawForce = bodyParams.force ?? searchParams.get("force");

    const parsedYear = rawYear !== null && rawYear !== undefined && rawYear !== "" ? Number(rawYear) : undefined;
    const parsedMonth = rawMonth !== null && rawMonth !== undefined && rawMonth !== "" ? Number(rawMonth) : undefined;
    const force = rawForce === true || rawForce === "true";

    if (parsedMonth !== undefined && (!Number.isInteger(parsedMonth) || parsedMonth < 1 || parsedMonth > 12)) {
      return NextResponse.json({ error: "month must be between 1 and 12" }, { status: 400 });
    }
    if (parsedYear !== undefined && (!Number.isInteger(parsedYear) || parsedYear < 2000 || parsedYear > 2100)) {
      return NextResponse.json({ error: "Invalid year" }, { status: 400 });
    }

    const result = await runMonthlyPayslipAutoDispatch({
      year: parsedYear,
      month: parsedMonth,
      force,
      triggerSource: "cron",
    });

    return NextResponse.json(
      {
        ...result,
        smtpConfigured,
        cronSecretConfigured: Boolean(cronSecret),
        schedule: {
          cronExpression: config.cronExpression,
          timezone: config.timezone,
          nextScheduledRun: getNextAutoPayslipScheduleLabel(),
        },
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("Cron payroll error:", error);
    return NextResponse.json({ success: false, error: "Scheduled payroll job failed." }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  return handleCron(req);
}

export async function POST(req: NextRequest) {
  return handleCron(req);
}

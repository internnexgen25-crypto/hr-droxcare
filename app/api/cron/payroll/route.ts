import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/authServer";
import { runMonthlyPayslipAutoDispatch, getSchedulerConfig } from "@/lib/payrollScheduler";
import { getNextAutoPayslipScheduleLabel } from "@/lib/payslipScheduleUtils";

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
    let bodyParams: { year?: number; month?: number; force?: boolean } = {};
    if (req.method === "POST") {
      try {
        bodyParams = (await req.json()) ?? {};
      } catch {
        bodyParams = {};
      }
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

    const config = getSchedulerConfig();
    return NextResponse.json(
      {
        ...result,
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

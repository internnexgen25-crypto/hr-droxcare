import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/authServer";
import { runTomorrowHolidayReminderCheck } from "@/lib/holidayDispatch";
import { syncScheduledResignations } from "@/lib/resignationService";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET / POST /api/cron/holiday-reminder
 * Checks whether tomorrow is a Company Holiday or Bank Holiday (IST) and sends
 * celebratory reminder emails to all active team members.
 */
async function handleHolidayReminder(req: NextRequest) {
  try {
    const cronSecret = process.env.CRON_SECRET?.trim();
    const bearer = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim();

    if (!(cronSecret && bearer && bearer === cronSecret)) {
      const auth = await requireAdmin(req);
      if (auth.error) return auth.error;
    }

    const { searchParams } = new URL(req.url);
    let bodyParams: { force?: boolean; date?: string } = {};
    if (req.method === "POST") {
      try {
        bodyParams = (await req.json()) ?? {};
      } catch {
        bodyParams = {};
      }
    }

    const rawForce = bodyParams.force ?? searchParams.get("force");
    const force = rawForce === true || rawForce === "true";
    const refDateStr = bodyParams.date ?? searchParams.get("date");
    const referenceDate = refDateStr ? new Date(`${refDateStr}T12:00:00Z`) : new Date();

    const movedToExEmployees = await syncScheduledResignations({
      force: true,
      referenceDate: Number.isNaN(referenceDate.getTime()) ? new Date() : referenceDate,
    });

    const result = await runTomorrowHolidayReminderCheck({
      referenceDate: Number.isNaN(referenceDate.getTime()) ? new Date() : referenceDate,
      force,
      triggerSource: "cron",
    });

    return NextResponse.json({ ...result, movedToExEmployees }, { status: 200 });
  } catch (error) {
    console.error("Holiday reminder cron error:", error);
    return NextResponse.json(
      { success: false, error: "Holiday reminder check failed." },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  return handleHolidayReminder(req);
}

export async function POST(req: NextRequest) {
  return handleHolidayReminder(req);
}

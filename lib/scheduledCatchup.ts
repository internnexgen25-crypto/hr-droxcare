import { ensureDueTomorrowHolidayReminder } from "@/lib/holidayDispatch";
import { ensureDueMonthlyPayslipAutoDispatch } from "@/lib/payrollScheduler";
import { syncScheduledResignations } from "@/lib/resignationService";

export interface ScheduledCatchupSummary {
  checkedAt: string;
  cached: boolean;
  movedToExEmployees: number;
  holidayReminder: { triggered: boolean; reason: string };
  payslipDispatch: { triggered: boolean; reason: string };
}

const CATCHUP_THROTTLE_MS = 15 * 60_000;

const globalCatchup = globalThis as unknown as {
  __hrScheduledCatchupLastAt?: number;
  __hrScheduledCatchupLastSummary?: ScheduledCatchupSummary;
  __hrScheduledCatchupInflight?: Promise<ScheduledCatchupSummary> | null;
};

/**
 * Throttled, idempotent catch-up runner for all time-based 5:00 PM IST jobs:
 * - Resignation auto-offboarding sync
 * - Tomorrow holiday reminder (5:00 PM IST daily)
 * - Monthly payslip + HR report auto-email (5:00 PM IST on >= 5th of month)
 */
export async function runDueScheduledCatchups(options?: {
  forceCheck?: boolean;
  referenceDate?: Date;
}): Promise<ScheduledCatchupSummary> {
  const nowMs = Date.now();
  if (
    !options?.forceCheck &&
    globalCatchup.__hrScheduledCatchupLastAt &&
    globalCatchup.__hrScheduledCatchupLastSummary &&
    nowMs - globalCatchup.__hrScheduledCatchupLastAt < CATCHUP_THROTTLE_MS
  ) {
    return { ...globalCatchup.__hrScheduledCatchupLastSummary, cached: true };
  }

  if (globalCatchup.__hrScheduledCatchupInflight) {
    return globalCatchup.__hrScheduledCatchupInflight;
  }

  const refDate = options?.referenceDate ?? new Date();

  const runner = (async (): Promise<ScheduledCatchupSummary> => {
    let movedToExEmployees = 0;
    try {
      movedToExEmployees = await syncScheduledResignations({ referenceDate: refDate });
    } catch {
      movedToExEmployees = 0;
    }

    let holidayReminder: { triggered: boolean; reason: string } = {
      triggered: false,
      reason: "Skipped",
    };
    try {
      const h = await ensureDueTomorrowHolidayReminder({ referenceDate: refDate });
      holidayReminder = { triggered: h.triggered, reason: h.reason };
    } catch (err) {
      holidayReminder = {
        triggered: false,
        reason: err instanceof Error ? err.message : "Holiday reminder check failed",
      };
    }

    let payslipDispatch: { triggered: boolean; reason: string } = {
      triggered: false,
      reason: "Skipped",
    };
    try {
      const p = await ensureDueMonthlyPayslipAutoDispatch({ referenceDate: refDate });
      payslipDispatch = { triggered: p.triggered, reason: p.reason };
    } catch (err) {
      payslipDispatch = {
        triggered: false,
        reason: err instanceof Error ? err.message : "Payslip catch-up failed",
      };
    }

    const summary: ScheduledCatchupSummary = {
      checkedAt: new Date().toISOString(),
      cached: false,
      movedToExEmployees,
      holidayReminder,
      payslipDispatch,
    };

    globalCatchup.__hrScheduledCatchupLastAt = Date.now();
    globalCatchup.__hrScheduledCatchupLastSummary = summary;
    return summary;
  })();

  globalCatchup.__hrScheduledCatchupInflight = runner;
  try {
    return await runner;
  } finally {
    globalCatchup.__hrScheduledCatchupInflight = null;
  }
}

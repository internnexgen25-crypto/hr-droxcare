/**
 * lib/payrollScheduler.ts
 * Node-cron based scheduler for automated monthly payslip generation & email dispatch.
 * Scheduled by default for the 5th day of every month at 5:00 PM IST (0 17 5 * *).
 */

import cron from "node-cron";
import { dispatchMonthlyPayslips, type DispatchPayslipsResult } from "@/lib/payslipDispatch";
import {
  AUTO_PAYSLIP_CRON_EXPRESSION,
  AUTO_PAYSLIP_TIMEZONE,
  getNextAutoPayslipScheduleLabel,
  getPreviousPayrollMonth,
  isScheduledAutoPayslipWindowReached,
} from "@/lib/payslipScheduleUtils";
import {
  ensureDueTomorrowHolidayReminder,
  runTomorrowHolidayReminderCheck,
} from "@/lib/holidayDispatch";
import { syncScheduledResignations } from "@/lib/resignationService";
import {
  HOLIDAY_REMINDER_CRON_EXPRESSION,
  HOLIDAY_REMINDER_TIMEZONE,
} from "@/lib/holidayScheduleUtils";
import { getCollection, getDoc, updateDoc } from "@/lib/localdb";
import type { Policies } from "@/lib/types";

interface SchedulerConfig {
  enabled: boolean;
  cronExpression: string;
  timezone: string;
}

const globalForScheduler = globalThis as unknown as {
  __hrPayrollScheduledJob?: cron.ScheduledTask | null;
  __hrHolidayReminderJob?: cron.ScheduledTask | null;
};

function getScheduledJob(): cron.ScheduledTask | null {
  return globalForScheduler.__hrPayrollScheduledJob ?? null;
}

function setScheduledJob(job: cron.ScheduledTask | null): void {
  globalForScheduler.__hrPayrollScheduledJob = job;
}

function getHolidayReminderJob(): cron.ScheduledTask | null {
  return globalForScheduler.__hrHolidayReminderJob ?? null;
}

function setHolidayReminderJob(job: cron.ScheduledTask | null): void {
  globalForScheduler.__hrHolidayReminderJob = job;
}

/**
 * Resolve scheduler configuration from environment with safe defaults:
 * every month on the 5th day at 17:00 (5:00 PM) Asia/Kolkata.
 */
export function getSchedulerConfig(): SchedulerConfig {
  return {
    enabled: process.env.PAYROLL_SCHEDULER_ENABLED !== "false",
    cronExpression:
      process.env.PAYROLL_CRON_EXPRESSION?.trim() || AUTO_PAYSLIP_CRON_EXPRESSION,
    timezone: process.env.PAYROLL_CRON_TIMEZONE?.trim() || AUTO_PAYSLIP_TIMEZONE,
  };
}

async function loadPolicySettings(): Promise<{
  bankHolidays: string[];
  companyHolidays: string[];
  payrollConfig: Record<string, number>;
}> {
  let bankHolidays: string[] = [];
  let companyHolidays: string[] = [];
  const payrollConfig: Record<string, number> = {};

  try {
    const policies = await getCollection<Omit<Policies, "id">>("policies");
    if (policies.length > 0) {
      const policyDoc = policies[0];
      bankHolidays = Array.isArray(policyDoc.bankHolidays) ? policyDoc.bankHolidays : [];
      companyHolidays = Array.isArray(policyDoc.companyHolidays) ? policyDoc.companyHolidays : [];
      if (typeof policyDoc.hraRate === "number") payrollConfig.hraRate = policyDoc.hraRate;
      if (typeof policyDoc.daRate === "number") payrollConfig.daRate = policyDoc.daRate;
      if (typeof policyDoc.allowanceRate === "number") payrollConfig.allowanceRate = policyDoc.allowanceRate;
      if (typeof policyDoc.pfRate === "number") payrollConfig.pfRate = policyDoc.pfRate;
      if (typeof policyDoc.taxRate === "number") payrollConfig.taxRate = policyDoc.taxRate;
    }
  } catch (error) {
    console.warn("[Payroll Scheduler] Could not load policies:", error);
  }

  return { bankHolidays, companyHolidays, payrollConfig };
}

export interface PayslipDispatchRunRecord {
  id?: string;
  monthLabel?: string;
  monthKey?: string;
  inProgress?: boolean;
  startedAt?: string;
  lastRunAt?: string;
  triggerSource?: string;
  totalPayslips?: number;
  sentCount?: number;
  skippedCount?: number;
  failedCount?: number;
  message?: string;
}

/**
 * Execute monthly payroll generation AND automatic payslip + report email dispatch.
 * Defaults to the previous calendar month when run on the 5th of every month.
 */
export async function runMonthlyPayslipAutoDispatch(options?: {
  year?: number;
  month?: number;
  force?: boolean;
  triggerSource?: "cron" | "manual";
}): Promise<DispatchPayslipsResult> {
  const cfg = getSchedulerConfig();
  const fallbackTarget = getPreviousPayrollMonth(new Date(), cfg.timezone);
  const year = options?.year ?? fallbackTarget.year;
  const month = options?.month ?? fallbackTarget.month;
  const force = Boolean(options?.force);
  const triggerSource = options?.triggerSource ?? "cron";

  console.log(
    `[Payroll Scheduler] Running monthly payslip auto-dispatch for ${month}/${year} (${triggerSource}) at ${new Date().toISOString()}`
  );

  // Sync policies snapshot (also consumed inside dispatchMonthlyPayslips)
  await loadPolicySettings();

  const dispatchResult = await dispatchMonthlyPayslips({
    year,
    month,
    sendEmail: true,
    excludeExEmployees: true,
    onlyIfNotSent: !force,
    triggerSource,
  });

  console.log("[Payroll Scheduler] Auto-dispatch completed:", {
    monthLabel: dispatchResult.monthLabel,
    totalPayslips: dispatchResult.totalPayslips,
    sentCount: dispatchResult.sentCount,
    skippedCount: dispatchResult.skippedCount,
    failedCount: dispatchResult.failedCount,
  });

  return dispatchResult;
}

/**
 * Idempotent catch-up runner for the 5th-day 5:00 PM IST schedule.
 * If the 5:00 PM IST window has already passed for this month and the previous month's
 * payslips haven't been successfully dispatched yet, dispatches them once without duplicating
 * any employee already logged in `payslipEmailLogs`.
 */
export async function ensureDueMonthlyPayslipAutoDispatch(options?: {
  referenceDate?: Date;
}): Promise<{ triggered: boolean; reason: string; result?: DispatchPayslipsResult }> {
  const cfg = getSchedulerConfig();
  const refDate = options?.referenceDate ?? new Date();
  if (!isScheduledAutoPayslipWindowReached(refDate, cfg.timezone)) {
    return {
      triggered: false,
      reason: `Scheduled 5th-day 5:00 PM IST window not reached yet. Next run: ${getNextAutoPayslipScheduleLabel(refDate)}`,
    };
  }

  const target = getPreviousPayrollMonth(refDate, cfg.timezone);
  const runDocId = target.monthKey.replace(/[^a-z0-9_-]+/gi, "_");
  const existingRun = await getDoc<PayslipDispatchRunRecord>("payslipDispatchRuns", runDocId, true);

  if (existingRun?.inProgress && existingRun.startedAt) {
    const ageMs = Date.now() - new Date(existingRun.startedAt).getTime();
    if (!Number.isNaN(ageMs) && ageMs < 4 * 60_000) {
      return {
        triggered: false,
        reason: `Auto-dispatch for ${target.monthLabel} is already in progress.`,
      };
    }
  }

  if (
    existingRun &&
    existingRun.inProgress === false &&
    ((existingRun.sentCount ?? 0) > 0 || (existingRun.skippedCount ?? 0) > 0) &&
    (existingRun.failedCount ?? 0) === 0
  ) {
    return {
      triggered: false,
      reason: `${target.monthLabel} payslips were already dispatched (${existingRun.sentCount ?? 0} sent, ${existingRun.skippedCount ?? 0} skipped).`,
    };
  }

  await updateDoc("payslipDispatchRuns", runDocId, {
    monthLabel: target.monthLabel,
    monthKey: target.monthKey,
    inProgress: true,
    startedAt: new Date().toISOString(),
    triggerSource: "cron",
  });

  try {
    const result = await runMonthlyPayslipAutoDispatch({
      year: target.year,
      month: target.month,
      force: false,
      triggerSource: "cron",
    });
    return {
      triggered: true,
      reason: result.message,
      result,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Auto-dispatch catch-up failed.";
    await updateDoc("payslipDispatchRuns", runDocId, {
      inProgress: false,
      lastRunAt: new Date().toISOString(),
      message: errMsg,
    });
    return { triggered: false, reason: errMsg };
  }
}

/**
 * Legacy-compatible entrypoint invoked by initializeApp / cron route.
 */
export async function runPayrollGeneration(): Promise<DispatchPayslipsResult> {
  return runMonthlyPayslipAutoDispatch({ triggerSource: "cron" });
}

/**
 * Start the payroll & payslip auto-email scheduler (idempotent across hot reloads).
 */
export function startPayrollScheduler(): boolean {
  try {
    if (process.env.VERCEL) {
      console.log("[Payroll Scheduler] Vercel serverless runtime detected — delegating schedules to vercel.json Crons");
      return false;
    }

    const config = getSchedulerConfig();

    if (!config.enabled) {
      console.log("[Payroll Scheduler] Scheduler is disabled (PAYROLL_SCHEDULER_ENABLED=false)");
      return false;
    }

    if (getScheduledJob()) {
      return true;
    }

    console.log(
      `[Payroll Scheduler] Starting monthly auto-payslip scheduler (${config.cronExpression}, tz=${config.timezone}). Next run: ${getNextAutoPayslipScheduleLabel()}`
    );

    const job = cron.schedule(
      config.cronExpression,
      async () => {
        console.log(`[Payroll Scheduler] Scheduled 5th-day 5 PM job triggered at ${new Date().toISOString()}`);
        try {
          await runMonthlyPayslipAutoDispatch({ triggerSource: "cron" });
        } catch (err) {
          console.error("[Payroll Scheduler] Scheduled auto-dispatch failed:", err);
        }
      },
      {
        scheduled: true,
        timezone: config.timezone,
      }
    );

    setScheduledJob(job);

    if (!getHolidayReminderJob()) {
      const holidayCron =
        process.env.HOLIDAY_REMINDER_CRON_EXPRESSION?.trim() ||
        HOLIDAY_REMINDER_CRON_EXPRESSION;
      const holidayTz =
        process.env.HOLIDAY_REMINDER_TIMEZONE?.trim() || HOLIDAY_REMINDER_TIMEZONE;
      const reminderJob = cron.schedule(
        holidayCron,
        async () => {
          try {
            const movedCount = await syncScheduledResignations({ force: true });
            if (movedCount > 0) {
              console.log(`[Resignation Auto-Scheduler] Moved ${movedCount} approved resignation(s) to Ex-Employees`);
            }
            const res = await runTomorrowHolidayReminderCheck({ triggerSource: "cron" });
            console.log("[Holiday Reminder Scheduler] Daily check:", res.message);
          } catch (err) {
            console.error("[Holiday Reminder Scheduler] Daily check failed:", err);
          }
        },
        {
          scheduled: true,
          timezone: holidayTz,
        }
      );
      setHolidayReminderJob(reminderJob);
      console.log(
        `[Holiday Reminder Scheduler] Started daily tomorrow-holiday reminder check (${holidayCron}, tz=${holidayTz})`
      );
    }

    console.log("[Payroll Scheduler] Scheduler started successfully");

    // Catch up cleanly if server started/restarted after 5:00 PM IST on >= 5th of month or holiday eve
    const catchupTimer = setTimeout(() => {
      void Promise.all([
        ensureDueMonthlyPayslipAutoDispatch(),
        ensureDueTomorrowHolidayReminder(),
      ]).catch((err) => {
        console.warn("[Payroll Scheduler] Startup catch-up warning:", err);
      });
    }, 3000);
    if (typeof catchupTimer.unref === "function") {
      catchupTimer.unref();
    }

    // Periodic safety sweep every 15 minutes so local sleep/hibernate recovery never misses 5 PM
    const keepaliveInterval = setInterval(() => {
      void Promise.all([
        ensureDueMonthlyPayslipAutoDispatch(),
        ensureDueTomorrowHolidayReminder(),
      ]).catch((err) => {
        console.warn("[Payroll Scheduler] Periodic sweep warning:", err);
      });
    }, 15 * 60_000);
    if (typeof keepaliveInterval.unref === "function") {
      keepaliveInterval.unref();
    }

    return true;
  } catch (error) {
    console.error("[Payroll Scheduler] Failed to start scheduler:", error);
    return false;
  }
}

/**
 * Stop the payroll scheduler
 */
export function stopPayrollScheduler(): void {
  const job = getScheduledJob();
  if (job) {
    job.stop();
    job.destroy();
    setScheduledJob(null);
    console.log("[Payroll Scheduler] Scheduler stopped");
  }
  const holidayJob = getHolidayReminderJob();
  if (holidayJob) {
    holidayJob.stop();
    holidayJob.destroy();
    setHolidayReminderJob(null);
    console.log("[Holiday Reminder Scheduler] Scheduler stopped");
  }
}

/**
 * Check if scheduler is running
 */
export function isSchedulerRunning(): boolean {
  return getScheduledJob() !== null;
}

/**
 * Manually trigger payroll generation + payslip email dispatch for a specific month/year.
 */
export async function manuallyTriggerPayrollGeneration(
  year: number,
  month: number,
  force = false
): Promise<DispatchPayslipsResult> {
  return runMonthlyPayslipAutoDispatch({
    year,
    month,
    force,
    triggerSource: "manual",
  });
}

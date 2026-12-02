/**
 * lib/initializeApp.ts
 * Initialize app services on startup
 * This should be called once from the root layout or a startup route
 */

import { startPayrollScheduler, isSchedulerRunning } from "@/lib/payrollScheduler";

let initialized = false;

/**
 * Initialize application services
 * Safe to call multiple times - will only initialize once
 */
export async function initializeApp(): Promise<void> {
  if (initialized) {
    console.log("[App Init] Services already initialized");
    return;
  }

  try {
    console.log("[App Init] Starting application initialization...");

    // Start payroll scheduler
    const schedulerStarted = startPayrollScheduler();
    if (schedulerStarted) {
      console.log("[App Init] ✓ Payroll scheduler started");
    } else {
      console.log("[App Init] ⚠ Payroll scheduler is disabled or failed to start");
    }

    console.log("[App Init] Application initialization completed");
    initialized = true;
  } catch (error) {
    console.error("[App Init] Error during initialization:", error);
    // Don't fail the app startup - services are optional enhancements
  }
}

/**
 * Get initialization status
 */
export function isAppInitialized(): boolean {
  return initialized;
}

/**
 * Get app services status
 */
export function getAppStatus(): {
  initialized: boolean;
  schedulerRunning: boolean;
} {
  return {
    initialized,
    schedulerRunning: isSchedulerRunning(),
  };
}

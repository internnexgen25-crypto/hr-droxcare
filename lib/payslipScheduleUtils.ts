/**
 * lib/payslipScheduleUtils.ts
 * Pure date and cron schedule utilities for automatic monthly payslip emails.
 * Runs at 5:00 PM (17:00 IST) on the 5th day of every month.
 */

export const AUTO_PAYSLIP_CRON_EXPRESSION = "0 17 5 * *";
export const AUTO_PAYSLIP_VERCEL_CRON_UTC = "30 11 5 * *";
export const AUTO_PAYSLIP_TIMEZONE = "Asia/Kolkata";
export const AUTO_PAYSLIP_DAY_OF_MONTH = 5;
export const AUTO_PAYSLIP_HOUR = 17;
export const AUTO_PAYSLIP_MINUTE = 0;

export const SHORT_MONTH_NAMES = [
  "",
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export interface PayslipTargetMonth {
  year: number;
  month: number; // 1-12
  monthLabel: string; // e.g. "Nov 2026"
  monthKey: string; // e.g. "2026-11"
}

/**
 * Format year and 1-based month into the codebase's standard monthLabel ("Nov 2026").
 */
export function formatPayslipMonthLabel(year: number, month: number): string {
  const shortMonth = SHORT_MONTH_NAMES[month];
  if (!shortMonth) {
    throw new Error(`Invalid month number: ${month}`);
  }
  return `${shortMonth} ${year}`;
}

/**
 * Format year and 1-based month into a sortable YYYY-MM key ("2026-11").
 */
export function formatPayslipMonthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

/**
 * Extract the calendar year and 1-based month in the given IANA timezone.
 */
function getZonedYearMonth(
  date: Date,
  timeZone: string = AUTO_PAYSLIP_TIMEZONE
): { year: number; month: number; day: number } {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
    }).formatToParts(date);

    const year = Number(parts.find((p) => p.type === "year")?.value);
    const month = Number(parts.find((p) => p.type === "month")?.value);
    const day = Number(parts.find((p) => p.type === "day")?.value);
    if (Number.isFinite(year) && Number.isFinite(month) && Number.isFinite(day)) {
      return { year, month, day };
    }
  } catch {
    // Fallback to local clock if timezone formatting fails
  }

  return {
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
  };
}

/**
 * Resolve the previous calendar month for scheduled 5th-day monthly payslip delivery.
 * Example: on 2026-12-05 -> returns November 2026 ("Nov 2026").
 * On 2027-01-05 -> rolls back to December 2026 ("Dec 2026").
 */
export function getPreviousPayrollMonth(
  referenceDate: Date = new Date(),
  timeZone: string = AUTO_PAYSLIP_TIMEZONE
): PayslipTargetMonth {
  const zoned = getZonedYearMonth(referenceDate, timeZone);
  let year = zoned.year;
  let month = zoned.month - 1;

  if (month < 1) {
    month = 12;
    year -= 1;
  }

  return {
    year,
    month,
    monthLabel: formatPayslipMonthLabel(year, month),
    monthKey: formatPayslipMonthKey(year, month),
  };
}

/**
 * Describe the next 5th-day 5:00 PM schedule date relative to referenceDate (in IST).
 */
export function getNextAutoPayslipScheduleLabel(referenceDate: Date = new Date()): string {
  const zoned = getZonedYearMonth(referenceDate, AUTO_PAYSLIP_TIMEZONE);
  const hourMinute = new Intl.DateTimeFormat("en-US", {
    timeZone: AUTO_PAYSLIP_TIMEZONE,
    hour: "numeric",
    minute: "numeric",
    hour12: false,
  }).formatToParts(referenceDate);

  const hour = Number(hourMinute.find((p) => p.type === "hour")?.value ?? 0);
  const minute = Number(hourMinute.find((p) => p.type === "minute")?.value ?? 0);

  const isPastScheduledSlotThisMonth =
    zoned.day > AUTO_PAYSLIP_DAY_OF_MONTH ||
    (zoned.day === AUTO_PAYSLIP_DAY_OF_MONTH &&
      (hour > AUTO_PAYSLIP_HOUR || (hour === AUTO_PAYSLIP_HOUR && minute >= AUTO_PAYSLIP_MINUTE)));

  let targetYear = zoned.year;
  let targetMonth = zoned.month + (isPastScheduledSlotThisMonth ? 1 : 0);
  if (targetMonth > 12) {
    targetMonth = 1;
    targetYear += 1;
  }

  return `${AUTO_PAYSLIP_DAY_OF_MONTH} ${SHORT_MONTH_NAMES[targetMonth]} ${targetYear} at 5:00 PM IST`;
}

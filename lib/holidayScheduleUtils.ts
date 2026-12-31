/**
 * lib/holidayScheduleUtils.ts
 * Pure utilities for formatting holiday dates and detecting tomorrow's holiday
 * across companyHolidays, configured bankHolidays, and fixed national holidays.
 */

import { FIXED_BANK_HOLIDAYS } from "@/lib/bankHolidays";
import type { Policies } from "@/lib/types";

export const HOLIDAY_REMINDER_CRON_EXPRESSION = "0 17 * * *";
export const HOLIDAY_REMINDER_VERCEL_CRON_UTC = "30 11 * * *";
export const HOLIDAY_REMINDER_TIMEZONE = "Asia/Kolkata";
export const HOLIDAY_REMINDER_HOUR = 17;
export const HOLIDAY_REMINDER_MINUTE = 0;

/**
 * Return true once today's 5:00 PM IST (17:00) holiday-reminder window has arrived.
 */
export function isHolidayReminderWindowReached(
  referenceDate: Date = new Date(),
  timeZone: string = HOLIDAY_REMINDER_TIMEZONE
): boolean {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "numeric",
      minute: "numeric",
      hour12: false,
    }).formatToParts(referenceDate);
    const rawHour = Number(parts.find((p) => p.type === "hour")?.value);
    const minute = Number(parts.find((p) => p.type === "minute")?.value);
    const hour = rawHour === 24 ? 0 : rawHour;
    if (Number.isFinite(hour) && Number.isFinite(minute)) {
      return hour > HOLIDAY_REMINDER_HOUR || (hour === HOLIDAY_REMINDER_HOUR && minute >= HOLIDAY_REMINDER_MINUTE);
    }
  } catch {
    // Fallback below
  }
  const h = referenceDate.getHours();
  const m = referenceDate.getMinutes();
  return h > HOLIDAY_REMINDER_HOUR || (h === HOLIDAY_REMINDER_HOUR && m >= HOLIDAY_REMINDER_MINUTE);
}

export function formatHolidayDateDisplay(dateStr: string): string {
  const d = new Date(`${String(dateStr).trim().slice(0, 10)}T00:00:00`);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString("en-IN", {
    weekday: "long",
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

/**
 * Compute tomorrow's YYYY-MM-DD calendar date in the given IANA timezone.
 */
export function getTomorrowDateStr(
  referenceDate: Date = new Date(),
  timeZone: string = HOLIDAY_REMINDER_TIMEZONE
): string {
  const zonedNowParts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(referenceDate);

  const year = Number(zonedNowParts.find((p) => p.type === "year")?.value ?? referenceDate.getFullYear());
  const month = Number(zonedNowParts.find((p) => p.type === "month")?.value ?? referenceDate.getMonth() + 1);
  const day = Number(zonedNowParts.find((p) => p.type === "day")?.value ?? referenceDate.getDate());

  const tomorrowUtc = new Date(Date.UTC(year, month - 1, day + 1));
  const ty = tomorrowUtc.getUTCFullYear();
  const tm = String(tomorrowUtc.getUTCMonth() + 1).padStart(2, "0");
  const td = String(tomorrowUtc.getUTCDate()).padStart(2, "0");
  return `${ty}-${tm}-${td}`;
}

export interface DetectedHolidayInfo {
  dateStr: string;
  formattedDate: string;
  holidayKind: "Company Holiday" | "Bank Holiday";
  holidayTitle?: string;
}

/**
 * Check whether `dateStr` (YYYY-MM-DD) is a declared Company Holiday or non-Sunday Bank Holiday.
 */
export function findHolidayOnDate(
  dateStr: string,
  policies?: Pick<Policies, "bankHolidays" | "companyHolidays" | "companyHolidayTitles"> | null
): DetectedHolidayInfo | null {
  const cleanDate = String(dateStr || "").trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) return null;

  const [y, m, d] = cleanDate.split("-").map(Number);
  const fixedBank = FIXED_BANK_HOLIDAYS.find((h) => h.month === m && h.day === d);
  const bankSet = new Set(policies?.bankHolidays ?? []);
  const companySet = new Set(policies?.companyHolidays ?? []);

  if (companySet.has(cleanDate)) {
    return {
      dateStr: cleanDate,
      formattedDate: formatHolidayDateDisplay(cleanDate),
      holidayKind: "Company Holiday",
      holidayTitle: policies?.companyHolidayTitles?.[cleanDate] || fixedBank?.name,
    };
  }

  if (bankSet.has(cleanDate) || fixedBank) {
    return {
      dateStr: cleanDate,
      formattedDate: formatHolidayDateDisplay(cleanDate),
      holidayKind: "Bank Holiday",
      holidayTitle: fixedBank?.name,
    };
  }

  return null;
}

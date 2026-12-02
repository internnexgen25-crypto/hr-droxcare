// Fixed Indian national/bank holidays (month is 1-indexed, apply every year)
export const FIXED_BANK_HOLIDAYS: Array<{ month: number; day: number; name: string }> = [
  { month: 1,  day: 1,  name: "New Year's Day" },
  { month: 1,  day: 26, name: "Republic Day" },
  { month: 4,  day: 14, name: "Dr. Ambedkar Jayanti" },
  { month: 5,  day: 1,  name: "Labour Day" },
  { month: 8,  day: 15, name: "Independence Day" },
  { month: 10, day: 2,  name: "Gandhi Jayanti" },
  { month: 12, day: 25, name: "Christmas Day" },
];

function parseCalendarDate(dateStr: string): Date {
  const trimmed = String(dateStr || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return new Date(`${trimmed}T00:00:00`);
  }
  return new Date(trimmed);
}

/**
 * Returns true if the given date string (YYYY-MM-DD) is a predefined
 * bank holiday — i.e. a Sunday or a fixed national holiday.
 */
export function isPredefinedBankHoliday(dateStr: string): boolean {
  const d = parseCalendarDate(dateStr);
  if (isNaN(d.getTime())) return false;
  if (d.getDay() === 0) return true; // Sunday
  return FIXED_BANK_HOLIDAYS.some(
    (h) => h.month === d.getMonth() + 1 && h.day === d.getDate()
  );
}

/**
 * Returns the name of the predefined bank holiday for a given date, or null
 * if it is not a predefined holiday.
 */
export function getPredefinedHolidayName(year: number, month: number, day: number): string | null {
  const d = new Date(year, month, day);
  if (d.getDay() === 0) return "Sunday";
  const fixed = FIXED_BANK_HOLIDAYS.find(
    (h) => h.month === month + 1 && h.day === day
  );
  return fixed ? fixed.name : null;
}

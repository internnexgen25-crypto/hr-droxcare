/**
 * Shared client- and server-safe helpers for employee resignation dates & formatting.
 */

/** Return YYYY-MM-DD in Asia/Kolkata timezone. */
export function getTodayIstDateStr(now: Date = new Date()): string {
  const istMs = now.getTime() + 330 * 60 * 1000;
  const ist = new Date(istMs);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, "0");
  const d = String(ist.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatYmd(year: number, monthIndex0: number, day: number): string {
  const dt = new Date(Date.UTC(year, monthIndex0, day));
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Compute default dates when an admin approves a resignation:
 * - "after_next_month" (default): employee works through the end of next month,
 *   then automatically becomes Ex-Employee on the 1st of the month after next.
 *   Example: approved in Dec 2026 -> lastWorkingDate = 2027-01-31, exEmployeeEffectiveDate = 2027-02-01.
 * - "next_month": employee works through current month,
 *   then automatically becomes Ex-Employee on the 1st of next month.
 *   Example: approved in Dec 2026 -> lastWorkingDate = 2026-12-31, exEmployeeEffectiveDate = 2027-01-01.
 */
export function computeDefaultResignationTransition(
  referenceDate: Date = new Date(),
  mode: "after_next_month" | "next_month" = "after_next_month"
): {
  lastWorkingDate: string;
  exEmployeeEffectiveDate: string;
} {
  const todayIst = getTodayIstDateStr(referenceDate);
  const [yStr, mStr] = todayIst.split("-");
  const year = Number(yStr);
  const monthIdx = Number(mStr) - 1; // 0-based
  const monthOffset = mode === "next_month" ? 1 : 2;
  // Last working day is day 0 of (monthIdx + monthOffset), transition date is day 1 of (monthIdx + monthOffset)
  const lastWorkingDate = formatYmd(year, monthIdx + monthOffset, 0);
  const exEmployeeEffectiveDate = formatYmd(year, monthIdx + monthOffset, 1);
  return { lastWorkingDate, exEmployeeEffectiveDate };
}

/** Derive default last working day (day before effective date) for any YYYY-MM-DD effective date. */
export function previousDayYmd(effectiveDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) return effectiveDate;
  const [y, m, d] = effectiveDate.split("-").map(Number);
  return formatYmd(y, m - 1, d - 1);
}

/** Format YYYY-MM-DD neatly for emails & UI (e.g., "01 Feb 2027"). */
export function formatResignationDateDisplay(dateStr?: string): string {
  if (!dateStr) return "—";
  const match = String(dateStr).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return dateStr;
  const dt = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return dt.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * Client- and server-safe helpers for determining whether an Ex-Employee
 * should be excluded from a given payroll/attendance month.
 */

export function hasEmployeeLeftBeforeMonth(
  user: { isExEmployee?: boolean; exEmployeeAt?: string } | null | undefined,
  monthLabel: string
): boolean {
  if (!user?.isExEmployee) return false;
  if (!user.exEmployeeAt) return true;
  const exitDate = new Date(
    /^\d{4}-\d{2}-\d{2}/.test(user.exEmployeeAt)
      ? `${user.exEmployeeAt.slice(0, 10)}T00:00:00`
      : user.exEmployeeAt
  );
  const monthDate = new Date(`01 ${String(monthLabel || "").trim()}`);
  if (Number.isNaN(exitDate.getTime()) || Number.isNaN(monthDate.getTime())) return true;
  const exitKey = exitDate.getFullYear() * 12 + exitDate.getMonth();
  const monthKey = monthDate.getFullYear() * 12 + monthDate.getMonth();
  // When effective/exit date is the 1st of a month (e.g. "ex-employee from Nov" -> 2026-11-01),
  // exclude that month onward; otherwise exclude months strictly after the exit month.
  return exitDate.getDate() === 1 ? monthKey >= exitKey : monthKey > exitKey;
}

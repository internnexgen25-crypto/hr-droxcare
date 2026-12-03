/**
 * Helpers for Admin Payslips adjustments (Increment / Decrement / Deduction / Reimbursement)
 * supporting both percentage (%) and fixed rupee amount (₹).
 */

export type AdjustmentDirection = "increment" | "decrement";
export type AdjustmentMode = "percent" | "amount";

export function computeAdjustedSalaryPackage(params: {
  currentTotal: number;
  direction: AdjustmentDirection;
  mode: AdjustmentMode;
  value: number;
}): { newTotal: number; delta: number; effectivePercent: number } {
  const currentTotal = Math.max(0, Number(params.currentTotal) || 0);
  const rawVal = Math.max(0, Number(params.value) || 0);
  const sign = params.direction === "decrement" ? -1 : 1;

  if (rawVal <= 0 || currentTotal <= 0) {
    return { newTotal: currentTotal, delta: 0, effectivePercent: 0 };
  }

  const rawDelta =
    params.mode === "percent"
      ? Math.round(currentTotal * (rawVal / 100))
      : Math.round(rawVal);

  const signedDelta = sign * rawDelta;
  const newTotal = Math.max(0, currentTotal + signedDelta);
  const actualDelta = newTotal - currentTotal;
  const effectivePercent =
    currentTotal > 0 ? Math.round((actualDelta / currentTotal) * 1000) / 10 : 0;

  return { newTotal, delta: actualDelta, effectivePercent };
}

export function computePercentageOrFixedAmount(params: {
  baseAmount: number;
  mode: AdjustmentMode;
  value: number;
}): number {
  const base = Math.max(0, Number(params.baseAmount) || 0);
  const val = Math.max(0, Number(params.value) || 0);
  if (val <= 0) return 0;
  if (params.mode === "percent") {
    return Math.round(base * (val / 100));
  }
  return Math.round(val);
}

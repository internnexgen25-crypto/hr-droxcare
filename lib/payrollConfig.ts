export type PayrollConfig = {
  hraRate: number;
  daRate: number;
  allowanceRate: number;
  pfRate: number;
  taxRate: number;
};

export const DEFAULT_PAYROLL_CONFIG: PayrollConfig = {
  hraRate: 0.2,
  daRate: 0.1,
  allowanceRate: 0.0,
  pfRate: 0.12,
  taxRate: 0.0,
};

function clampRate(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

export function normalizePayrollConfig(
  input?: Partial<PayrollConfig>
): PayrollConfig {
  return {
    hraRate: clampRate(input?.hraRate ?? DEFAULT_PAYROLL_CONFIG.hraRate, DEFAULT_PAYROLL_CONFIG.hraRate),
    daRate: clampRate(input?.daRate ?? DEFAULT_PAYROLL_CONFIG.daRate, DEFAULT_PAYROLL_CONFIG.daRate),
    allowanceRate: clampRate(input?.allowanceRate ?? DEFAULT_PAYROLL_CONFIG.allowanceRate, DEFAULT_PAYROLL_CONFIG.allowanceRate),
    pfRate: clampRate(input?.pfRate ?? DEFAULT_PAYROLL_CONFIG.pfRate, DEFAULT_PAYROLL_CONFIG.pfRate),
    taxRate: clampRate(input?.taxRate ?? DEFAULT_PAYROLL_CONFIG.taxRate, DEFAULT_PAYROLL_CONFIG.taxRate),
  };
}

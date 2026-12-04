import type { PayslipRecord } from "@/lib/payroll";
import type { PayslipInput } from "@/lib/payslipGenerator";

type ReimbursementEntry = { amount: number; reason: string };

function sumReimbursements(
  reimbursements: unknown
): { telephone: number; incentive: number; other: number } {
  const list: ReimbursementEntry[] = Array.isArray(reimbursements)
    ? (reimbursements as ReimbursementEntry[])
    : [];

  let telephone = 0;
  let incentive = 0;
  let other = 0;

  for (const item of list) {
    const amount = Number((item as any)?.amount ?? 0);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const reason = String((item as any)?.reason ?? "").trim().toLowerCase();
    if (reason.includes("telephone")) telephone += amount;
    else if (reason.includes("incentive")) incentive += amount;
    else other += amount;
  }

  return { telephone, incentive, other };
}

export function mapPayslipRecordToPdfInput(record: PayslipRecord): PayslipInput {
  const totalWorkingDays = record.attendance?.totalWorkingDays ?? 0;
  const presentDays = record.attendance?.presentDays ?? 0;
  const leaveDays = record.attendance?.leaveDays ?? 0;
  const absentDays = record.attendance?.absentDays ?? 0;

  const reimb = sumReimbursements((record as any)?.overrides?.reimbursements);

  const basicMaster = Math.round(record.master?.basic ?? record.earnings?.basic ?? 0);
  const hraMaster = Math.round(record.master?.hra ?? 0);
  const otherMasterBase = Math.round(record.master?.other ?? 0);
  const otherMaster = otherMasterBase + reimb.other;

  const basicActual = Math.round(record.earnings?.earnedSalary ?? record.earnings?.basic ?? 0);
  const hraActual = Math.round(record.earnings?.hra ?? 0);
  const otherActualBase = Math.round(
    typeof (record as any)?.overrides?.other === "number"
      ? (record as any).overrides.other
      : (record.earnings?.otherAllowances ?? 0)
  );
  const otherActual = otherActualBase + reimb.other;

  const telephoneM = Math.round(reimb.telephone);
  const telephoneA = Math.round(reimb.telephone);
  const incentiveM = Math.round(reimb.incentive);
  const incentiveA = Math.round(reimb.incentive);

  const grossMaster = basicMaster + hraMaster + otherMaster + telephoneM + incentiveM;
  const grossActual = basicActual + hraActual + otherActual + telephoneA + incentiveA;

  const pf = Math.round(record.deductions?.pf ?? 0);
  const pt = Math.round(record.deductions?.tax ?? 0);
  const otherDeductions = Math.round(
    (record.deductions?.otherDeductions ?? 0) + (record.deductions?.absentDeduction ?? 0)
  );
  const totalDeduction = Math.round(record.deductions?.totalDeductions ?? (pf + pt + otherDeductions));
  const netTotal = Math.max(0, Math.round(record.netSalary ?? (grossActual - totalDeduction)));

  return {
    employeeName: record.employeeName || "0",
    employeeId: record.employeeCode || record.employeeId || "0",
    monthLabel: record.monthLabel,
    department: record.department || "0",
    designation: record.designation || "0",
    doj: record.doj || "0",
    bankAccount: record.bankAccount || "0",
    ifscCode: record.ifscCode || "0",
    monthDays: totalWorkingDays,
    lopDays: absentDays,
    empDays: presentDays + leaveDays,
    basicM: basicMaster,
    hraM: hraMaster,
    otherAllowancesM: otherMaster,
    telephoneExpensesM: telephoneM,
    incentiveM,
    totalGrossSalaryM: grossMaster,
    basicA: basicActual,
    hraA: hraActual,
    otherAllowancesA: otherActual,
    telephoneExpensesA: telephoneA,
    incentiveA,
    foodAllowancesA: 0,
    grossA: grossActual,
    pf,
    esi: 0,
    pt,
    otherDeductions,
    totalDeduction,
    netTotal,
    isDirect: record.isDirect,
    isIntern: Boolean(record.isIntern || record.employmentType === "intern"),
    deductionReasons: record.deductionsList?.map(d => d.reason),
  };
}

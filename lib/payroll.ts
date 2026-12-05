import { deleteDoc, getCollection, getDoc, updateDoc } from "@/lib/localdb";
import { computeCountsFromDaily } from "@/lib/attendanceCount";
import type { AttendanceDayEntry } from "@/types/attendance";
import { normalizePayrollConfig, type PayrollConfig } from "@/lib/payrollConfig";
import { hasEmployeeLeftBeforeMonth } from "@/lib/exEmployeeUtils";
import {
  DIRECT_PAYSLIP_EMPLOYEES,
  HARDCODED_SALARY_CONFIG,
  fuzzySalaryNameMatch,
  normalizeSalaryName,
  resolveSalaryConfig,
  type MasterSalaryConfig,
  type PayrollUser,
} from "@/lib/salaryBreakdown";

export {
  DIRECT_PAYSLIP_EMPLOYEES,
  HARDCODED_SALARY_CONFIG,
  hasEmployeeLeftBeforeMonth,
  resolveSalaryConfig,
  type MasterSalaryConfig,
  type PayrollUser,
};

export type AttendanceSummary = {
  totalWorkingDays: number;
  presentDays: number;
  absentDays: number;
  leaveDays: number;
};

export type PayslipCalculations = {
  perDaySalary: number;
  earnedSalary: number;
  hra: number;
  da: number;
  otherAllowances: number;
  grossSalary: number;
  absentDeduction: number;
  pf: number;
  tax: number;
  otherDeductions: number;
  totalDeductions: number;
  netSalary: number;
};

export type PayslipRecord = {
  id: string;
  monthLabel: string;
  generatedAt: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  department: string;
  designation: string;
  doj: string;
  bankAccount: string;
  ifscCode: string;
  basicSalary: number;
  attendance: AttendanceSummary;
  earnings: {
    basic: number;
    earnedSalary: number;
    hra: number;
    da: number;
    otherAllowances: number;
    grossSalary: number;
  };
  deductions: {
    absentDeduction: number;
    pf: number;
    tax: number;
    otherDeductions: number;
    totalDeductions: number;
  };
  deductionsList?: { amount: number; reason: string }[];
  netSalary: number;
  warnings: string[];
  isDirect?: boolean;
  isIntern?: boolean;
  employmentType?: "employee" | "intern";
  master?: {
    basic: number;
    hra: number;
    other: number;
    total: number;
  };
  overrides?: {
    basic: number;
    hra: number;
    other: number;
    pt: number;
    otherDeductions: number;
    absentDeduction: number;
    reimbursements?: { amount: number; reason: string }[];
  };
  status?: "generated" | "missing_employee" | string;
};

export type PayslipMonthGroup = {
  id: string;
  monthLabel: string;
  generatedAt: string;
  count: number;
  records: PayslipRecord[];
};

export type PayrollAttendanceRecord = {
  employeeCode: string;
  employeeName: string;
  present: number;
  absent: number;
  leaves: number;
};

function normalize(value: string): string {
  return normalizeSalaryName(value);
}

function fuzzyMatch(name1: string, name2: string): boolean {
  return fuzzySalaryNameMatch(name1, name2);
}

export function sanitizeDocId(value: string): string {
  return value.trim().replace(/[^a-zA-Z0-9_-]+/g, "-");
}

export function getPayslipDocId(monthLabel: string, employeeId: string): string {
  return `${sanitizeDocId(monthLabel)}__${sanitizeDocId(employeeId)}`;
}

function getDaysInMonth(monthLabel: string): number {
  const d = new Date("01 " + monthLabel);
  if (isNaN(d.getTime())) return 31;
  return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
}

export function calculatePayslip(
  input: {
    monthLabel: string;
    employeeId: string;
    employeeCode: string;
    employeeName: string;
    department?: string;
    designation?: string;
    doj?: string;
    bankAccount?: string;
    ifscCode?: string;
    masterSalary: MasterSalaryConfig;
    attendance: AttendanceSummary;
    overrides?: any;
  },
  config?: Partial<PayrollConfig>
): PayslipRecord {
  const daysInMonth = getDaysInMonth(input.monthLabel);
  const rawTotalWorkingDays = Math.max(0, Number(input.attendance.totalWorkingDays ?? 0));
  const rawPresentDays = Math.max(0, Number(input.attendance.presentDays ?? 0));
  const rawAbsentDays = Math.max(0, Number(input.attendance.absentDays ?? 0));
  const rawLeaveDays = Math.max(0, Number(input.attendance.leaveDays ?? 0));

  // Cap: present + absent + leaves must not exceed actual days in the month
  const rawSum = rawPresentDays + rawAbsentDays + rawLeaveDays;
  let cappedPresent = rawPresentDays;
  let cappedAbsent = rawAbsentDays;
  const cappedLeaves = rawLeaveDays;
  if (rawSum > daysInMonth) {
    const excess = rawSum - daysInMonth;
    const absentReduction = Math.min(cappedAbsent, excess);
    cappedAbsent = Math.max(0, cappedAbsent - absentReduction);
    const remaining = excess - absentReduction;
    cappedPresent = Math.max(0, cappedPresent - remaining);
  }
  const totalWorkingDays = Math.min(Math.max(rawTotalWorkingDays, cappedPresent + cappedAbsent + cappedLeaves), daysInMonth);
  const presentDays = cappedPresent;
  const absentDays = cappedAbsent;
  const leaveDays = cappedLeaves;

  const isIntern = input.masterSalary.employmentType === "intern";
  const isDirect = !isIntern && DIRECT_PAYSLIP_EMPLOYEES.some(name => fuzzyMatch(name, input.employeeName));

  // ─── MASTER VALUES ──────────────────────────────────────────────────────────
  const basicM = Math.max(0, Number(input.masterSalary.basic ?? 0));
  const hraM = isIntern ? 0 : Math.max(0, Number(input.masterSalary.hra ?? 0));
  const otherM = isIntern ? 0 : Math.max(0, Number(input.masterSalary.other ?? 0));

  // ─── ACTUAL CALCULATION (Excel Formula: ROUND(Master * WorkDays / MonthDays, 0)) ───
  let workRatio = 0;
  if (presentDays === 0 && leaveDays === 0) {
    workRatio = 0;
  } else if (presentDays === 0 && leaveDays > 0 && absentDays === 0) {
    // Leave-only synthetic month without uploaded attendance sheet: prorate against full calendar month
    workRatio = daysInMonth > 0 ? Math.min(1, leaveDays / daysInMonth) : 0;
  } else {
    const denominator = totalWorkingDays > 0 ? totalWorkingDays : daysInMonth;
    workRatio = denominator > 0 ? Math.min(1, (presentDays + leaveDays) / denominator) : 0;
  }

  const o = input.overrides;
  const basicA = o ? Math.round(Number(o.basic ?? 0)) : (isDirect ? basicM : Math.round(basicM * workRatio));
  const hraA = o ? Math.round(Number(o.hra ?? 0)) : (isDirect || isIntern ? 0 : Math.round(hraM * workRatio));
  const otherA = o ? Math.round(Number(o.other ?? 0)) : (isDirect || isIntern ? 0 : Math.round(otherM * workRatio));

  const earnedSalary = basicA;
  const grossSalary = isDirect || isIntern ? basicA : (basicA + hraA + otherA);

  // ─── DEDUCTIONS (Excel Pattern: PT is 300 in Feb, 200 otherwise for active salaried employees with earned pay; PT=0 for interns) ───
  // Note: Absent days (LOP) are already deducted via `workRatio` proration of Actual Earnings above,
  // so `absentDeduction` is 0 unless explicitly set via manual payslip overrides.
  const isFeb = input.monthLabel.toLowerCase().includes("feb");
  let pt = 0;
  if (!isDirect && !isIntern && basicM >= 7500 && grossSalary > 0) {
    pt = isFeb ? 300 : 200;
  }

  const absentDeduction = o ? Math.max(0, Math.round(Number(o.absentDeduction ?? 0))) : 0;
  const pf = 0;
  const tax = o ? Math.max(0, Math.round(Number(o.pt ?? 0))) : pt;
  const otherDeductions = o ? Math.max(0, Math.round(Number(o.otherDeductions ?? 0))) : 0;

  const manualDeductions = Math.round(
    input.masterSalary.deductions?.reduce((sum, d) => sum + (Number(d.amount) || 0), 0) ?? 0
  );

  const totalDeductions = absentDeduction + pf + tax + otherDeductions + manualDeductions;
  const netSalary = Math.max(0, Math.round(grossSalary - totalDeductions));

  const warnings: string[] = [];
  if (totalWorkingDays <= 0 && !isDirect) warnings.push("Total working days were missing or zero.");
  if (basicM <= 0) warnings.push("Basic salary is missing or zero.");

  return {
    id: getPayslipDocId(input.monthLabel, input.employeeId),
    monthLabel: input.monthLabel,
    generatedAt: new Date().toISOString(),
    employeeId: input.employeeId,
    employeeCode: input.employeeCode,
    employeeName: input.employeeName,
    department: input.department ?? "—",
    designation: input.designation ?? "—",
    doj: input.doj ?? "—",
    bankAccount: input.bankAccount || "—",
    ifscCode: input.ifscCode || "—",
    basicSalary: basicM,
    attendance: {
      totalWorkingDays,
      presentDays,
      absentDays,
      leaveDays,
    },
    earnings: {
      basic: basicM,
      earnedSalary,
      hra: hraA,
      da: 0,
      otherAllowances: otherA,
      grossSalary,
    },
    deductions: {
      absentDeduction,
      pf,
      tax,
      otherDeductions: otherDeductions + manualDeductions,
      totalDeductions,
    },
    deductionsList: input.masterSalary.deductions ?? [],
    netSalary,
    status: warnings.length > 0 ? "missing_employee" : "generated",
    warnings,
    isDirect,
    isIntern,
    employmentType: isIntern ? "intern" : "employee",
    master: {
      basic: basicM,
      hra: isDirect || isIntern ? 0 : hraM,
      other: isDirect || isIntern ? 0 : otherM,
      total: isDirect || isIntern ? basicM : (basicM + hraM + otherM),
    },
  };
}

export function getEmployeeNameKey(value: string): string {
  return normalize(value);
}

export function matchPayrollUser(attendanceRecord: PayrollAttendanceRecord, users: PayrollUser[]): PayrollUser | null {
  const employeeCode = normalize(attendanceRecord.employeeCode);
  const employeeName = normalize(attendanceRecord.employeeName);
  const isGenericCode = !employeeCode || employeeCode === "—" || employeeCode === "-" || employeeCode === "null" || employeeCode === "undefined";
  return (
    (!isGenericCode ? users.find((user) => normalize(String(user.id ?? "")) === employeeCode) : null) ??
    (!isGenericCode ? users.find((user) => normalize(String(user.employeeCode ?? user.empCode ?? "")) === employeeCode) : null) ??
    users.find((user) => normalize(user.name ?? "") === employeeName) ??
    users.find((user) => fuzzyMatch(user.name ?? "", attendanceRecord.employeeName)) ??
    null
  );
}

export async function savePayslipsForMonth(
  monthLabel: string,
  attendanceRecords: PayrollAttendanceRecord[],
  users: PayrollUser[],
  config?: Partial<PayrollConfig>
): Promise<PayslipRecord[]> {
  const savedAt = new Date().toISOString();
  const generated: PayslipRecord[] = [];
  const processedUserIds = new Set<string>();
  const processedNames = new Set<string>();
  const savedIds = new Set<string>();
  const [existingMonthPayslips, overridesList] = await Promise.all([
    getCollection<PayslipRecord>("payslips").then((all) => all.filter((p) => p.monthLabel === monthLabel)),
    getCollection<any>("payslipOverrides"),
  ]);
  const overrideRecordIds = new Set(overridesList.map((o: any) => String(o.recordId ?? "")));

  for (const attendanceRecord of attendanceRecords) {
    const matchedUser = matchPayrollUser(attendanceRecord, users) as (PayrollUser & { isExEmployee?: boolean; exEmployeeAt?: string }) | null;
    if (hasEmployeeLeftBeforeMonth(matchedUser, monthLabel)) continue;
    if (matchedUser?.id) processedUserIds.add(matchedUser.id);
    processedNames.add(normalize(attendanceRecord.employeeName));
    const employeeId = matchedUser?.id ?? sanitizeDocId(attendanceRecord.employeeCode || attendanceRecord.employeeName);
    const canonicalDocId = getPayslipDocId(monthLabel, employeeId);
    const matchingOverride =
      overridesList.find((o: any) => o.recordId === canonicalDocId) ??
      overridesList.find(
        (o: any) =>
          o.monthLabel === monthLabel &&
          fuzzyMatch(String(o.employeeName ?? ""), attendanceRecord.employeeName)
      );
    const targetDocId = matchingOverride?.recordId ? String(matchingOverride.recordId) : canonicalDocId;
    const masterSalary = resolveSalaryConfig(matchedUser, attendanceRecord.employeeName, attendanceRecord.employeeCode);

    const recDaily = (attendanceRecord as { daily?: AttendanceDayEntry[] }).daily;
    const derivedAtt =
      Array.isArray(recDaily) && recDaily.length > 0
        ? computeCountsFromDaily({ daily: recDaily, monthLabel })
        : {
            present: attendanceRecord.present,
            absent: attendanceRecord.absent,
            leaves: attendanceRecord.leaves,
          };

    const record = calculatePayslip({
      monthLabel,
      employeeId,
      employeeCode: attendanceRecord.employeeCode || employeeId,
      employeeName: attendanceRecord.employeeName,
      department: masterSalary.department || matchedUser?.department,
      designation: masterSalary.designation || matchedUser?.designation,
      doj: masterSalary.doj || matchedUser?.doj,
      bankAccount: masterSalary.bankAccount || matchedUser?.bankAccount,
      ifscCode: masterSalary.ifscCode || matchedUser?.ifscCode,
      masterSalary,
      attendance: {
        totalWorkingDays: Math.max(0, derivedAtt.present + derivedAtt.absent + derivedAtt.leaves),
        presentDays: derivedAtt.present,
        absentDays: derivedAtt.absent,
        leaveDays: derivedAtt.leaves,
      },
    }, config);

    record.id = targetDocId;
    record.generatedAt = savedAt;
    if (matchedUser || masterSalary.basic > 0) {
      record.status = record.warnings.length > 0 ? record.status : "generated";
      record.warnings = record.warnings.filter((warning) => warning !== "Basic salary is missing or zero.");
    }

    generated.push(record);
    savedIds.add(record.id);
    await updateDoc("payslips", record.id, record as Record<string, unknown>);

    // Clean up stale legacy/duplicate docs for this same employee in the same month
    for (const oldDoc of existingMonthPayslips) {
      if (oldDoc.id === record.id || savedIds.has(oldDoc.id) || overrideRecordIds.has(oldDoc.id)) continue;
      const sameId = matchedUser?.id && oldDoc.employeeId === matchedUser.id;
      const sameName = fuzzyMatch(oldDoc.employeeName ?? "", attendanceRecord.employeeName);
      if (sameId || sameName) {
        await deleteDoc("payslips", oldDoc.id);
      }
    }
  }

  // Ensure fixed retainer (DIRECT_PAYSLIP_EMPLOYEES) staff receive payslips even if absent from biometric sheet
  const monthDate = new Date("01 " + monthLabel);
  const daysInMonth = !isNaN(monthDate.getTime())
    ? new Date(monthDate.getFullYear(), monthDate.getMonth() + 1, 0).getDate()
    : 30;

  for (const user of users) {
    if ((user as any).role === "admin") continue;
    if (processedUserIds.has(user.id) || processedNames.has(normalize(user.name))) continue;
    if (!DIRECT_PAYSLIP_EMPLOYEES.some((directName) => fuzzyMatch(directName, user.name))) continue;

    const masterSalary = resolveSalaryConfig(user, user.name, user.employeeCode);
    const record = calculatePayslip({
      monthLabel,
      employeeId: user.id,
      employeeCode: user.employeeCode || user.empCode || user.id,
      employeeName: user.name,
      department: masterSalary.department || user.department,
      designation: masterSalary.designation || user.designation,
      doj: masterSalary.doj || user.doj || user.dateOfJoining,
      bankAccount: masterSalary.bankAccount || user.bankAccount,
      ifscCode: masterSalary.ifscCode || user.ifscCode,
      masterSalary,
      attendance: {
        totalWorkingDays: daysInMonth,
        presentDays: daysInMonth,
        absentDays: 0,
        leaveDays: 0,
      },
    }, config);

    record.generatedAt = savedAt;
    record.status = record.warnings.length > 0 ? record.status : "generated";
    record.warnings = record.warnings.filter((warning) => warning !== "Basic salary is missing or zero.");

    generated.push(record);
    await updateDoc("payslips", record.id, record as Record<string, unknown>);
  }

  return generated;
}

export async function deletePayslipsForMonth(monthLabel: string): Promise<void> {
  const payslips = await getCollection<PayslipRecord>("payslips");
  const toDelete = payslips.filter((payslip) => payslip.monthLabel === monthLabel);
  for (const payslip of toDelete) {
    await deleteDoc("payslips", payslip.id);
  }
}

export async function deletePayslipsForEmployee(employeeId: string, employeeName?: string): Promise<void> {
  const targetId = normalize(employeeId);
  const targetName = normalize(employeeName ?? "");
  const payslips = await getCollection<PayslipRecord>("payslips");
  const toDelete = payslips.filter((payslip) => {
    const byId = normalize(String(payslip.employeeId ?? "")) === targetId;
    const byName = targetName ? normalize(String(payslip.employeeName ?? "")) === targetName : false;
    return byId || byName;
  });
  for (const payslip of toDelete) {
    await deleteDoc("payslips", payslip.id);
  }
}

/**
 * Ensure every registered employee (new and existing) has an attendance entry and a generated payslip
 * for every active month, reflecting any manual attendance and leave updates.
 */
export async function ensurePayslipsForAllEmployees(
  monthLabelFilter?: string,
  config?: Partial<PayrollConfig>
): Promise<void> {
  try {
    const users = await getCollection<PayrollUser & { role?: string }>("users", undefined, true);
    const employees = users.filter((u) => u.role !== "admin");
    if (employees.length === 0) return;

    const monthlyAttendance = await getCollection<{
      id: string;
      monthLabel: string;
      records: Array<{
        employeeCode?: string;
        employeeName?: string;
        present?: number;
        absent?: number;
        leaves?: number;
        daily?: Array<{ status: string }>;
        [key: string]: unknown;
      }>;
    }>("monthlyAttendance", undefined, true);

    const targetMonths = monthLabelFilter
      ? monthlyAttendance.filter((m) => m.monthLabel === monthLabelFilter)
      : monthlyAttendance;

    if (targetMonths.length === 0) return;

    const existingPayslips = await getCollection<PayslipRecord>("payslips", undefined, true);
    const overridesList = await getCollection<any>("payslipOverrides", undefined, true);
    const overrideRecordIds = new Set(overridesList.map((o: any) => String(o.recordId ?? "")));

    for (const month of targetMonths) {
      const monthDate = new Date("01 " + month.monthLabel);
      const daysInMonth = !isNaN(monthDate.getTime())
        ? new Date(monthDate.getFullYear(), monthDate.getMonth() + 1, 0).getDate()
        : 30;

      const records = Array.isArray(month.records) ? [...month.records] : [];

      for (const emp of employees as Array<PayrollUser & { role?: string; isExEmployee?: boolean; exEmployeeAt?: string }>) {
        if (hasEmployeeLeftBeforeMonth(emp, month.monthLabel)) continue;
        const empNameNorm = normalize(emp.name);
        const empCodeNorm = emp.employeeCode ? normalize(emp.employeeCode) : "";

        const matchingPayslips = existingPayslips.filter((p) => {
          if (p.monthLabel !== month.monthLabel) return false;
          if (p.employeeId === emp.id) return true;
          const pCodeNorm = normalize(String(p.employeeCode ?? ""));
          if (empCodeNorm && empCodeNorm !== "—" && empCodeNorm !== "-" && pCodeNorm === empCodeNorm) return true;
          const pNameNorm = normalize(p.employeeName ?? "");
          return Boolean(pNameNorm && empNameNorm && (pNameNorm === empNameNorm || fuzzyMatch(pNameNorm, empNameNorm)));
        });

        const existingPayslip =
          matchingPayslips.find((p) => p.status === "generated" && (p.netSalary ?? 0) > 0) ??
          matchingPayslips.find((p) => (p.basicSalary ?? 0) > 0) ??
          matchingPayslips[0];

        const attRecord = records.find(
          (r) =>
            normalize(String(r.employeeName || "")) === empNameNorm ||
            fuzzyMatch(String(r.employeeName || ""), emp.name) ||
            (empCodeNorm && empCodeNorm !== "—" && empCodeNorm !== "-" && normalize(String(r.employeeCode || "")) === empCodeNorm)
        );

        let present = 0;
        let absent = 0;
        let leaves = 0;

        if (attRecord) {
          if (Array.isArray(attRecord.daily) && attRecord.daily.length > 0) {
            const counts = computeCountsFromDaily({
              daily: attRecord.daily as AttendanceDayEntry[],
              monthLabel: month.monthLabel,
            });
            present = counts.present;
            absent = counts.absent;
            leaves = counts.leaves;
          } else {
            leaves = Math.min(daysInMonth, Math.max(0, Number(attRecord.leaves) || 0));
            absent = Math.min(daysInMonth, Math.max(0, Number(attRecord.absent) || 0));
            present = Math.min(daysInMonth, Math.max(0, Number(attRecord.present) || 0));
          }
        } else if (existingPayslip?.attendance && existingPayslip.attendance.totalWorkingDays > 0) {
          present = existingPayslip.attendance.presentDays;
          absent = existingPayslip.attendance.absentDays;
          leaves = existingPayslip.attendance.leaveDays;
        } else {
          present = 0;
          absent = 0;
          leaves = 0;
        }

        const totalWorkingDays = Math.min(daysInMonth, Math.max(0, present + absent + leaves));
        const masterSalary = resolveSalaryConfig(emp, emp.name, emp.employeeCode);

        const attMismatch =
          Boolean(existingPayslip) &&
          Boolean(attRecord) &&
          (existingPayslip!.attendance?.presentDays !== present ||
            existingPayslip!.attendance?.absentDays !== absent ||
            existingPayslip!.attendance?.leaveDays !== leaves);

        const staleDoubleDeduction =
          Boolean(existingPayslip) &&
          (existingPayslip!.deductions?.absentDeduction ?? 0) > 0 &&
          !overrideRecordIds.has(existingPayslip!.id);

        const needsHeal =
          Boolean(existingPayslip) &&
          ((masterSalary.basic > 0 &&
            (existingPayslip!.status === "missing_employee" || (existingPayslip!.basicSalary ?? 0) <= 0)) ||
            attMismatch ||
            staleDoubleDeduction);

        if (
          (!existingPayslip && Boolean(attRecord)) ||
          needsHeal ||
          (existingPayslip && existingPayslip.attendance?.totalWorkingDays === 0 && totalWorkingDays > 0)
        ) {
          const targetEmployeeId = emp.id;
          const targetDocId = existingPayslip?.id ?? getPayslipDocId(month.monthLabel, targetEmployeeId);
          const payslip = calculatePayslip(
            {
              monthLabel: month.monthLabel,
              employeeId: targetEmployeeId,
              employeeCode:
                attRecord?.employeeCode ||
                (existingPayslip?.employeeCode && existingPayslip.employeeCode !== "-" ? existingPayslip.employeeCode : "") ||
                emp.employeeCode ||
                emp.empCode ||
                emp.id,
              employeeName: emp.name,
              department: masterSalary.department || emp.department,
              designation: masterSalary.designation || emp.designation,
              doj: masterSalary.doj || emp.dateOfJoining || emp.doj,
              bankAccount: masterSalary.bankAccount || emp.bankAccount,
              ifscCode: masterSalary.ifscCode || emp.ifscCode,
              masterSalary,
              attendance: {
                totalWorkingDays,
                presentDays: present,
                absentDays: absent,
                leaveDays: leaves,
              },
            },
            config
          );

          payslip.id = targetDocId;
          payslip.generatedAt = new Date().toISOString();
          payslip.status = "generated";
          payslip.warnings = payslip.warnings.filter((w) => w !== "Basic salary is missing or zero.");
          await updateDoc("payslips", payslip.id, payslip as Record<string, unknown>);
        }
      }
    }
  } catch (error) {
    console.error("ensurePayslipsForAllEmployees error:", error);
  }
}

export function applyOverridesToPayslip(payslip: PayslipRecord, ov: any): PayslipRecord {
  if (!ov) return payslip;

  const reimbursements: Array<{ amount: number; reason: string }> = Array.isArray(ov.reimbursements)
    ? ov.reimbursements
    : [];
  let reimbTotal = 0;
  for (const entry of reimbursements) {
    const amount = Number((entry as any)?.amount ?? 0);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    reimbTotal += amount;
  }

  const basic = Number(ov.basic ?? payslip.earnings?.earnedSalary ?? 0);
  const hra = Number(ov.hra ?? payslip.earnings?.hra ?? 0);
  const other = Number(ov.other ?? payslip.earnings?.otherAllowances ?? 0);
  const pt = Number(ov.pt ?? payslip.deductions?.tax ?? 0);
  const absentDeduction = Number(ov.absentDeduction ?? payslip.deductions?.absentDeduction ?? 0);
  const otherDeductions = Number(ov.otherDeductions ?? payslip.deductions?.otherDeductions ?? 0);

  if (payslip.earnings) {
    payslip.earnings.basic = payslip.master?.basic ?? basic;
    payslip.earnings.earnedSalary = basic;
    payslip.earnings.hra = hra;
    payslip.earnings.otherAllowances = other;
    payslip.earnings.grossSalary = basic + hra + other + reimbTotal;
  }
  if (payslip.deductions) {
    payslip.deductions.tax = pt;
    payslip.deductions.absentDeduction = absentDeduction;
    payslip.deductions.otherDeductions = otherDeductions;
    payslip.deductions.totalDeductions = (payslip.deductions.pf || 0) + pt + absentDeduction + otherDeductions;
  }
  payslip.basicSalary = payslip.master?.basic ?? basic;
  payslip.netSalary = Math.max(0, Math.round((payslip.earnings?.grossSalary ?? 0) - (payslip.deductions?.totalDeductions ?? 0)));
  payslip.overrides = ov;
  return payslip;
}

/**
 * Recalculate and persist payslips for a specific employee across all active monthlyAttendance
 * months (called when salary, components, deductions, or employee profile fields are updated).
 */
export async function recalculatePayslipsForEmployee(
  userId: string,
  config?: Partial<PayrollConfig>
): Promise<number> {
  try {
    const userDoc = await getDoc<PayrollUser & { role?: string }>("users", userId);
    if (!userDoc || userDoc.role === "admin") return 0;

    const monthlyAttendance = await getCollection<{
      id: string;
      monthLabel: string;
      records: Array<{
        employeeCode?: string;
        employeeName?: string;
        present?: number;
        absent?: number;
        leaves?: number;
        daily?: Array<{ status: string }>;
        [key: string]: unknown;
      }>;
    }>("monthlyAttendance");

    if (monthlyAttendance.length === 0) return 0;

    const existingPayslips = await getCollection<PayslipRecord>("payslips");
    const empNameNorm = normalize(userDoc.name);
    const empCodeNorm = userDoc.employeeCode ? normalize(userDoc.employeeCode) : "";
    const masterSalary = resolveSalaryConfig(userDoc, userDoc.name, userDoc.employeeCode);
    let updatedCount = 0;

    for (const month of monthlyAttendance) {
      const monthDate = new Date("01 " + month.monthLabel);
      const daysInMonth = !isNaN(monthDate.getTime())
        ? new Date(monthDate.getFullYear(), monthDate.getMonth() + 1, 0).getDate()
        : 30;

      const records = Array.isArray(month.records) ? month.records : [];
      const attRecord = records.find(
        (r) =>
          normalize(String(r.employeeName || "")) === empNameNorm ||
          (empCodeNorm && empCodeNorm !== "—" && empCodeNorm !== "-" && normalize(String(r.employeeCode || "")) === empCodeNorm)
      );

      let present = 0;
      let absent = 0;
      let leaves = 0;

      if (attRecord) {
        if (Array.isArray(attRecord.daily) && attRecord.daily.length > 0) {
          const counts = computeCountsFromDaily({
            daily: attRecord.daily as AttendanceDayEntry[],
            monthLabel: month.monthLabel,
          });
          present = counts.present;
          absent = counts.absent;
          leaves = counts.leaves;
        } else {
          leaves = Math.min(daysInMonth, Math.max(0, Number(attRecord.leaves) || 0));
          absent = Math.min(daysInMonth, Math.max(0, Number(attRecord.absent) || 0));
          present = Number(attRecord.present) > 0 ? Number(attRecord.present) : Math.max(0, daysInMonth - absent - leaves);
        }
      } else {
        // Check if an existing payslip already has attendance summary
        const prev = existingPayslips.find(
          (p) => p.monthLabel === month.monthLabel && (p.employeeId === userDoc.id || normalize(p.employeeName) === empNameNorm)
        );
        if (prev?.attendance && prev.attendance.totalWorkingDays > 0) {
          present = prev.attendance.presentDays;
          absent = prev.attendance.absentDays;
          leaves = prev.attendance.leaveDays;
        } else {
          present = 0;
        }
      }

      const totalWorkingDays = Math.min(daysInMonth, Math.max(0, present + absent + leaves));
      const payslip = calculatePayslip(
        {
          monthLabel: month.monthLabel,
          employeeId: userDoc.id,
          employeeCode: userDoc.employeeCode || userDoc.empCode || userDoc.id,
          employeeName: userDoc.name,
          department: masterSalary.department || userDoc.department,
          designation: masterSalary.designation || userDoc.designation,
          doj: masterSalary.doj || userDoc.dateOfJoining || userDoc.doj,
          bankAccount: masterSalary.bankAccount || userDoc.bankAccount,
          ifscCode: masterSalary.ifscCode || userDoc.ifscCode,
          masterSalary,
          attendance: {
            totalWorkingDays,
            presentDays: present,
            absentDays: absent,
            leaveDays: leaves,
          },
        },
        config
      );

      payslip.generatedAt = new Date().toISOString();
      payslip.status = payslip.warnings.length > 0 ? payslip.status : "generated";
      payslip.warnings = payslip.warnings.filter((w) => w !== "Basic salary is missing or zero.");
      await updateDoc("payslips", payslip.id, payslip as Record<string, unknown>);
      updatedCount += 1;
    }

    return updatedCount;
  } catch (error) {
    console.error("recalculatePayslipsForEmployee error:", error);
    return 0;
  }
}

export async function getGroupedPayslips(options?: {
  skipEnsure?: boolean;
  monthLabelFilter?: string;
}): Promise<PayslipMonthGroup[]> {
  if (!options?.skipEnsure) {
    await ensurePayslipsForAllEmployees(options?.monthLabelFilter);
  }
  const [payslips, overrides, users] = await Promise.all([
    getCollection<PayslipRecord>("payslips", undefined, true),
    getCollection<any>("payslipOverrides", undefined, true),
    getCollection<PayrollUser & { isExEmployee?: boolean; exEmployeeAt?: string }>("users", undefined, true),
  ]);

  const groups = new Map<string, PayslipRecord[]>();
  for (const payslip of payslips) {
    const matchedUser = users.find(
      (u) =>
        u.id === payslip.employeeId ||
        normalize(u.name ?? "") === normalize(payslip.employeeName ?? "") ||
        fuzzyMatch(u.name ?? "", payslip.employeeName ?? "")
    );
    if (hasEmployeeLeftBeforeMonth(matchedUser, payslip.monthLabel)) continue;
    const ov = (
      overrides.find((o: any) => o.recordId === payslip.id) ??
      overrides.find(
        (o: any) =>
          o.monthLabel === payslip.monthLabel &&
          fuzzyMatch(String(o.employeeName ?? ""), String(payslip.employeeName ?? ""))
      )
    )?.overrides;
    if (ov) {
      applyOverridesToPayslip(payslip, ov);
    }

    const existing = groups.get(payslip.monthLabel) ?? [];
    // Deduplicate same-employee records in the same month, preferring generated / non-zero entries
    const empKey = normalize(payslip.employeeName ?? "");
    const dupIdx = existing.findIndex((p) => {
      const pKey = normalize(p.employeeName ?? "");
      return (pKey && empKey && (pKey === empKey || fuzzyMatch(pKey, empKey)));
    });
    if (dupIdx >= 0) {
      const current = existing[dupIdx];
      const curScore = (current.status === "generated" ? 4 : 0) + ((current.netSalary ?? 0) > 0 ? 2 : 0) + ((current.basicSalary ?? 0) > 0 ? 1 : 0);
      const newScore = (payslip.status === "generated" ? 4 : 0) + ((payslip.netSalary ?? 0) > 0 ? 2 : 0) + ((payslip.basicSalary ?? 0) > 0 ? 1 : 0);
      if (newScore > curScore) {
        existing[dupIdx] = payslip;
      }
    } else {
      existing.push(payslip);
    }
    groups.set(payslip.monthLabel, existing);
  }

  return Array.from(groups.entries())
    .map(([monthLabel, records]) => ({
      id: sanitizeDocId(monthLabel),
      monthLabel,
      generatedAt: records
        .map((record) => record.generatedAt)
        .sort((a, b) => b.localeCompare(a))[0] ?? "",
      count: records.length,
      records: records.sort((a, b) => a.employeeName.localeCompare(b.employeeName)),
    }))
    .sort((a, b) => new Date(`01 ${b.monthLabel}`).getTime() - new Date(`01 ${a.monthLabel}`).getTime());
}

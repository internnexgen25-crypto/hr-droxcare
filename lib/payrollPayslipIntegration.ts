/**
 * lib/payrollPayslipIntegration.ts
 * Converts PayrollRecord to PayslipInput for seamless PDF generation
 * Bridges automated payroll system with existing payslip generation
 */

import type { PayrollRecord, User } from "@/lib/types";
import type { PayslipInput } from "@/lib/payslipGenerator";
import { getCollection } from "@/lib/localdb";
import { isDirectPayslipEmployee, resolveSalaryConfig } from "@/lib/salaryBreakdown";
import { calculatePayslip } from "@/lib/payroll";
import { mapPayslipRecordToPdfInput } from "@/lib/payslipMapping";

export interface PayslipGenerationData {
  payslipInput: PayslipInput;
  payrollRecord: PayrollRecord;
  userData: User & { id: string };
}

/**
 * Get all active users for quick lookup
 */
export async function getUserMap(): Promise<Map<string, User & { id: string }>> {
  const users = await getCollection<Omit<User, "id">>("users");
  const userMap = new Map<string, User & { id: string }>();
  
  for (const user of users) {
    if (user.id) {
      userMap.set(user.id, user as User & { id: string });
    }
  }
  
  return userMap;
}

/**
 * Convert a PayrollRecord to PayslipInput
 * Assumes basic salary without allowances/deductions breakup
 * If you have detailed payroll components, adjust this mapping
 */
export function convertPayrollToPayslipInput(
  payroll: PayrollRecord,
  user?: User & { id: string }
): PayslipInput {
  const masterSalary = resolveSalaryConfig(
    user ? { ...user, salary: payroll.baseSalary || user.salary } : { id: payroll.userId, name: payroll.userName, salary: payroll.baseSalary },
    payroll.userName,
    user?.employeeCode
  );
  const record = calculatePayslip({
    monthLabel: payroll.monthLabel,
    employeeId: payroll.userId,
    employeeCode: user?.employeeCode || user?.empCode || payroll.userId,
    employeeName: payroll.userName,
    department: payroll.department || masterSalary.department || user?.department || "Nexgen",
    designation: payroll.designation || masterSalary.designation || user?.designation || "Employee",
    doj: payroll.joiningDate || masterSalary.doj || user?.dateOfJoining || user?.doj || "—",
    bankAccount: masterSalary.bankAccount || user?.bankAccount || "—",
    ifscCode: masterSalary.ifscCode || user?.ifscCode || "—",
    masterSalary,
    attendance: {
      totalWorkingDays: payroll.workingDays,
      presentDays: payroll.presentDays,
      absentDays: payroll.absentDays,
      leaveDays: payroll.leaveDays,
    },
  });

  if (Number.isFinite(payroll.netSalary)) {
    record.netSalary = Math.round(payroll.netSalary);
  }
  record.isDirect = isDirectPayslipEmployee(payroll.userName);
  return mapPayslipRecordToPdfInput(record);
}

/**
 * Get detailed payslip generation data for a payroll record
 */
export async function getPayslipGenerationData(
  payroll: PayrollRecord,
  userMap?: Map<string, User & { id: string }>
): Promise<PayslipGenerationData | null> {
  try {
    // Get user map if not provided
    if (!userMap) {
      userMap = await getUserMap();
    }

    // Find user
    const user = userMap.get(payroll.userId);
    if (!user) {
      console.error(`User not found for payroll record: ${payroll.userId}`);
      return null;
    }

    // Convert to payslip input
    const payslipInput = convertPayrollToPayslipInput(payroll, user);

    return {
      payslipInput,
      payrollRecord: payroll,
      userData: user,
    };
  } catch (error) {
    console.error("Error getting payslip generation data:", error);
    return null;
  }
}

/**
 * Get payslip generation data for all payroll records in a month
 */
export async function getPayslipsForMonth(
  monthLabel: string
): Promise<PayslipGenerationData[]> {
  try {
    const payrolls = await getCollection<Omit<PayrollRecord, "id">>("payrollRecords");
    const monthPayrolls = payrolls.filter((p) => p.monthLabel === monthLabel);
    const userMap = await getUserMap();

    const results: PayslipGenerationData[] = [];

    for (const payroll of monthPayrolls) {
      const data = await getPayslipGenerationData(payroll, userMap);
      if (data) {
        results.push(data);
      }
    }

    return results;
  } catch (error) {
    console.error("Error getting payslips for month:", error);
    return [];
  }
}

/**
 * Generate payslip summary for display
 */
export function generatePayslipSummary(payslipInput: PayslipInput): Record<string, unknown> {
  return {
    month: payslipInput.monthLabel,
    employee: payslipInput.employeeName,
    employeeId: payslipInput.employeeId,
    department: payslipInput.department,
    designation: payslipInput.designation,
    attendance: {
      workingDays: payslipInput.empDays,
      lopDays: payslipInput.lopDays,
      presentDays: payslipInput.empDays - payslipInput.lopDays,
    },
    salary: {
      baseSalary: payslipInput.basicM,
      deductions: payslipInput.totalDeduction,
      netSalary: payslipInput.netTotal,
    },
  };
}

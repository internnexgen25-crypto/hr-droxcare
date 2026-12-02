/**
 * lib/payrollService.ts
 * Autonomous payroll generation based on attendance, leaves, and base salary
 * Replaces manual Excel-based payroll creation
 */

import { getCollection, updateDoc, queryCollection, getDoc } from "@/lib/localdb";
import type { User, LeaveRequest, PayrollRecord, Attendance } from "@/lib/types";
import { isPredefinedBankHoliday } from "@/lib/bankHolidays";
import { normalizePayrollConfig, type PayrollConfig } from "@/lib/payrollConfig";
import { fuzzySalaryNameMatch, normalizeSalaryName, resolveSalaryConfig } from "@/lib/salaryBreakdown";
import { computeCountsFromDaily, type DailyLikeEntry } from "@/lib/attendanceCount";
import { calculatePayslip, hasEmployeeLeftBeforeMonth } from "@/lib/payroll";

interface PayrollGenerationResult {
  success: boolean;
  generatedCount: number;
  skippedCount: number;
  errors: { userId: string; reason: string }[];
  monthLabel: string;
}

/**
 * Get working days for a month (excluding weekends and holidays)
 */
export function getWorkingDaysInMonth(
  year: number,
  month: number,
  bankHolidays: string[],
  companyHolidays: string[]
): number {
  const firstDay = new Date(year, month - 1, 1);
  const lastDay = new Date(year, month, 0);
  let workingDays = 0;

  for (let day = 1; day <= lastDay.getDate(); day++) {
    const date = new Date(year, month - 1, day);
    const dayOfWeek = date.getDay();

    // Skip Sundays (0 = Sunday) and holidays (consistent with 6-day working week)
    if (dayOfWeek === 0) continue;

    // Format date as YYYY-MM-DD
    const dateStr = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

    // Skip bank and company holidays
    if (bankHolidays.includes(dateStr) || isPredefinedBankHoliday(dateStr)) continue;
    if (companyHolidays.includes(dateStr)) continue;

    workingDays++;
  }

  return workingDays;
}

/**
 * Get month label from date (e.g., "Jan 2026")
 */
export function getMonthLabel(date: Date): string {
  return date.toLocaleString("en-US", { month: "short", year: "numeric" });
}

/**
 * Count approved leave days for an employee in a specific month
 */
async function countApprovedLeavesInMonth(
  userId: string,
  year: number,
  month: number,
  bankHolidays: string[],
  companyHolidays: string[]
): Promise<number> {
  const leaveRequests = await queryCollection<Omit<LeaveRequest, "id">>(
    "leaveRequests",
    "userId",
    userId
  );

  let leaveDays = 0;

  for (const leave of leaveRequests) {
    if (leave.status !== "approved" || leave.deletionRequested) continue;

    const fromDate = new Date(leave.fromDate);
    const toDate = new Date(leave.toDate);

    // Check if leave falls within the target month
    if (fromDate.getFullYear() > year || toDate.getFullYear() < year) continue;
    if (fromDate.getMonth() !== month - 1 && toDate.getMonth() !== month - 1) continue;

    // Count working days in this leave range that fall in the target month
    let current = new Date(
      Math.max(fromDate.getTime(), new Date(year, month - 1, 1).getTime())
    );
    const end = new Date(
      Math.min(toDate.getTime(), new Date(year, month, 0).getTime())
    );

    while (current <= end) {
      const dayOfWeek = current.getDay();

      // Count working days (excluding Sundays & holidays)
      if (dayOfWeek !== 0) {
        const dateStr = `${current.getFullYear()}-${String(
          current.getMonth() + 1
        ).padStart(2, "0")}-${String(current.getDate()).padStart(2, "0")}`;

        if (!bankHolidays.includes(dateStr) && !isPredefinedBankHoliday(dateStr) && !companyHolidays.includes(dateStr)) {
          leaveDays++;
        }
      }

      current.setDate(current.getDate() + 1);
    }
  }

  return leaveDays;
}

/**
 * Count present and absent days from attendance records
 * Integrated with monthlyAttendance collection and individual attendance records
 */
async function countAttendanceDaysInMonth(
  userId: string,
  user: User & { id: string },
  year: number,
  month: number,
  bankHolidays: string[],
  companyHolidays: string[]
): Promise<{ presentDays: number; absentDays: number; leaveDays: number; totalWorkingDays: number }> {
  const monthLabel = `${["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][month]} ${year}`;
  const docId = monthLabel.replace(/\s+/g, "-");

  try {
    // Try to get monthly attendance snapshot first (faster)
    const monthDoc = await getDoc<{
      records: Array<{
        employeeCode?: string;
        employeeName?: string;
        present?: number;
        absent?: number;
        leaves?: number;
        daily?: DailyLikeEntry[];
      }>;
    }>("monthlyAttendance", docId);

    if (monthDoc && Array.isArray(monthDoc.records)) {
      const userNameNorm = normalizeSalaryName(user.name);
      const userCodeNorm = normalizeSalaryName(String(user.employeeCode ?? user.empCode ?? ""));
      const isGenericCode = !userCodeNorm || userCodeNorm === "—" || userCodeNorm === "-";

      const matched =
        (!isGenericCode
          ? monthDoc.records.find((r) => r.employeeCode && normalizeSalaryName(r.employeeCode) === userCodeNorm)
          : undefined) ??
        monthDoc.records.find((r) => r.employeeName && normalizeSalaryName(r.employeeName) === userNameNorm) ??
        monthDoc.records.find((r) => r.employeeName && fuzzySalaryNameMatch(r.employeeName, user.name));

      if (matched) {
        if (Array.isArray(matched.daily) && matched.daily.length > 0) {
          const counts = computeCountsFromDaily({
            daily: matched.daily,
            monthLabel,
            bankHolidays,
            companyHolidays,
          });
          return {
            presentDays: counts.present,
            absentDays: counts.absent,
            leaveDays: counts.leaves,
            totalWorkingDays: Math.max(0, counts.present + counts.absent + counts.leaves),
          };
        }
        const presentDays = matched.present || 0;
        const absentDays = matched.absent || 0;
        const leaveDays = matched.leaves || 0;
        return {
          presentDays,
          absentDays,
          leaveDays,
          totalWorkingDays: Math.max(0, presentDays + absentDays + leaveDays),
        };
      }

      return { presentDays: 0, absentDays: 0, leaveDays: 0, totalWorkingDays: 0 };
    }
  } catch (error) {
    console.debug(`No monthly attendance snapshot for ${monthLabel}:`, error);
  }

  // Fallback: Calculate from individual attendance records
  try {
    const attendanceRecords = await queryCollection<Omit<Attendance, "id">>(
      "attendance",
      "userId",
      userId
    );

    let presentDays = 0;
    let absentDays = 0;
    let leaveDays = 0;
    const workingDaysSet = new Set<string>();
    const presentSet = new Set<string>();

    // Mark all working days
    const firstDay = new Date(year, month - 1, 1);
    const lastDay = new Date(year, month, 0);

    for (let day = 1; day <= lastDay.getDate(); day++) {
      const date = new Date(year, month - 1, day);
      const dayOfWeek = date.getDay();

      if (dayOfWeek === 0) continue; // Skip Sundays

      const dateStr = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

      if (bankHolidays.includes(dateStr) || isPredefinedBankHoliday(dateStr)) continue;
      if (companyHolidays.includes(dateStr)) continue;

      workingDaysSet.add(dateStr);
    }

    // Mark present days from attendance records
    for (const record of attendanceRecords) {
      const recordDate = record.date?.split("T")[0]; // Convert to YYYY-MM-DD
      if (recordDate && workingDaysSet.has(recordDate)) {
        presentSet.add(recordDate);
      }
    }

    presentDays = presentSet.size;
    leaveDays = await countApprovedLeavesInMonth(userId, year, month, bankHolidays, companyHolidays);
    absentDays = Math.max(0, workingDaysSet.size - presentDays - leaveDays);

    return { presentDays, absentDays, leaveDays, totalWorkingDays: workingDaysSet.size };
  } catch (error) {
    console.error(`Error calculating attendance for ${user.name}:`, error);
    return { presentDays: 0, absentDays: 0, leaveDays: 0, totalWorkingDays: 0 };
  }
}

function sanitizeDocId(value: string): string {
  return value.trim().replace(/[^a-zA-Z0-9_-]+/g, "-");
}

function getPayrollDocId(monthLabel: string, userId: string): string {
  return `${sanitizeDocId(monthLabel)}__${sanitizeDocId(userId)}`;
}

/**
 * Check if payroll already generated for this month/employee
 */
async function isPayrollAlreadyGenerated(
  userId: string,
  monthLabel: string
): Promise<boolean> {
  try {
    const docId = getPayrollDocId(monthLabel, userId);
    const existing = await getDoc<Omit<PayrollRecord, "id">>("payrollRecords", docId);
    return !!existing;
  } catch (error) {
    console.error("Error checking existing payroll:", error);
    return false;
  }
}

/**
 * Generate payroll for a single employee for the given month
 */
export async function generatePayrollForEmployee(
  user: User & { id: string },
  year: number,
  month: number,
  bankHolidays: string[] = [],
  companyHolidays: string[] = [],
  config?: Partial<PayrollConfig>,
  force = false
): Promise<{ success: boolean; payrollId?: string; reason?: string }> {
  try {
    const monthLabel = getMonthLabel(new Date(year, month - 1, 1));

    if (hasEmployeeLeftBeforeMonth(user, monthLabel)) {
      return { success: false, reason: "Employee left before or at the start of this month" };
    }

    // Check if already generated
    if (!force && await isPayrollAlreadyGenerated(user.id, monthLabel)) {
      return { success: false, reason: "Payroll already generated for this month" };
    }

    const masterSalary = resolveSalaryConfig(user, user.name, user.employeeCode);
    const totalPackage = masterSalary.basic + masterSalary.hra + masterSalary.other;

    // Validate salary data
    if (!totalPackage || totalPackage <= 0) {
      return { success: false, reason: "Employee has no salary configured" };
    }

    // Count attendance (present/absent/leaves)
    const { presentDays, absentDays, leaveDays, totalWorkingDays } = await countAttendanceDaysInMonth(
      user.id,
      user,
      year,
      month,
      bankHolidays,
      companyHolidays
    );

    if (totalWorkingDays === 0) {
      return { success: false, reason: "No working days in the month" };
    }

    // Calculate salary components using the unified payslip calculation
    const resolvedConfig = normalizePayrollConfig(config);
    const computedPayslip = calculatePayslip(
      {
        monthLabel,
        employeeId: user.id,
        employeeCode: user.employeeCode || user.empCode || user.id,
        employeeName: user.name,
        department: masterSalary.department || user.department,
        designation: masterSalary.designation || user.designation,
        doj: masterSalary.doj || user.dateOfJoining || user.doj,
        bankAccount: masterSalary.bankAccount || user.bankAccount,
        ifscCode: masterSalary.ifscCode || user.ifscCode,
        masterSalary,
        attendance: {
          totalWorkingDays,
          presentDays,
          absentDays,
          leaveDays,
        },
      },
      resolvedConfig
    );

    const perDaySalary = totalWorkingDays > 0 ? Math.round((totalPackage / totalWorkingDays) * 100) / 100 : 0;
    const deductions = computedPayslip.deductions.totalDeductions;
    const netSalary = computedPayslip.netSalary;

    // Create payroll record
    const payrollRecord: PayrollRecord = {
      userId: user.id,
      userName: user.name,
      userEmail: user.email,
      monthLabel,
      baseSalary: totalPackage,
      presentDays,
      leaveDays,
      absentDays,
      workingDays: totalWorkingDays,
      perDaySalary,
      deductions,
      netSalary,
      generatedAt: new Date().toISOString(),
      generatedBy: "system",
      notes: `Generated automatically for ${monthLabel}`,
      joiningDate: masterSalary.doj || user.dateOfJoining || user.doj,
      designation: masterSalary.designation || user.designation,
      department: masterSalary.department || user.department,
    };

    const payrollId = getPayrollDocId(monthLabel, user.id);
    await updateDoc("payrollRecords", payrollId, payrollRecord);

    console.log(`Generated payroll for ${user.name} (${monthLabel}): ${payrollId}`);
    return { success: true, payrollId };
  } catch (error) {
    console.error(`Error generating payroll for ${user.name}:`, error);
    return {
      success: false,
      reason: error instanceof Error ? error.message : "Unknown error",
    };
  }
}

/**
 * Generate payroll for all employees for a specific month
 * This is the main monthly automation entry point
 */
export async function generateMonthlyPayroll(
  year: number,
  month: number,
  bankHolidays: string[] = [],
  companyHolidays: string[] = [],
  config?: Partial<PayrollConfig>,
  force = false
): Promise<PayrollGenerationResult> {
  try {
    const monthLabel = getMonthLabel(new Date(year, month - 1, 1));
    console.log(`Starting payroll generation for ${monthLabel}...`);

    const users = await getCollection<Omit<User, "id">>("users");
    const results: PayrollGenerationResult = {
      success: true,
      generatedCount: 0,
      skippedCount: 0,
      errors: [],
      monthLabel,
    };

    for (const user of users) {
      const userWithId = user as User & { id: string };

      // Skip admin users
      if (userWithId.role === "admin") {
        results.skippedCount++;
        continue;
      }

      const result = await generatePayrollForEmployee(
        userWithId,
        year,
        month,
        bankHolidays,
        companyHolidays,
        config,
        force
      );

      if (result.success) {
        results.generatedCount++;
      } else {
        results.skippedCount++;
        results.errors.push({
          userId: userWithId.id,
          reason: result.reason || "Unknown error",
        });
      }
    }

    console.log(`Payroll generation completed: ${results.generatedCount} generated, ${results.skippedCount} skipped`);
    return results;
  } catch (error) {
    console.error("Error in payroll generation:", error);
    return {
      success: false,
      generatedCount: 0,
      skippedCount: 0,
      errors: [{ userId: "system", reason: error instanceof Error ? error.message : "Unknown error" }],
      monthLabel: "",
    };
  }
}

/**
 * Get payroll history for an employee
 */
export async function getPayrollHistory(
  userId: string,
  limit: number = 12
): Promise<(PayrollRecord & { id: string })[]> {
  try {
    const payrollRecords = await queryCollection<Omit<PayrollRecord, "id">>(
      "payrollRecords",
      "userId",
      userId,
      "-generatedAt"
    );

    const uniqueByMonth = new Map<string, PayrollRecord & { id: string }>();
    for (const record of payrollRecords) {
      if (!uniqueByMonth.has(record.monthLabel)) {
        uniqueByMonth.set(record.monthLabel, record as PayrollRecord & { id: string });
      }
    }

    return Array.from(uniqueByMonth.values()).slice(0, limit);
  } catch (error) {
    console.error("Error getting payroll history:", error);
    return [];
  }
}

/**
 * Get latest payroll for an employee
 */
export async function getLatestPayroll(
  userId: string
): Promise<(PayrollRecord & { id: string }) | null> {
  try {
    const history = await getPayrollHistory(userId, 1);
    return history.length > 0 ? history[0] : null;
  } catch (error) {
    console.error("Error getting latest payroll:", error);
    return null;
  }
}

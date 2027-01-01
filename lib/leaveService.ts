/**
 * lib/leaveService.ts
 * Leave management service with email notification integration
 * Handles leave request creation, approval, and status tracking
 */

import { queryCollection, updateDoc, getDoc, getCollection, incrementField } from "@/lib/localdb";
import { createApprovalToken, validateAndUseToken } from "@/lib/tokenManager";
import {
  sendLeaveApprovalEmail,
  sendLeaveStatusEmail,
  sendWfhApprovalEmail,
  sendWfhStatusEmail,
} from "@/lib/emailService";
import { recordAuditLog } from "@/lib/auditLogger";
import {
  calculateEmployeeLeaveStats,
  computeYearAwareLeaveAllocation,
  countWorkingDays,
  getDateYear,
  getEmployeeLeaveLimit,
} from "@/lib/leaveCalculation";
import {
  adjustMonthlyAttendanceForRange,
  applyLeaveDailyStatusAcrossMonths,
  applyWfhDailyStatusAcrossMonths,
} from "@/lib/leaveServer";
import type { LeaveRequest, Policies, WfhRequest, User } from "@/lib/types";
import type { MonthlyAttendanceData } from "@/types/attendance";

interface LeaveApprovalActionParams {
  leaveRequestId: string;
  action: "approve" | "reject";
  adminName: string;
  adminEmail: string;
}

/**
 * Notify admin about a new leave request via email with approval token
 */
export async function notifyAdminAboutLeaveRequest(
  leaveRequest: LeaveRequest & { id: string },
  employeeName: string,
  employeeEmail: string,
  adminEmail: string,
  baseUrl: string
): Promise<boolean> {
  try {
    const approveToken = await createApprovalToken(
      leaveRequest.id,
      leaveRequest.userId,
      employeeEmail
    );
    const rejectToken = await createApprovalToken(
      leaveRequest.id,
      leaveRequest.userId,
      employeeEmail
    );

    const approveUrl = `${baseUrl}/api/leave/action?token=${approveToken}&action=approve`;
    const rejectUrl = `${baseUrl}/api/leave/action?token=${rejectToken}&action=reject`;

    return await sendLeaveApprovalEmail({
      employeeName,
      employeeEmail,
      fromDate: leaveRequest.fromDate,
      toDate: leaveRequest.toDate,
      reason: leaveRequest.reason,
      approveToken,
      rejectToken,
      adminEmail,
      approveUrl,
      rejectUrl,
    });
  } catch (error) {
    console.error("Error notifying admin about leave request:", error);
    return false;
  }
}

/**
 * Process leave approval/rejection action from email token
 */
export async function processLeaveAction(
  token: string,
  action: "approve" | "reject",
  adminName: string
): Promise<{
  success: boolean;
  leaveRequestId?: string;
  employeeName?: string;
  fromDate?: string;
  toDate?: string;
  reason?: string;
}> {
  try {
    const tokenData = await validateAndUseToken(token, action);
    if (!tokenData) {
      return { success: false };
    }

    const leaveRequest = await getDoc<LeaveRequest>(
      "leaveRequests",
      tokenData.leaveRequestId,
      true
    );
    if (!leaveRequest || (leaveRequest.status && leaveRequest.status !== "pending")) {
      return { success: false };
    }

    const user = await getDoc<User>("users", leaveRequest.userId, true);
    const employeeDisplayName = user?.name || "Employee";
    const employeeCode = user?.employeeCode || user?.empCode;

    const policiesDoc = await getDoc<Policies>("policies", "default", true);
    const bankHolidays = policiesDoc?.bankHolidays || [];
    const companyHolidays = policiesDoc?.companyHolidays || [];

    const workingDays = countWorkingDays(
      leaveRequest.fromDate,
      leaveRequest.toDate,
      bankHolidays,
      companyHolidays
    );

    const newStatus = action === "approve" ? "approved" : "rejected";
    const reqLeaveType = (leaveRequest.leaveType ?? "SL") as "SL" | "PL" | "CL" | "UL";

    let appliedLeaves = 0;
    let appliedAbsent = 0;
    let quotaByYear: Record<string, { workingDays: number; appliedLeaves: number; appliedAbsent: number }> = {};

    const allMonthly = await getCollection<MonthlyAttendanceData>("monthlyAttendance", undefined, true);
    const allLeaves = await getCollection<LeaveRequest>("leaveRequests", undefined, true);
    const currentCalendarYear = new Date().getFullYear();

    if (action === "approve") {
      const allocation = computeYearAwareLeaveAllocation({
        employeeName: employeeDisplayName,
        employeeCode,
        userId: leaveRequest.userId,
        userTotalLeaves: user?.totalLeaves,
        policies: policiesDoc,
        monthlyAttendance: allMonthly,
        leaveRequests: allLeaves,
        fromDate: leaveRequest.fromDate,
        toDate: leaveRequest.toDate,
        leaveType: reqLeaveType,
        excludeLeaveId: tokenData.leaveRequestId,
      });

      appliedLeaves = allocation.appliedLeaves;
      appliedAbsent = allocation.appliedAbsent;
      quotaByYear = allocation.quotaByYear;

      await updateDoc("leaveRequests", tokenData.leaveRequestId, {
        status: "approved",
        appliedLeaves,
        appliedAbsent,
        quotaByYear,
        year: getDateYear(leaveRequest.fromDate),
        reviewedBy: adminName,
        reviewedAt: new Date().toISOString(),
      });

      const currentYearImpact = quotaByYear[String(currentCalendarYear)];
      if (currentYearImpact?.appliedLeaves && currentYearImpact.appliedLeaves > 0) {
        await incrementField("users", leaveRequest.userId, "leavesTaken", currentYearImpact.appliedLeaves);
      }
      if (currentYearImpact?.appliedAbsent && currentYearImpact.appliedAbsent > 0) {
        await incrementField("users", leaveRequest.userId, "absentDays", currentYearImpact.appliedAbsent);
      }
    } else {
      const allocation = computeYearAwareLeaveAllocation({
        employeeName: employeeDisplayName,
        employeeCode,
        userId: leaveRequest.userId,
        userTotalLeaves: user?.totalLeaves,
        policies: policiesDoc,
        monthlyAttendance: allMonthly,
        leaveRequests: [],
        fromDate: leaveRequest.fromDate,
        toDate: leaveRequest.toDate,
        leaveType: "UL",
      });

      appliedLeaves = 0;
      appliedAbsent = workingDays;
      quotaByYear = allocation.quotaByYear;

      await updateDoc("leaveRequests", tokenData.leaveRequestId, {
        status: "rejected",
        appliedLeaves: 0,
        appliedAbsent,
        quotaByYear,
        year: getDateYear(leaveRequest.fromDate),
        reviewedBy: adminName,
        reviewedAt: new Date().toISOString(),
      });

      const currentYearImpact = quotaByYear[String(currentCalendarYear)];
      if (currentYearImpact?.appliedAbsent && currentYearImpact.appliedAbsent > 0) {
        await incrementField("users", leaveRequest.userId, "absentDays", currentYearImpact.appliedAbsent);
      }
    }

    await adjustMonthlyAttendanceForRange({
      userName: employeeDisplayName,
      employeeCode,
      fromDate: leaveRequest.fromDate,
      toDate: leaveRequest.toDate,
      bankHolidays,
      companyHolidays,
      totalLeavesDelta: appliedLeaves,
      totalAbsentDelta: appliedAbsent,
      quotaByYear,
      quotaSign: 1,
    });
    await applyLeaveDailyStatusAcrossMonths({
      userName: employeeDisplayName,
      employeeCode,
      fromDate: leaveRequest.fromDate,
      toDate: leaveRequest.toDate,
      status: newStatus,
      appliedLeaves,
      bankHolidays,
      companyHolidays,
      leaveType: reqLeaveType,
      quotaByYear,
    });

    // Send status email to employee (non-blocking)
    try {
      await sendLeaveStatusEmail(
        employeeDisplayName,
        tokenData.userEmail || user?.email || "",
        leaveRequest.fromDate,
        leaveRequest.toDate,
        newStatus as "approved" | "rejected",
        adminName
      );
    } catch (emailErr) {
      console.warn("Failed to send leave status email:", emailErr);
    }

    await recordAuditLog({
      editorId: "email-action",
      editorName: adminName,
      employeeCode: user?.employeeCode || user?.empCode || "—",
      employeeName: employeeDisplayName,
      date: `${leaveRequest.fromDate} to ${leaveRequest.toDate}`,
      field: `Leave Request (${leaveRequest.leaveType || "Leave"})`,
      fromState: leaveRequest.status || "pending",
      toState: newStatus,
      changeType: "summary",
    });

    console.log(
      `Leave request ${tokenData.leaveRequestId} ${newStatus} by ${adminName}`
    );

    return {
      success: true,
      leaveRequestId: tokenData.leaveRequestId,
      employeeName: employeeDisplayName,
      fromDate: leaveRequest.fromDate,
      toDate: leaveRequest.toDate,
      reason: leaveRequest.reason,
    };
  } catch (error) {
    console.error("Error processing leave action:", error);
    return { success: false };
  }
}

/**
 * Check if an employee can take more leaves using unified leave stats
 */
export async function canEmployeeTakeLeaves(
  userId: string,
  additionalDays: number = 1,
  policies?: Policies
): Promise<{ canTake: boolean; reason?: string; leaveBalance?: number }> {
  try {
    const user = await getDoc<User>("users", userId);
    const employeeName = user?.name || "";

    const policiesDoc = policies || (await getDoc<Policies>("policies", "default"));
    const allMonthly = await getCollection<MonthlyAttendanceData>("monthlyAttendance");
    const allLeaves = await getCollection<LeaveRequest>("leaveRequests");

    const stats = calculateEmployeeLeaveStats({
      employeeName,
      userId,
      userTotalLeaves: user?.totalLeaves,
      policies: policiesDoc,
      monthlyAttendance: allMonthly,
      leaveRequests: allLeaves,
      targetYear: new Date().getFullYear(),
    });

    if (stats.annualRemaining < additionalDays) {
      return {
        canTake: false,
        reason: `Insufficient leave balance. Current balance: ${stats.annualRemaining} days`,
        leaveBalance: stats.annualRemaining,
      };
    }

    return { canTake: true, leaveBalance: stats.annualRemaining };
  } catch (error) {
    console.error("Error checking leave eligibility:", error);
    return {
      canTake: false,
      reason: "Error checking leave balance",
    };
  }
}

/**
 * Get pending leave requests for admin approval
 */
export async function getPendingLeaveRequests(): Promise<
  (LeaveRequest & { id: string; userName: string; userEmail: string })[]
> {
  try {
    const leaveRequests = await queryCollection<Omit<LeaveRequest, "id">>(
      "leaveRequests",
      "status",
      "pending"
    );

    const enrichedRequests = await Promise.all(
      leaveRequests.map(async (lr) => {
        try {
          const user = await getDoc<{ name: string; email: string }>(
            "users",
            lr.userId
          );
          return {
            ...lr,
            id: lr.id || "",
            userName: user?.name || "Unknown",
            userEmail: user?.email || "unknown@example.com",
          };
        } catch {
          return {
            ...lr,
            id: lr.id || "",
            userName: "Unknown",
            userEmail: "unknown@example.com",
          };
        }
      })
    );

    return enrichedRequests;
  } catch (error) {
    console.error("Error getting pending leave requests:", error);
    return [];
  }
}

/**
 * Get leave history for an employee
 */
export async function getLeaveHistory(
  userId: string,
  limit: number = 10
): Promise<(LeaveRequest & { id: string })[]> {
  try {
    const leaveRequests = await queryCollection<Omit<LeaveRequest, "id">>(
      "leaveRequests",
      "userId",
      userId,
      "-postedOn"
    );

    return leaveRequests.slice(0, limit) as (LeaveRequest & { id: string })[];
  } catch (error) {
    console.error("Error getting leave history:", error);
    return [];
  }
}

/**
 * Validate leave request doesn't overlap with existing approved leaves/WFH
 */
export async function checkLeaveOverlaps(
  userId: string,
  fromDate: string,
  toDate: string,
  excludeLeaveId?: string
): Promise<{ hasOverlap: boolean; overlappingWith?: LeaveRequest & { id: string } }> {
  try {
    const leaveRequests = await queryCollection<Omit<LeaveRequest, "id">>(
      "leaveRequests",
      "userId",
      userId
    );

    const requestFromDate = new Date(fromDate);
    const requestToDate = new Date(toDate);

    for (const existingLeave of leaveRequests) {
      if (existingLeave.status === "rejected") continue;
      if (excludeLeaveId && existingLeave.id === excludeLeaveId) continue;

      const existingFrom = new Date(existingLeave.fromDate);
      const existingTo = new Date(existingLeave.toDate);

      if (!(requestToDate < existingFrom || requestFromDate > existingTo)) {
        return {
          hasOverlap: true,
          overlappingWith: existingLeave as LeaveRequest & { id: string },
        };
      }
    }

    return { hasOverlap: false };
  } catch (error) {
    console.error("Error checking leave overlaps:", error);
    return { hasOverlap: false };
  }
}

/**
 * Notify admin about a new WFH request via email
 */
export async function notifyAdminAboutWfhRequest(
  wfhRequest: WfhRequest & { id: string },
  employeeName: string,
  employeeEmail: string,
  adminEmail: string,
  baseUrl: string
): Promise<boolean> {
  try {
    const approveToken = await createApprovalToken(
      wfhRequest.id,
      wfhRequest.userId,
      employeeEmail
    );
    const rejectToken = await createApprovalToken(
      wfhRequest.id,
      wfhRequest.userId,
      employeeEmail
    );

    const approveUrl = `${baseUrl}/api/leave/action?token=${approveToken}&action=approve&type=wfh`;
    const rejectUrl = `${baseUrl}/api/leave/action?token=${rejectToken}&action=reject&type=wfh`;

    return await sendWfhApprovalEmail({
      employeeName,
      employeeEmail,
      fromDate: wfhRequest.fromDate,
      toDate: wfhRequest.toDate,
      reason: wfhRequest.reason,
      adminEmail,
      approveUrl,
      rejectUrl,
    });
  } catch (error) {
    console.error("Error notifying admin about WFH request:", error);
    return false;
  }
}

/**
 * Process WFH approval/rejection action from email token
 */
export async function processWfhAction(
  token: string,
  action: "approve" | "reject",
  adminName: string
): Promise<{
  success: boolean;
  wfhRequestId?: string;
  employeeName?: string;
  fromDate?: string;
  toDate?: string;
  reason?: string;
}> {
  try {
    const tokenData = await validateAndUseToken(token, action);
    if (!tokenData) {
      return { success: false };
    }

    const wfhRequest = await getDoc<Omit<WfhRequest, "id">>(
      "wfhRequests",
      tokenData.leaveRequestId,
      true
    );
    if (!wfhRequest || (wfhRequest.status && wfhRequest.status !== "pending")) {
      return { success: false };
    }

    const policiesDoc = await getDoc<Policies>("policies", "default", true);
    const bankHolidays = policiesDoc?.bankHolidays || [];
    const companyHolidays = policiesDoc?.companyHolidays || [];
    const workingDays = countWorkingDays(
      wfhRequest.fromDate,
      wfhRequest.toDate,
      bankHolidays,
      companyHolidays
    );
    const newStatus = action === "approve" ? "approved" : "rejected";
    const appliedPresent = newStatus === "approved" ? workingDays : 0;

    await updateDoc("wfhRequests", tokenData.leaveRequestId, {
      status: newStatus,
      appliedPresent,
      reviewedBy: adminName,
      reviewedAt: new Date().toISOString(),
    });

    const user = await getDoc<User>("users", wfhRequest.userId, true);
    const employeeDisplayName = user?.name || "Employee";
    const employeeCode = user?.employeeCode || user?.empCode;

    if (newStatus === "approved" && user?.name) {
      await adjustMonthlyAttendanceForRange({
        userName: user.name,
        employeeCode,
        fromDate: wfhRequest.fromDate,
        toDate: wfhRequest.toDate,
        bankHolidays,
        companyHolidays,
        totalLeavesDelta: 0,
        totalAbsentDelta: 0,
        totalPresentDelta: appliedPresent,
      });
      await applyWfhDailyStatusAcrossMonths({
        userName: user.name,
        employeeCode,
        fromDate: wfhRequest.fromDate,
        toDate: wfhRequest.toDate,
        bankHolidays,
        companyHolidays,
      });
    }

    try {
      await sendWfhStatusEmail(
        employeeDisplayName,
        tokenData.userEmail || user?.email || "",
        wfhRequest.fromDate,
        wfhRequest.toDate,
        newStatus as "approved" | "rejected",
        adminName
      );
    } catch (mailErr) {
      console.warn("Failed to send WFH status email:", mailErr);
    }

    await recordAuditLog({
      editorId: "email-action",
      editorName: adminName,
      employeeCode: user?.employeeCode || user?.empCode || "—",
      employeeName: employeeDisplayName,
      date: `${wfhRequest.fromDate} to ${wfhRequest.toDate}`,
      field: "WFH Request",
      fromState: wfhRequest.status || "pending",
      toState: newStatus,
      changeType: "summary",
    });

    return {
      success: true,
      wfhRequestId: tokenData.leaveRequestId,
      employeeName: employeeDisplayName,
      fromDate: wfhRequest.fromDate,
      toDate: wfhRequest.toDate,
      reason: wfhRequest.reason,
    };
  } catch (error) {
    console.error("Error processing WFH action:", error);
    return { success: false };
  }
}

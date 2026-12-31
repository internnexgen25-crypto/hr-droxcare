import { promises as fs } from "fs";
import path from "path";
import { getCollection, updateDoc } from "@/lib/localdb";
import { ensurePayslipsForAllEmployees, getGroupedPayslips, PayslipRecord } from "@/lib/payroll";
import { createPayslipPdfBytes } from "@/lib/payslipGenerator";
import { mapPayslipRecordToPdfInput } from "@/lib/payslipMapping";
import { createEmployeeReportPdfBytes } from "@/lib/employeeReportPdf";
import { sendPayslipEmail } from "@/lib/emailService";
import { calculateEmployeeLeaveStats } from "@/lib/leaveCalculation";
import {
  fuzzySalaryNameMatch,
  getEmployeeSalarySummary,
  normalizeSalaryName,
  resolveConfiguredEmployeeEmail,
} from "@/lib/salaryBreakdown";
import {
  mergeNormalizedAttendanceRecords,
  normalizeAttendanceName,
  safeLeavesCount,
} from "@/lib/attendanceCount";
import {
  formatPayslipMonthKey,
  formatPayslipMonthLabel,
} from "@/lib/payslipScheduleUtils";
import type { LeaveRequest, Policies, User, WfhRequest } from "@/lib/types";
import type { MonthlyAttendanceData } from "@/types/attendance";

export interface DispatchPayslipsOptions {
  year: number;
  month: number; // 1-12
  sendEmail?: boolean;
  excludeExEmployees?: boolean;
  onlyIfNotSent?: boolean;
  triggerSource?: "cron" | "manual";
}

export interface GeneratedPayslipSummary {
  employeeId: string;
  employeeName: string;
  status: "success" | "error";
  message?: string;
  pdfSize?: number;
  error?: string;
}

export interface PayslipEmailResultEntry {
  employeeName: string;
  employeeEmail: string;
  sent: boolean;
  skipped?: boolean;
  error?: string;
}

export interface DispatchPayslipsResult {
  success: boolean;
  monthLabel: string;
  monthKey: string;
  totalPayslips: number;
  generatedCount: number;
  failedCount: number;
  sentCount: number;
  skippedCount: number;
  generatedPayslips: GeneratedPayslipSummary[];
  emailResults: PayslipEmailResultEntry[];
  message: string;
}

type PayslipEmailLogDoc = {
  id: string;
  monthLabel: string;
  monthKey: string;
  employeeId: string;
  employeeName: string;
  employeeEmail: string;
  sent: boolean;
  sentAt: string;
  triggerSource: "cron" | "manual";
};

function sanitizeDocKey(value: string): string {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "") || "unknown";
}

function matchUserForPayslip(
  record: PayslipRecord,
  users: Array<User & { id: string }>
): (User & { id: string }) | undefined {
  const recNameNorm = normalizeSalaryName(record.employeeName || "");
  const recCodeNorm = normalizeSalaryName(String(record.employeeCode ?? ""));
  const hasRealCode =
    Boolean(recCodeNorm) && recCodeNorm !== "—" && recCodeNorm !== "-";

  return (
    users.find((u) => u.id === record.employeeId) ??
    (hasRealCode
      ? users.find(
          (u) =>
            normalizeSalaryName(String(u.employeeCode ?? u.empCode ?? "")) ===
            recCodeNorm
        )
      : undefined) ??
    users.find((u) => normalizeSalaryName(u.name || "") === recNameNorm) ??
    users.find((u) => fuzzySalaryNameMatch(u.name || "", record.employeeName || ""))
  );
}

async function loadDroxcareLogoBytes(): Promise<Uint8Array | null> {
  try {
    const logoPath = path.join(process.cwd(), "public", "droxcare-logo.png");
    const buffer = await fs.readFile(logoPath);
    return new Uint8Array(buffer);
  } catch {
    return null;
  }
}

/**
 * Generates (or refreshes) monthly payslips & Droxcare Employee Reports for a given month,
 * renders both PDFs, and dispatches them via email to eligible active employees.
 */
export async function dispatchMonthlyPayslips(
  options: DispatchPayslipsOptions
): Promise<DispatchPayslipsResult> {
  const {
    year,
    month,
    sendEmail = true,
    excludeExEmployees = true,
    onlyIfNotSent = false,
    triggerSource = "manual",
  } = options;

  const monthLabel = formatPayslipMonthLabel(year, month);
  const monthKey = formatPayslipMonthKey(year, month);

  const policiesList = await getCollection<Policies & { id?: string }>("policies", undefined, true);
  const policyDoc = policiesList[0] ?? null;
  const payrollConfig: Record<string, number> = {};
  if (policyDoc) {
    if (typeof policyDoc.hraRate === "number") payrollConfig.hraRate = policyDoc.hraRate;
    if (typeof policyDoc.daRate === "number") payrollConfig.daRate = policyDoc.daRate;
    if (typeof policyDoc.allowanceRate === "number") payrollConfig.allowanceRate = policyDoc.allowanceRate;
    if (typeof policyDoc.pfRate === "number") payrollConfig.pfRate = policyDoc.pfRate;
    if (typeof policyDoc.taxRate === "number") payrollConfig.taxRate = policyDoc.taxRate;
  }

  // Ensure every employee's payslip reflects latest attendance & policy rules before dispatching
  await ensurePayslipsForAllEmployees(monthLabel, payrollConfig);
  const grouped = await getGroupedPayslips({ skipEnsure: true });
  const targetGroup = grouped.find((g) => g.monthLabel === monthLabel);
  const monthPayslips = targetGroup?.records ?? [];

  if (monthPayslips.length === 0) {
    const msg = `No payslips found for ${monthLabel} (upload monthly attendance or verify active staff first).`;
    await updateDoc("payslipDispatchRuns", sanitizeDocKey(monthKey), {
      monthLabel,
      monthKey,
      inProgress: false,
      lastRunAt: new Date().toISOString(),
      triggerSource,
      totalPayslips: 0,
      sentCount: 0,
      skippedCount: 0,
      failedCount: 0,
      message: msg,
    });
    return {
      success: false,
      monthLabel,
      monthKey,
      totalPayslips: 0,
      generatedCount: 0,
      failedCount: 0,
      sentCount: 0,
      skippedCount: 0,
      generatedPayslips: [],
      emailResults: [],
      message: msg,
    };
  }

  const [users, monthlyAttendance, leaves, wfhRequests, emailLogs, logoBytes] =
    await Promise.all([
      getCollection<User & { id: string }>("users", undefined, true),
      getCollection<MonthlyAttendanceData>("monthlyAttendance", undefined, true),
      getCollection<LeaveRequest & { id: string }>("leaveRequests", undefined, true),
      getCollection<WfhRequest & { id: string }>("wfhRequests", undefined, true),
      getCollection<PayslipEmailLogDoc>("payslipEmailLogs", undefined, true),
      loadDroxcareLogoBytes(),
    ]);

  const sortedMonths = [...monthlyAttendance].sort(
    (a, b) =>
      new Date(`01 ${a.monthLabel}`).getTime() -
      new Date(`01 ${b.monthLabel}`).getTime()
  );

  const sentLogByDocId = new Map<string, PayslipEmailLogDoc>();
  for (const log of emailLogs) {
    if (log?.id && log.sent) {
      sentLogByDocId.set(log.id, log);
    }
  }

  const generatedPayslips: GeneratedPayslipSummary[] = [];
  const emailResults: PayslipEmailResultEntry[] = [];

  const processEmployeeRecord = async (record: PayslipRecord) => {
    try {
      const matchedUser = matchUserForPayslip(record, users);
      const isExcludedAdmin = matchedUser?.role === "admin";
      const isExcludedExEmployee =
        excludeExEmployees && matchedUser?.isExEmployee === true;

      if (isExcludedAdmin || isExcludedExEmployee) {
        if (sendEmail) {
          emailResults.push({
            employeeName: record.employeeName,
            employeeEmail: matchedUser?.email || "",
            sent: false,
            skipped: true,
            error: isExcludedExEmployee
              ? "Skipped ex-employee from payslip email dispatch"
              : "Skipped admin account",
          });
        }
        return;
      }

      const pdfInput = mapPayslipRecordToPdfInput(record);
      const pdfBytes = await createPayslipPdfBytes(pdfInput);

      generatedPayslips.push({
        employeeId: record.employeeId,
        employeeName: record.employeeName,
        status: "success",
        message: `Generated payslip for ${monthLabel}`,
        pdfSize: pdfBytes.length,
      });

      if (!sendEmail) return;

      const employeeEmail =
        matchedUser?.email?.trim() ||
        resolveConfiguredEmployeeEmail(record.employeeName) ||
        "";
      if (!employeeEmail || !employeeEmail.includes("@")) {
        emailResults.push({
          employeeName: record.employeeName,
          employeeEmail: "",
          sent: false,
          skipped: true,
          error: "Employee email not found",
        });
        return;
      }

      const empKey = matchedUser?.id || record.employeeId || record.employeeName;
      const logDocId = `${sanitizeDocKey(monthKey)}_${sanitizeDocKey(empKey)}`;

      if (onlyIfNotSent && sentLogByDocId.has(logDocId)) {
        emailResults.push({
          employeeName: record.employeeName,
          employeeEmail,
          sent: false,
          skipped: true,
          error: `Already dispatched for ${monthLabel}`,
        });
        return;
      }

      const targetName = matchedUser?.name || record.employeeName;
      const empNameNorm = normalizeAttendanceName(targetName);

      const monthlyRows = sortedMonths
        .map((m) => {
          const rec = mergeNormalizedAttendanceRecords(
            m.records || [],
            m.monthLabel
          ).find((r) => normalizeAttendanceName(r.employeeName) === empNameNorm);
          if (!rec) return null;
          const wfhCount = Array.isArray(rec.daily)
            ? rec.daily.filter((d) => d.status === "wfh").length
            : 0;
          return {
            monthLabel: m.monthLabel,
            present: Number(rec.present) || 0,
            leaves: safeLeavesCount(rec, m.monthLabel),
            absent: Number(rec.absent) || 0,
            wfh: wfhCount,
          };
        })
        .filter((r): r is NonNullable<typeof r> => r !== null);

      const empLeaves = matchedUser?.id
        ? leaves
            .filter((l) => !l.adminHidden && l.userId === matchedUser.id)
            .sort(
              (a, b) =>
                new Date(b.fromDate).getTime() - new Date(a.fromDate).getTime()
            )
        : [];

      const empWfh = matchedUser?.id
        ? wfhRequests
            .filter((w) => !w.adminHidden && w.userId === matchedUser.id)
            .sort(
              (a, b) =>
                new Date(b.fromDate).getTime() - new Date(a.fromDate).getTime()
            )
        : [];

      const leaveStats = calculateEmployeeLeaveStats({
        employeeName: targetName,
        userId: matchedUser?.id,
        userTotalLeaves: matchedUser?.totalLeaves,
        policies: policyDoc,
        monthlyAttendance,
        leaveRequests: leaves,
        targetYear: year,
      });

      const salarySummary = getEmployeeSalarySummary(
        matchedUser ?? {
          id: record.employeeId,
          name: record.employeeName,
          employeeCode: record.employeeCode,
        }
      );

      let reportPdfBytes: Uint8Array | undefined;
      try {
        reportPdfBytes = await createEmployeeReportPdfBytes({
          employee: {
            id: matchedUser?.id || record.employeeId,
            name: targetName,
            employeeCode:
              matchedUser?.employeeCode ||
              matchedUser?.empCode ||
              record.employeeCode ||
              "—",
            email: employeeEmail,
            phone: matchedUser?.phone || "—",
            role: matchedUser?.role || "employee",
            designation:
              matchedUser?.designation || record.designation || "Employee",
            department:
              matchedUser?.department || record.department || "General",
            dateOfJoining:
              matchedUser?.dateOfJoining ||
              matchedUser?.doj ||
              record.doj ||
              "—",
            bankAccount:
              matchedUser?.bankAccount || record.bankAccount || "—",
            ifscCode: matchedUser?.ifscCode || record.ifscCode || "—",
            isExEmployee: matchedUser?.isExEmployee,
            exEmployeeAt: matchedUser?.exEmployeeAt,
            exEmployeeReason: matchedUser?.exEmployeeReason,
            photoUrl: matchedUser?.photoUrl,
          },
          salarySummary: {
            basic: salarySummary.basic,
            hra: salarySummary.hra,
            otherAllowances: salarySummary.otherAllowances,
            totalMonthlySalary: salarySummary.totalMonthlySalary,
          },
          leaveStats,
          monthlyRows,
          leaves: empLeaves,
          wfhRequests: empWfh,
          reportYear: year,
          logoBytes,
        });
      } catch (reportErr) {
        console.warn(
          `Employee report PDF warning for ${record.employeeName}:`,
          reportErr
        );
      }

      const emailResult = await sendPayslipEmail({
        employeeName: record.employeeName,
        employeeEmail,
        monthLabel: record.monthLabel,
        employeeCode: record.employeeCode,
        designation:
          matchedUser?.designation || record.designation || "Employee",
        department:
          matchedUser?.department || record.department || "General",
        baseSalary: record.basicSalary,
        grossSalary: record.earnings?.grossSalary ?? 0,
        netSalary: record.netSalary,
        deductions: record.deductions?.totalDeductions ?? 0,
        presentDays: record.attendance?.presentDays ?? 0,
        leaveDays: record.attendance?.leaveDays ?? 0,
        lopDays: record.attendance?.absentDays ?? 0,
        workingDays: record.attendance?.totalWorkingDays ?? 0,
        leavesRemaining: leaveStats.annualRemaining,
        annualLimit: leaveStats.annualLimit,
        reportYear: year,
        pdfBytes,
        reportPdfBytes,
      });

      if (emailResult.success) {
        const sentDoc: Omit<PayslipEmailLogDoc, "id"> = {
          monthLabel,
          monthKey,
          employeeId: empKey,
          employeeName: record.employeeName,
          employeeEmail,
          sent: true,
          sentAt: new Date().toISOString(),
          triggerSource,
        };
        await updateDoc("payslipEmailLogs", logDocId, sentDoc);
        sentLogByDocId.set(logDocId, { id: logDocId, ...sentDoc });
      }

      emailResults.push({
        employeeName: record.employeeName,
        employeeEmail,
        sent: emailResult.success,
        error: emailResult.error,
      });
    } catch (empError) {
      generatedPayslips.push({
        employeeId: record.employeeId,
        employeeName: record.employeeName,
        status: "error",
        error:
          empError instanceof Error
            ? empError.message
            : "PDF generation failed",
      });
    }
  };

  // Process in bounded concurrent batches so larger rosters complete well within serverless timeouts
  const CONCURRENCY = 4;
  for (let i = 0; i < monthPayslips.length; i += CONCURRENCY) {
    const batch = monthPayslips.slice(i, i + CONCURRENCY);
    await Promise.all(batch.map((record) => processEmployeeRecord(record)));
  }

  const generatedCount = generatedPayslips.filter(
    (p) => p.status === "success"
  ).length;
  const failedCount = generatedPayslips.filter(
    (p) => p.status === "error"
  ).length;
  const sentCount = emailResults.filter((r) => r.sent).length;
  const skippedCount = emailResults.filter((r) => !r.sent && r.skipped).length;
  const emailFailCount = emailResults.filter(
    (r) => !r.sent && !r.skipped
  ).length;

  const message = sendEmail
    ? `Processed ${monthLabel}: ${sentCount} emailed, ${skippedCount} skipped, ${emailFailCount} failed.`
    : `Generated ${generatedCount} payslips for ${monthLabel}.`;

  if (sendEmail) {
    await updateDoc("payslipDispatchRuns", sanitizeDocKey(monthKey), {
      monthLabel,
      monthKey,
      inProgress: false,
      lastRunAt: new Date().toISOString(),
      triggerSource,
      totalPayslips: monthPayslips.length,
      sentCount,
      skippedCount,
      failedCount: emailFailCount + failedCount,
      message,
    });
  }

  return {
    success: true,
    monthLabel,
    monthKey,
    totalPayslips: monthPayslips.length,
    generatedCount,
    failedCount,
    sentCount,
    skippedCount,
    generatedPayslips,
    emailResults,
    message,
  };
}

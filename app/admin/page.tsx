"use client";

import React, { useEffect, useState, useCallback, Fragment } from "react";
import { useRouter } from "next/navigation";
import { AttendanceLog, User, Attendance, LeaveRequest, Policies, WfhRequest, ResignationRequest } from "@/lib/types";
import { createPayslipPdfBytes } from "@/lib/payslipGenerator";
import { isPredefinedBankHoliday } from "@/lib/bankHolidays";
import HolidayCalendar from "@/app/components/HolidayCalendar";
import PartyPopperOverlay from "@/app/components/PartyPopperOverlay";
import AttendanceDonutChart from "@/app/components/AttendanceDonutChart";
import AttendanceStatusBar from "@/app/components/AttendanceStatusBar";
import MiniScheduleCalendar from "@/app/components/MiniScheduleCalendar";
import EmployeeCalendarModal from "@/app/components/EmployeeCalendarModal";
import DroxcareLogo from "@/app/components/DroxcareLogo";
import DroxcareLoader from "@/app/components/DroxcareLoader";
import TriangularAmbientBg from "@/app/components/TriangularAmbientBg";
import { InstallAppButton } from "@/app/components/PwaInstallControl";
import { ChangePasswordCard } from "@/app/components/ChangePasswordCard";
import { AdminSignatureCard } from "@/app/components/AdminSignatureCard";
import { EmployeeDocumentsAndLettersPanel } from "@/app/components/EmployeeDocumentsAndLettersPanel";
import { OfferLettersManagementPanel } from "@/app/components/OfferLettersManagementPanel";
import { SalarySheetPanel } from "@/app/components/SalarySheetPanel";
import BiometricSyncPanel from "@/app/components/BiometricSyncPanel";
import {
  DOCUMENT_TYPE_LABELS,
  MAX_DOCUMENTS_PER_EMPLOYEE,
  prepareDocumentForUpload,
} from "@/lib/documentClientUtils";
import type { EmployeeDocumentType, EmploymentType } from "@/lib/types";
import { collectAllEmployeeCodes, generateNextEmployeeCode } from "@/lib/employeeCode";
import { AttendanceDayEntry, AttendanceRecord, MonthlyAttendanceData, YearHistoryEntry } from "@/types/attendance";
import { parseAttendanceFile } from "@/utils/attendanceParser";
import type { PayslipMonthGroup, PayslipRecord } from "@/lib/payroll";
import { mapPayslipRecordToPdfInput } from "@/lib/payslipMapping";
import { DEFAULT_PAYROLL_CONFIG } from "@/lib/payrollConfig";
import { getEmployeeSalarySummary, resolveConfiguredEmployeeEmail, resolveEmployeeInHandSalary, scaleSalaryComponents } from "@/lib/salaryBreakdown";
import { sortAndFilterBySearch } from "@/lib/searchSort";
import { calculateEmployeeLeaveStats } from "@/lib/leaveCalculation";
import { createEmployeeReportPdfBytes } from "@/lib/employeeReportPdf";
import { createMonthlyAttendanceReportPdfBytes, fetchPublicAssetBytes } from "@/lib/attendanceReportPdf";
import { compareEmployeeCodes, computeCountsFromDaily, isValidAttendanceEmployeeRow, matchAttendanceRecordToUser, mergeNormalizedAttendanceRecords, normalizeAttendanceName, resolveAttendanceRecordsWithUsers, resolveFallbackEmployeeCode, safeLeavesCount } from "@/lib/attendanceCount";
import { computeAttendanceFlagSummary } from "@/lib/attendanceFlags";
import { getNextAutoPayslipScheduleLabel } from "@/lib/payslipScheduleUtils";
import { formatHolidayDateDisplay } from "@/lib/holidayScheduleUtils";
import { hasEmployeeLeftBeforeMonth } from "@/lib/exEmployeeUtils";
import { computeDefaultResignationTransition, formatResignationDateDisplay, previousDayYmd } from "@/lib/resignationUtils";
import { isKrunalOfferAdmin } from "@/lib/offerValidity";
import {
  computeAdjustedSalaryPackage,
  computePercentageOrFixedAmount,
  type AdjustmentMode,
} from "@/lib/salaryAdjustment";

type Tab = "dashboard" | "employees" | "ex-employees" | "payslip" | "attendance" | "leaves" | "wfh" | "resignations" | "policies" | "logs" | "history" | "add-employee" | "offers" | "salary-sheet" | "profile";
type EditableDayStatus = "present" | "absent" | "leave" | "wfh" | "halfday";
type LeaveType = "SL" | "PL" | "CL";

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 100) return 100;
  return value;
}

// ─── Month range helpers ──────────────────────────────────────────────────────
type AttRec = {
  employeeCode: string; employeeName: string;
  present: number; absent: number; leaves: number;
  daily?: { date: string; time: string; status: string }[];
};

function normalizeName(value: string): string {
  return normalizeAttendanceName(value);
}

const KNOWN_EXISTING_STAFF = new Set([
  "akshay parakh",
  "akshay admin",
  "juhi singh",
  "vijaya",
  "akansha",
  "priya tiwari",
  "vishal shau",
  "vishal sahu",
  "ravindra morya",
  "ketan sir",
  "maid",
  "jenil sir",
  "hasmukh bhai",
  "krunal",
  "krunal admin",
  "raj ranka",
  "raj admin",
  "nilesh mistry",
  "abhishek mishra",
  "priya sharma",
  "sunny",
  "sunny s.gupta",
  "shweta tiwari",
  "vaishali vemdala",
  "anaya dhuri",
  "anaya anand dhuri",
  "dharam",
  "dharam mehera",
  "dharam mehra",
  "kunal poojari",
  "pandurang",
  "pandurang r. darute",
  "pralhad",
  "pralhad bhiku khot",
  "amol halde",
  "amol ramchandra halde",
  "yash parmar",
  "neel chothani",
  "jinansh shah",
  "kamlesh dwarkadas muni",
  "devarsh kamlesh muni",
  "jash bharat chothani",
  "intern@employee",
  "intern admin",
]);

/**
 * Get "safe" leave count for one attendance record in a given month.
 * - If daily entries exist, counts status === "leave" + 0.5 × "halfday" (most accurate).
 * - Otherwise caps the raw `leaves` summary to days-in-month (prevents anomalous inflated values).
 */
function safeLeaves(rec: AttRec, monthLabel: string): number {
  return safeLeavesCount(rec, monthLabel);
}

/**
 * Resolve the annual leave limit for an employee.
 * Priority: policies.annualLeaves (if > 0) -> employee's totalLeaves -> 22.
 */
function getLeaveLimit(emp: { totalLeaves?: number } | null | undefined, policiesAnnual: number | null | undefined): number {
  if (typeof policiesAnnual === "number" && policiesAnnual > 0) return policiesAnnual;
  if (typeof emp?.totalLeaves === "number" && emp.totalLeaves > 0) return emp.totalLeaves;
  return 22;
}

function mergeAttendanceRecords(records: AttRec[], monthLabel = "", knownUsers: Omit<User, "password">[] = []): AttRec[] {
  if (knownUsers.length > 0) {
    return resolveAttendanceRecordsWithUsers(records || [], knownUsers, monthLabel);
  }
  const validOnly = (records || []).filter((r) =>
    isValidAttendanceEmployeeRow({ employeeName: r.employeeName, employeeCode: r.employeeCode })
  );
  return mergeNormalizedAttendanceRecords(validOnly, monthLabel);
}

function generateAllMonths(uploaded: { monthLabel: string }[]): string[] {
  const now = new Date();
  const currentLabel = now.toLocaleString("en-US", { month: "short" }) + " " + now.getFullYear();
  if (uploaded.length === 0) return [currentLabel];
  const parseLabel = (label: string) => new Date("01 " + label);
  const sorted = [...uploaded].sort(
    (a, b) => parseLabel(a.monthLabel).getTime() - parseLabel(b.monthLabel).getTime()
  );
  const first = parseLabel(sorted[0].monthLabel);
  const end = new Date(now.getFullYear(), now.getMonth(), 1);
  const months: string[] = [];
  const cur = new Date(first.getFullYear(), first.getMonth(), 1);
  while (cur <= end) {
    months.push(cur.toLocaleString("en-US", { month: "short" }) + " " + cur.getFullYear());
    cur.setMonth(cur.getMonth() + 1);
  }
  return months;
}

function getEffectiveRecords(monthLabel: string, uploaded: { monthLabel: string; records: AttRec[] }[]): AttRec[] {
  const real = uploaded.find((m) => m.monthLabel === monthLabel);
  if (real) return mergeAttendanceRecords(real.records, monthLabel);
  const parseLabel = (label: string) => new Date("01 " + label).getTime();
  const targetTime = parseLabel(monthLabel);
  const prev = [...uploaded]
    .filter((m) => parseLabel(m.monthLabel) < targetTime)
    .sort((a, b) => parseLabel(b.monthLabel) - parseLabel(a.monthLabel))[0];
  if (!prev) return [];
  return mergeAttendanceRecords(prev.records, prev.monthLabel).map((r) => ({
    employeeCode: r.employeeCode,
    employeeName: r.employeeName,
    present: 0,
    absent: 0,
    leaves: 0,
  }));
}

function formatMonthLabel(date: Date): string {
  return date.toLocaleString("en-US", { month: "short" }) + " " + date.getFullYear();
}

function monthValueToLabel(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (trimmed.includes("-")) {
    const [year, month] = trimmed.split("-");
    if (!year || !month) return "";
    const date = new Date(Number(year), Number(month) - 1, 1);
    return formatMonthLabel(date);
  }
  const parsed = new Date("01 " + trimmed.replace(/,/g, ""));
  if (Number.isNaN(parsed.getTime())) return "";
  return formatMonthLabel(parsed);
}

function monthLabelToInputValue(label: string): string {
  const parsed = new Date("01 " + label);
  if (Number.isNaN(parsed.getTime())) return "";
  return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, "0")}`;
}

function toDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function parseMonthLabel(label: string): { year: number; monthIndex: number; daysInMonth: number; monthName: string } | null {
  const trimmed = label.trim().replace(/\s+/g, " ");
  if (!trimmed) return null;

  // Prefer deterministic parsing for labels like "Apr 2026".
  const parts = trimmed.split(" ");
  if (parts.length >= 2) {
    const monthToken = parts[0].toLowerCase().slice(0, 3);
    const yearToken = parts[1];
    const year = Number(yearToken);
    const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    const monthIndex = months.indexOf(monthToken);
    if (monthIndex >= 0 && Number.isFinite(year)) {
      const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
      const monthName = new Date(year, monthIndex, 1).toLocaleString("en-US", { month: "long" });
      return { year, monthIndex, daysInMonth, monthName };
    }
  }

  // Fallback: attempt Date parsing.
  const parsed = new Date("01 " + trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  const year = parsed.getFullYear();
  const monthIndex = parsed.getMonth();
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const monthName = new Date(year, monthIndex, 1).toLocaleString("en-US", { month: "long" });
  return { year, monthIndex, daysInMonth, monthName };
}

function addRangeToSet(set: Set<string>, fromDate?: string, toDate?: string) {
  if (!fromDate || !toDate) return;
  const start = new Date(fromDate + "T00:00:00");
  const end = new Date(toDate + "T00:00:00");
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return;
  const cur = new Date(start);
  while (cur <= end) {
    set.add(toDateKey(cur));
    cur.setDate(cur.getDate() + 1);
  }
}

function getPayslipWindowInfo(now: Date = new Date()): {
  payslipMonthInputValue: string;
  payslipMonthLabel: string;
} {
  const previousMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const payslipMonthInputValue = `${previousMonth.getFullYear()}-${String(previousMonth.getMonth() + 1).padStart(2, "0")}`;
  return {
    payslipMonthInputValue,
    payslipMonthLabel: formatMonthLabel(previousMonth),
  };
}

export default function AdminPage() {
  const router = useRouter();
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>("dashboard");
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [globalSearch, setGlobalSearch] = useState("");
  const [searchDropdownOpen, setSearchDropdownOpen] = useState(false);
  const [calendarModalEmp, setCalendarModalEmp] = useState<{
    name: string;
    code: string;
    userId?: string;
  } | null>(null);

  // Employees
  const [employees, setEmployees] = useState<Omit<User, "password">[]>([]);
  const [loadingEmployees, setLoadingEmployees] = useState(false);
  const [editingUser, setEditingUser] = useState<{
    id: string;
    name: string;
    basicSalary: number;
    hra: number;
    otherAllowances: number;
    salary: number;
    totalLeaves: number;
  } | null>(null);
  const [savingUser, setSavingUser] = useState(false);

  // Attendance Upload
  const [monthlyAttendance, setMonthlyAttendance] = useState<MonthlyAttendanceData[]>([]);
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);
  const [attendanceUploadMsg, setAttendanceUploadMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [parsingFile, setParsingFile] = useState(false);
  const [attendanceSearch, setAttendanceSearch] = useState("");
  const [exportingAttendanceReport, setExportingAttendanceReport] = useState(false);
  const [sendingAttendanceEmails, setSendingAttendanceEmails] = useState(false);

  // Employees tab
  const [empMonthFilter, setEmpMonthFilter] = useState<string | null>(null);

  // Payslip tab
  const [payslipMonthValue, setPayslipMonthValue] = useState<string>(() => getPayslipWindowInfo().payslipMonthInputValue);
  const [payslipGroups, setPayslipGroups] = useState<PayslipMonthGroup[]>([]);
  const [sendingPayslipEmails, setSendingPayslipEmails] = useState(false);
  const [payslipEmailMsg, setPayslipEmailMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [autoDispatchStatus, setAutoDispatchStatus] = useState<{
    targetMonthLabel: string;
    windowDue: boolean;
    smtpConfigured: boolean;
    cronSecretConfigured: boolean;
    lastRun: {
      sentCount?: number;
      skippedCount?: number;
      failedCount?: number;
      totalPayslips?: number;
      lastRunAt?: string;
      inProgress?: boolean;
      message?: string;
    } | null;
  } | null>(null);
  const [runningAutoCatchup, setRunningAutoCatchup] = useState(false);
  const [autoCatchupAttempted, setAutoCatchupAttempted] = useState(false);

  // Month deletion confirm
  const [deletingMonth, setDeletingMonth] = useState<string | null>(null);
  const [deletingMonthInProgress, setDeletingMonthInProgress] = useState(false);

  // Employee deletion confirm
  const [deletingEmp, setDeletingEmp] = useState<{ empCode: string; empName: string; userId?: string; email?: string } | null>(null);
  const [deletingEmpInProgress, setDeletingEmpInProgress] = useState(false);

  // Ex-Employee management
  const [exEmployeeTarget, setExEmployeeTarget] = useState<{
    user: Omit<User, "password">;
    date: string;
    reason: string;
    confirmText: string;
  } | null>(null);
  const [markingExEmployee, setMarkingExEmployee] = useState(false);
  const [exEmpSectionTab, setExEmpSectionTab] = useState<"directory" | "leaves" | "wfh">("directory");
  const [exEmpSearch, setExEmpSearch] = useState("");
  const [rejoiningFromExEmp, setRejoiningFromExEmp] = useState<Omit<User, "password"> | null>(null);

  // Employee Details Pop-Up & PDF Report
  const [selectedEmpDetail, setSelectedEmpDetail] = useState<{
    empCode: string;
    empName: string;
    userId?: string;
  } | null>(null);
  const [downloadingEmpReportKey, setDownloadingEmpReportKey] = useState<string | null>(null);
  const [uploadingEmpPhoto, setUploadingEmpPhoto] = useState(false);
  const [adminEmailChange, setAdminEmailChange] = useState<{
    userId: string;
    newEmail: string;
    otpCode: string;
    step: "input" | "verify";
    loading: boolean;
    error: string;
    success: string;
  } | null>(null);

  // Attendance record editing
  const [editingAttRecord, setEditingAttRecord] = useState<{
    monthLabel: string;
    record: AttendanceRecord;
  } | null>(null);
  const [savingAttRecord, setSavingAttRecord] = useState(false);
  const [editingDay, setEditingDay] = useState<{
    dates: string[];
    status: EditableDayStatus;
    leaveType: LeaveType | null;
    previousStatusByDate: Record<string, EditableDayStatus>;
    previousLeaveTypeByDate: Record<string, LeaveType | null>;
  } | null>(null);
  const [isDraggingAttendanceDays, setIsDraggingAttendanceDays] = useState(false);
  const [dragAttendanceDates, setDragAttendanceDates] = useState<string[]>([]);
  const [dragAttendanceStatusByDate, setDragAttendanceStatusByDate] = useState<Record<string, EditableDayStatus>>({});
  const [dragAttendanceLeaveTypeByDate, setDragAttendanceLeaveTypeByDate] = useState<Record<string, LeaveType | null>>({});
  const [savingDayEdit, setSavingDayEdit] = useState(false);

  // Logs
  const [attendanceLogs, setAttendanceLogs] = useState<AttendanceLog[]>([]);
  const [loadingAttendanceLogs, setLoadingAttendanceLogs] = useState(false);
  const [logsSearch, setLogsSearch] = useState("");
  const [logsPage, setLogsPage] = useState(1);
  const LOGS_PER_PAGE = 10;
  const [expandedLogGroups, setExpandedLogGroups] = useState<Set<string>>(new Set());

  // History tab
  const [yearHistory, setYearHistory] = useState<Array<YearHistoryEntry & { id: string }>>([]);
  const [historyYearFilter, setHistoryYearFilter] = useState<number | null>(null);
  const [historyMonthFilter, setHistoryMonthFilter] = useState<string | null>(null);
  const [historySearch, setHistorySearch] = useState("");

  // Global new-year banner
  const [newYearBanner, setNewYearBanner] = useState<string | null>(null);

  // Policies — leave limits drafts
  const [annualLeavesDraft, setAnnualLeavesDraft] = useState<number>(0);
  const [sickLeavesDraft, setSickLeavesDraft] = useState<number>(0);
  const [casualLeavesDraft, setCasualLeavesDraft] = useState<number>(0);
  const [paidLeavesDraft, setPaidLeavesDraft] = useState<number>(0);
  const [savingLeaveLimits, setSavingLeaveLimits] = useState(false);

  // Policies — payroll config drafts (percent values)
  const [hraRateDraft, setHraRateDraft] = useState<number>(DEFAULT_PAYROLL_CONFIG.hraRate * 100);
  const [daRateDraft, setDaRateDraft] = useState<number>(DEFAULT_PAYROLL_CONFIG.daRate * 100);
  const [allowanceRateDraft, setAllowanceRateDraft] = useState<number>(DEFAULT_PAYROLL_CONFIG.allowanceRate * 100);
  const [pfRateDraft, setPfRateDraft] = useState<number>(DEFAULT_PAYROLL_CONFIG.pfRate * 100);
  const [taxRateDraft, setTaxRateDraft] = useState<number>(DEFAULT_PAYROLL_CONFIG.taxRate * 100);
  const [savingPayrollConfig, setSavingPayrollConfig] = useState(false);

  // Leaves
  const [leaves, setLeaves] = useState<LeaveRequest[]>([]);
  const [loadingLeaves, setLoadingLeaves] = useState(false);
  const [updatingLeave, setUpdatingLeave] = useState<string | null>(null);
  const [monthFilter, setMonthFilter] = useState("");
  const [confirmingDeletion, setConfirmingDeletion] = useState<string | null>(null);
  const [rejectingDeletion, setRejectingDeletion] = useState<string | null>(null);
  const [leaveStatusFilter, setLeaveStatusFilter] = useState<"all" | "pending" | "approved" | "rejected" | "deleted">("pending");
  const [leaveTypeFilter, setLeaveTypeFilter] = useState<"all" | "PL" | "SL" | "CL" | "UL">("all");
  const [leaveSearch, setLeaveSearch] = useState("");
  const [leaveYearFilter, setLeaveYearFilter] = useState("");
  const [leaveActionNotice, setLeaveActionNotice] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [selectedLeaveDetail, setSelectedLeaveDetail] = useState<{ userId: string; leave?: LeaveRequest } | null>(null);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [yearResetMsg, setYearResetMsg] = useState("");
  const [showLeaveCalendar, setShowLeaveCalendar] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [showBulkDeleteConfirm, setShowBulkDeleteConfirm] = useState(false);

  // Work From Home
  const [wfhRequests, setWfhRequests] = useState<WfhRequest[]>([]);
  const [loadingWfh, setLoadingWfh] = useState(false);
  const [updatingWfh, setUpdatingWfh] = useState<string | null>(null);
  const [wfhMonthFilter, setWfhMonthFilter] = useState("");
  const [confirmingWfhDeletion, setConfirmingWfhDeletion] = useState<string | null>(null);
  const [rejectingWfhDeletion, setRejectingWfhDeletion] = useState<string | null>(null);
  const [wfhStatusFilter, setWfhStatusFilter] = useState<"all" | "pending" | "approved" | "rejected" | "deleted">("all");
  const [wfhSearch, setWfhSearch] = useState("");
  const [payslipSearch, setPayslipSearch] = useState("");
  const [wfhYearFilter, setWfhYearFilter] = useState("");
  const [showWfhCalendar, setShowWfhCalendar] = useState(false);
  const [wfhBulkDeleting, setWfhBulkDeleting] = useState(false);
  const [showWfhBulkDeleteConfirm, setShowWfhBulkDeleteConfirm] = useState(false);

  // Resignations
  const [resignations, setResignations] = useState<ResignationRequest[]>([]);
  const [loadingResignations, setLoadingResignations] = useState(false);
  const [resignationStatusFilter, setResignationStatusFilter] = useState<"all" | "pending" | "discussion" | "approved" | "rejected" | "withdrawn">("all");
  const [resignationSearch, setResignationSearch] = useState("");
  const [resignationNotice, setResignationNotice] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [resignationActionTarget, setResignationActionTarget] = useState<{
    req: ResignationRequest;
    action: "discussion" | "approved" | "rejected";
    discussionCallAt: string;
    discussionNote: string;
    adminNote: string;
    exEmployeeEffectiveDate: string;
    lastWorkingDate: string;
    confirmText: string;
    otpStep: "form" | "verify";
    otpCode: string;
    otpNotice: { type: "success" | "error"; text: string } | null;
  } | null>(null);
  const [savingResignationAction, setSavingResignationAction] = useState(false);

  // Policies
  const [policies, setPolicies] = useState<Policies | null>(null);
  const [loadingPolicies, setLoadingPolicies] = useState(false);
  const [savingPolicies, setSavingPolicies] = useState(false);
  const [holidayConfirmTarget, setHolidayConfirmTarget] = useState<{
    dateStr: string;
    action: "declared" | "canceled";
    title: string;
  } | null>(null);
  const [holidaySubmitting, setHolidaySubmitting] = useState(false);
  const [holidayStatusMsg, setHolidayStatusMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [partyPopperState, setPartyPopperState] = useState<{
    visible: boolean;
    title: string;
    subtitle: string;
  }>({ visible: false, title: "", subtitle: "" });
  const [testingTomorrowReminder, setTestingTomorrowReminder] = useState(false);

  // Salary Increase Modal
  const [salaryIncreaseEmp, setSalaryIncreaseEmp] = useState<PayslipRecord | null>(null);
  const [salaryIncreasePercent, setSalaryIncreasePercent] = useState<number>(0);
  const [salaryAdjustMode, setSalaryAdjustMode] = useState<AdjustmentMode>("percent");
  const [isUpdatingSalary, setIsUpdatingSalary] = useState(false);

  // ─── Add Employee State & Handlers ─────────────────────────────────────
  const [newEmpForm, setNewEmpForm] = useState({
    name: "",
    employeeCode: "",
    email: "",
    password: "",
    role: "employee" as "employee" | "admin",
    employmentType: "employee" as EmploymentType,
    designation: "",
    department: "Nexgen",
    officeLocation: "Malad West, Mumbai",
    address: "",
    dateOfJoining: new Date().toISOString().split("T")[0],
    basicSalary: 0,
    hra: 0,
    otherAllowances: 0,
    stipend: 0,
    bankAccount: "",
    ifscCode: "",
    totalLeaves: 22,
  });
  const [autoGenerateCode, setAutoGenerateCode] = useState(true);
  const [isSubmittingNewEmp, setIsSubmittingNewEmp] = useState(false);
  const [addEmpError, setAddEmpError] = useState("");
  const [addEmpSuccess, setAddEmpSuccess] = useState<any>(null);
  const [newEmpDocsList, setNewEmpDocsList] = useState<
    Array<{
      uid: string;
      docType: EmployeeDocumentType;
      title: string;
      fileName: string;
      mimeType: string;
      fileSize: number;
      dataUrl: string;
    }>
  >([]);
  const [newEmpDocType, setNewEmpDocType] = useState<EmployeeDocumentType>("aadhaar");
  const [newEmpDocTitle, setNewEmpDocTitle] = useState("");
  const [selectedPendingEmp, setSelectedPendingEmp] = useState<{ name: string; employeeCode: string; months: string[] } | null>(null);

  const handleSelectPendingEmployee = useCallback((emp: { name: string; employeeCode: string; months: string[] }) => {
    setSelectedPendingEmp(emp);
    setAddEmpError("");
    setAddEmpSuccess(null);
    setAutoGenerateCode(!emp.employeeCode);
    setNewEmpForm((prev) => ({
      ...prev,
      name: emp.name,
      employeeCode: emp.employeeCode || "",
      role: "employee",
      employmentType: "employee",
      department: "Nexgen",
      officeLocation: "Malad West, Mumbai",
      address: "",
      totalLeaves: policies?.annualLeaves ?? 22,
      dateOfJoining: new Date().toISOString().split("T")[0],
      basicSalary: 0,
      hra: 0,
      otherAllowances: 0,
      stipend: 0,
    }));
  }, [policies?.annualLeaves]);

  function applySplit(percentBasic: number, percentHra: number, percentOther: number) {
    const currentTotal = (Number(newEmpForm.basicSalary) || 0) + (Number(newEmpForm.hra) || 0) + (Number(newEmpForm.otherAllowances) || 0);
    const target = currentTotal > 0 ? currentTotal : 30000;
    const b = Math.round(target * percentBasic);
    const h = Math.round(target * percentHra);
    const o = target - b - h;
    setNewEmpForm((prev) => ({
      ...prev,
      basicSalary: b,
      hra: h,
      otherAllowances: o,
    }));
  }

  async function handleCreateEmployee(e: React.FormEvent) {
    e.preventDefault();
    setAddEmpError("");
    setAddEmpSuccess(null);

    if (!newEmpForm.name.trim()) {
      setAddEmpError("Please enter employee name.");
      return;
    }
    if (!newEmpForm.email.trim()) {
      setAddEmpError("Please enter employee email.");
      return;
    }
    if (!newEmpForm.password.trim()) {
      setAddEmpError("Please enter account password.");
      return;
    }

    setIsSubmittingNewEmp(true);
    try {
      const isIntern = newEmpForm.role === "employee" && newEmpForm.employmentType === "intern";
      const gross = isIntern
        ? Number(newEmpForm.stipend) || 0
        : (Number(newEmpForm.basicSalary) || 0) + (Number(newEmpForm.hra) || 0) + (Number(newEmpForm.otherAllowances) || 0);
      const effectiveCode =
        autoGenerateCode || !newEmpForm.employeeCode.trim()
          ? "AUTO"
          : newEmpForm.employeeCode.trim();
      const res = await fetch("/api/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...newEmpForm,
          password: newEmpForm.password.trim(),
          employeeCode: effectiveCode,
          employmentType: newEmpForm.role === "admin" ? "employee" : newEmpForm.employmentType,
          stipend: isIntern ? Number(newEmpForm.stipend) || 0 : 0,
          basicSalary: isIntern ? Number(newEmpForm.stipend) || 0 : Number(newEmpForm.basicSalary) || 0,
          hra: isIntern ? 0 : Number(newEmpForm.hra) || 0,
          otherAllowances: isIntern ? 0 : Number(newEmpForm.otherAllowances) || 0,
          salary: gross,
          officeLocation: newEmpForm.officeLocation,
          candidateAddress: newEmpForm.address,
          totalLeaves: Number(newEmpForm.totalLeaves) || (policies?.annualLeaves ?? 22),
          sendOfferLetter: false,
          isExistingEmployee: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAddEmpError(data.error || "Failed to add employee.");
        return;
      }

      let docsUploadedCount = 0;
      const docErrors: string[] = [];
      for (const fileObj of newEmpDocsList.slice(0, MAX_DOCUMENTS_PER_EMPLOYEE)) {
        if (!data.user?.id) continue;
        try {
          const dRes = await fetch("/api/documents", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              userId: data.user.id,
              docType: fileObj.docType,
              title: fileObj.title || DOCUMENT_TYPE_LABELS[fileObj.docType],
              fileName: fileObj.fileName,
              mimeType: fileObj.mimeType,
              fileSize: fileObj.fileSize,
              dataUrl: fileObj.dataUrl,
            }),
          });
          if (dRes.ok) {
            docsUploadedCount += 1;
          } else {
            const dj = await dRes.json().catch(() => ({}));
            docErrors.push(`${fileObj.title}: ${dj.error || "failed"}`);
          }
        } catch {
          docErrors.push(`${fileObj.title}: upload error`);
        }
      }

      setAddEmpSuccess({
        ...data.user,
        docsUploadedCount,
        docsError: docErrors.join("; "),
      });
      setNewEmpDocsList([]);
      setNewEmpDocTitle("");
      setSelectedPendingEmp(null);
      setRejoiningFromExEmp(null);
      await fetchEmployees();
      await fetchMonthlyAttendance();
      await fetchPayslipGroups();
    } catch (err: any) {
      setAddEmpError(err?.message || "Something went wrong while adding employee.");
    } finally {
      setIsSubmittingNewEmp(false);
    }
  }

  // New Deduction/Increment selection
  const [actionSelectionEmp, setActionSelectionEmp] = useState<PayslipRecord | null>(null);
  const [deductionEmp, setDeductionEmp] = useState<PayslipRecord | null>(null);
  const [deductionReason, setDeductionReason] = useState("");
  const [deductionAmount, setDeductionAmount] = useState<number>(0);
  const [deductionMode, setDeductionMode] = useState<AdjustmentMode>("amount");
  const [isUpdatingDeductions, setIsUpdatingDeductions] = useState(false);

  // Reimbursement (one-off addition on payslip)
  const [reimbursementEmp, setReimbursementEmp] = useState<PayslipRecord | null>(null);
  const [reimbursementReason, setReimbursementReason] = useState("");
  const [reimbursementAmount, setReimbursementAmount] = useState<number>(0);
  const [reimbursementMode, setReimbursementMode] = useState<AdjustmentMode>("amount");
  const [isUpdatingReimbursement, setIsUpdatingReimbursement] = useState(false);

  const buildPayslipOverrideBase = useCallback((record: PayslipRecord) => {
    const existing = (record as any)?.overrides ?? {};
    return {
      basic: typeof existing.basic === "number" ? existing.basic : Number(record.earnings?.earnedSalary ?? record.earnings?.basic ?? 0),
      hra: typeof existing.hra === "number" ? existing.hra : Number(record.earnings?.hra ?? 0),
      other: typeof existing.other === "number" ? existing.other : Number(record.earnings?.otherAllowances ?? 0),
      pt: typeof existing.pt === "number" ? existing.pt : Number(record.deductions?.tax ?? 0),
      otherDeductions: typeof existing.otherDeductions === "number" ? existing.otherDeductions : Number(record.deductions?.otherDeductions ?? 0),
      absentDeduction: typeof existing.absentDeduction === "number" ? existing.absentDeduction : Number(record.deductions?.absentDeduction ?? 0),
      reimbursements: Array.isArray(existing.reimbursements) ? existing.reimbursements : [],
    };
  }, []);

  // Payslip Editing
  const [editingPayslip, setEditingPayslip] = useState<PayslipRecord | null>(null);
  const [isSavingPayslipEdit, setIsSavingPayslipEdit] = useState(false);
  const [payslipEditForm, setPayslipEditForm] = useState({
    basic: 0,
    hra: 0,
    other: 0,
    pt: 0,
    otherDeductions: 0,
    absentDeduction: 0,
  });

  // Admin Profile Settings (OTP sent to registered email)
  const [adminProfileForm, setAdminProfileForm] = useState({
    name: "",
    phone: "",
    photoUrl: "",
  });
  const [adminProfileOtpStep, setAdminProfileOtpStep] = useState<"edit" | "verify">("edit");
  const [adminProfileOtpCode, setAdminProfileOtpCode] = useState("");
  const [adminProfileSaving, setAdminProfileSaving] = useState(false);
  const [adminProfileMsg, setAdminProfileMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Context Menu for "Make Admin"
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; user: Omit<User, "password"> } | null>(null);
  const [confirmingRoleChange, setConfirmingRoleChange] = useState<Omit<User, "password"> | null>(null);
  const [isUpdatingRole, setIsUpdatingRole] = useState(false);

  const handleContextMenu = (e: React.MouseEvent, user: Omit<User, "password">) => {
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY, user });
  };

  // ─── Auth check ────────────────────────────────────────────────────────────
  useEffect(() => {
    let active = true;
    async function checkSession() {
      try {
        const res = await fetch("/api/auth/session?role=admin", { cache: "no-store" });
        if (!res.ok) {
          if (active) router.push("/login");
          return;
        }
        const data = (await res.json()) as { user?: User };
        if (!data.user || data.user.role !== "admin") {
          if (active) router.push("/login");
          return;
        }
        if (active) {
          setCurrentUser(data.user);
          setAdminProfileForm({
            name: data.user.name || "",
            phone: data.user.phone || "",
            photoUrl: data.user.photoUrl || "",
          });
        }
      } catch {
        if (active) router.push("/login");
      }
    }

    checkSession();
    return () => {
      active = false;
    };
  }, [router]);

  useEffect(() => {
    const handleClick = () => setContextMenu(null);
    window.addEventListener("click", handleClick);
    return () => window.removeEventListener("click", handleClick);
  }, []);

  const handleAdminProfilePhotoPick = async (file: File) => {
    if (!file.type.startsWith("image/")) {
      setAdminProfileMsg({ type: "error", text: "Please select a valid image file (PNG/JPG)." });
      return;
    }
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const img = new Image();
          img.onload = () => {
            const size = 256;
            const canvas = document.createElement("canvas");
            canvas.width = size;
            canvas.height = size;
            const ctx = canvas.getContext("2d");
            if (!ctx) {
              reject(new Error("Canvas unavailable"));
              return;
            }
            const scale = Math.max(size / img.width, size / img.height);
            const dw = img.width * scale;
            const dh = img.height * scale;
            ctx.drawImage(img, (size - dw) / 2, (size - dh) / 2, dw, dh);
            resolve(canvas.toDataURL("image/jpeg", 0.85));
          };
          img.onerror = reject;
          img.src = String(reader.result || "");
        };
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      setAdminProfileForm((prev) => ({ ...prev, photoUrl: dataUrl }));
      setAdminProfileMsg({
        type: "success",
        text: "Photo selected. Verify with OTP sent to your registered email to save.",
      });
    } catch {
      setAdminProfileMsg({ type: "error", text: "Could not read selected image file." });
    }
  };

  const handleSendAdminProfileOtp = async () => {
    if (!currentUser) return;
    if (!adminProfileForm.name.trim()) {
      setAdminProfileMsg({ type: "error", text: "Full name cannot be empty." });
      return;
    }
    setAdminProfileSaving(true);
    setAdminProfileMsg(null);
    try {
      const res = await fetch("/api/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "send_profile_otp",
          expectedUserId: currentUser.id,
          preferredRole: "admin",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAdminProfileMsg({
          type: "error",
          text: data.error || "Could not send verification OTP to your registered email.",
        });
        return;
      }
      setAdminProfileOtpStep("verify");
      setAdminProfileOtpCode("");
      setAdminProfileMsg({
        type: "success",
        text: data.message || `Verification OTP sent to ${currentUser.email}.`,
      });
    } catch {
      setAdminProfileMsg({ type: "error", text: "Network error while sending verification OTP." });
    } finally {
      setAdminProfileSaving(false);
    }
  };

  const handleVerifyAndSaveAdminProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser) return;
    setAdminProfileSaving(true);
    setAdminProfileMsg(null);
    try {
      const res = await fetch("/api/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "verify_and_save_profile",
          expectedUserId: currentUser.id,
          preferredRole: "admin",
          code: adminProfileOtpCode.trim(),
          name: adminProfileForm.name.trim(),
          phone: adminProfileForm.phone.trim(),
          photoUrl: adminProfileForm.photoUrl,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAdminProfileMsg({
          type: "error",
          text: data.error || "OTP verification failed.",
        });
        return;
      }
      if (data.user) {
        setCurrentUser(data.user);
        setAdminProfileForm({
          name: data.user.name || "",
          phone: data.user.phone || "",
          photoUrl: data.user.photoUrl || "",
        });
      }
      setAdminProfileOtpStep("edit");
      setAdminProfileOtpCode("");
      setAdminProfileMsg({
        type: "success",
        text: data.message || "Admin profile updated successfully.",
      });
    } catch {
      setAdminProfileMsg({ type: "error", text: "Network error while saving profile." });
    } finally {
      setAdminProfileSaving(false);
    }
  };

  // ─── Fetch employees ────────────────────────────────────────────────────────
  const fetchEmployees = useCallback(async () => {
    setLoadingEmployees(true);
    try {
      const res = await fetch("/api/users", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      setEmployees(data.users || []);
    } catch {
      // Ignore transient network errors during reload or server restart
    } finally {
      setLoadingEmployees(false);
    }
  }, []);

  // ─── Fetch monthly attendance (persisted) ────────────────────────────────
  const fetchMonthlyAttendance = useCallback(async () => {
    try {
      const res = await fetch("/api/monthly-attendance?fresh=1", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      const months: MonthlyAttendanceData[] = (data.months ?? []).map(
        (m: MonthlyAttendanceData & { id: string }) => ({
          monthLabel: m.monthLabel,
          rawRange: m.rawRange ?? "",
          fileName: m.fileName ?? "",
          records: m.records ?? [],
        })
      );
      if (months.length > 0) {
        setMonthlyAttendance(months);
        const now = new Date();
        const currentMonthLabel = now.toLocaleString("en-US", { month: "short" }) + " " + now.getFullYear();
        const hasCurrent = months.some((m) => m.monthLabel === currentMonthLabel && m.fileName !== "leave-generated");
        const uploadedMonths = months.filter((m) => m.fileName !== "leave-generated");
        const fallbackMonthLabel =
          (uploadedMonths.length > 0 ? uploadedMonths[uploadedMonths.length - 1].monthLabel : months[months.length - 1].monthLabel) ||
          currentMonthLabel;
        setSelectedMonth((prev) => prev ?? (hasCurrent ? currentMonthLabel : fallbackMonthLabel));
      } else {
        setMonthlyAttendance([]);
      }
    } catch {
      // silently ignore — data will be empty until first upload
    }
  }, []);

  // ─── Fetch year history ────────────────────────────────────────────────────
  const fetchYearHistory = useCallback(async () => {
    try {
      const res = await fetch("/api/year-history");
      if (!res.ok) return;
      const data = await res.json();
      setYearHistory(data.history ?? []);
    } catch { /* silently ignore */ }
  }, []);

  // ─── Fetch leaves ─────────────────────────────────────────────────────────────
  const fetchLeaves = useCallback(async () => {
    setLoadingLeaves(true);
    try {
      const res = await fetch("/api/leaves", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      setLeaves(data.leaves || []);
    } catch {
      // Ignore transient network errors
    } finally {
      setLoadingLeaves(false);
    }
  }, []);

  // ─── Fetch WFH ─────────────────────────────────────────────────────────────
  const fetchWfh = useCallback(async () => {
    setLoadingWfh(true);
    try {
      const res = await fetch("/api/work-from-home", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      setWfhRequests(data.wfh || []);
    } catch {
      // Ignore transient network errors
    } finally {
      setLoadingWfh(false);
    }
  }, []);

  // ─── Fetch Resignations ───────────────────────────────────────────────────
  const fetchResignations = useCallback(async () => {
    setLoadingResignations(true);
    try {
      const res = await fetch("/api/resignations", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      setResignations(data.resignations || []);
    } catch {
      // Ignore transient network errors
    } finally {
      setLoadingResignations(false);
    }
  }, []);

  // ─── Fetch policies ─────────────────────────────────────────────────────────
  const fetchPolicies = useCallback(async () => {
    setLoadingPolicies(true);
    try {
      const res = await fetch("/api/policies");
      if (!res.ok) return;
      const data = await res.json();
      setPolicies(data);
    } catch {
      // Ignore transient network errors
    } finally {
      setLoadingPolicies(false);
    }
  }, []);

  // ─── Fetch attendance logs ───────────────────────────────────────────────
  const fetchAttendanceLogs = useCallback(async () => {
    setLoadingAttendanceLogs(true);
    try {
      const res = await fetch("/api/attendance-logs");
      if (!res.ok) return;
      const data = await res.json();
      setAttendanceLogs(data.logs ?? []);
    } catch {
      // Ignore transient network errors
    } finally {
      setLoadingAttendanceLogs(false);
    }
  }, []);

  // ─── Year-end reset check ────────────────────────────────────────────────────
  const checkYearReset = useCallback(async () => {
    try {
      const res = await fetch("/api/reset", { method: "POST" });
      if (!res.ok) return;
      const data = await res.json();
      if (data.didReset || data.didArchiveAttendance) {
        if (data.didReset) {
          setYearResetMsg(
            `🎉 New year reset complete! Leave counts and company holidays have been refreshed for ${data.year} while preserving all historical attendance months.`
          );
        }
        fetchEmployees();
        fetchPolicies();
        fetchMonthlyAttendance();
        fetchYearHistory();
      }
    } catch { /* silently ignore */ }
  }, [fetchEmployees, fetchMonthlyAttendance, fetchPolicies, fetchYearHistory]);

  useEffect(() => {
    if (!currentUser) return;
    checkYearReset();
  }, [currentUser, checkYearReset]);

  // ─── Save policies ──────────────────────────────────────────────────────────
  const savePolicies = useCallback(
    async (
      updatedPolicies: Policies,
      holidayAction?: { date: string; action: "declared" | "canceled"; title?: string }
    ): Promise<{ ok: boolean; data?: any }> => {
      setSavingPolicies(true);
      try {
        const res = await fetch("/api/policies", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            holidayAction ? { ...updatedPolicies, holidayAction } : updatedPolicies
          ),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
          setPolicies(updatedPolicies);
          return { ok: true, data };
        }
        return { ok: false, data };
      } catch {
        return { ok: false };
      } finally {
        setSavingPolicies(false);
      }
    },
    []
  );

  const handleConfirmHolidayChange = async () => {
    if (!holidayConfirmTarget || !policies) return;
    setHolidaySubmitting(true);
    setHolidayStatusMsg(null);
    try {
      const { dateStr, action, title } = holidayConfirmTarget;
      const existingSet = new Set(policies.companyHolidays || []);
      const nextTitles: Record<string, string> = { ...(policies.companyHolidayTitles || {}) };
      const trimmedTitle = title.trim();

      if (action === "declared") {
        existingSet.add(dateStr);
        if (trimmedTitle) {
          nextTitles[dateStr] = trimmedTitle;
        }
      } else {
        existingSet.delete(dateStr);
        delete nextTitles[dateStr];
      }

      const nextPolicies: Policies = {
        ...policies,
        companyHolidays: Array.from(existingSet).sort(),
        companyHolidayTitles: nextTitles,
      };

      const res = await savePolicies(nextPolicies, {
        date: dateStr,
        action,
        title: trimmedTitle || undefined,
      });

      if (!res.ok) {
        setHolidayStatusMsg({
          type: "error",
          text: res.data?.error || "Failed to update company holiday.",
        });
        return;
      }

      const formatted = formatHolidayDateDisplay(dateStr);
      const notifyMsg =
        res.data?.holidayNotification?.message ||
        (action === "declared"
          ? `Company holiday declared for ${formatted}.`
          : `Company holiday canceled for ${formatted}.`);

      setHolidayConfirmTarget(null);
      setHolidayStatusMsg({ type: "success", text: notifyMsg });

      if (action === "declared") {
        setPartyPopperState({
          visible: true,
          title: trimmedTitle
            ? `Company Holiday: ${trimmedTitle}!`
            : "Company Holiday Declared!",
          subtitle: `${formatted} marked as a holiday. Festive notification emails sent to the team!`,
        });
      }
    } finally {
      setHolidaySubmitting(false);
    }
  };

  // ─── Fetch generated payslips ─────────────────────────────────────────────
  const fetchAutoDispatchStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/cron/payroll?status=1", { cache: "no-store" });
      if (!res.ok) return null;
      const data = await res.json();
      setAutoDispatchStatus(data);
      return data as {
        targetMonthLabel: string;
        windowDue: boolean;
        smtpConfigured: boolean;
        cronSecretConfigured: boolean;
        lastRun: { sentCount?: number; inProgress?: boolean } | null;
      };
    } catch {
      return null;
    }
  }, []);

  const fetchPayslipGroups = useCallback(async () => {
    try {
      const res = await fetch("/api/payslips", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      const groups = (data.payslips ?? []) as PayslipMonthGroup[];
      setPayslipGroups(groups);
      if (groups.length > 0) {
        const inputValue = monthLabelToInputValue(groups[0].monthLabel);
        const currentLabel = payslipMonthValue ? monthValueToLabel(payslipMonthValue) : "";
        const hasCurrent = currentLabel
          ? groups.some((group) => group.monthLabel === currentLabel)
          : false;
        if (!hasCurrent) {
          setPayslipMonthValue(inputValue);
        }
      }
    } catch {
      setPayslipGroups([]);
    }
  }, [payslipMonthValue]);

  useEffect(() => {
    if (!currentUser) return;
    // Load persisted attendance data once authenticated
    fetchMonthlyAttendance();
    fetchYearHistory();
  }, [currentUser, fetchMonthlyAttendance, fetchYearHistory]);

  useEffect(() => {
    if (!currentUser) return;
    if (activeTab === "dashboard") {
      fetchEmployees();
      fetchPolicies();
      fetchLeaves();
      fetchWfh();
      fetchPayslipGroups();
      fetchResignations();
    }
    if (activeTab === "employees" || activeTab === "ex-employees") {
      fetchEmployees();
      fetchPolicies();
      fetchLeaves();
      fetchWfh();
      fetchPayslipGroups();
      fetchResignations();
    }
    if (activeTab === "attendance") { fetchEmployees(); fetchPolicies(); fetchLeaves(); fetchWfh(); }
    if (activeTab === "leaves") {
      fetchLeaves();
      fetchPolicies();
      fetchEmployees();
    }
    if (activeTab === "wfh") {
      fetchWfh();
      fetchPolicies();
      fetchEmployees();
    }
    if (activeTab === "resignations") {
      fetchResignations();
      fetchEmployees();
    }
    if (activeTab === "policies") fetchPolicies();
    if (activeTab === "payslip") {
      fetchPayslipGroups();
      fetchAutoDispatchStatus().then(async (statusData) => {
        if (
          statusData &&
          statusData.windowDue &&
          statusData.smtpConfigured &&
          !autoCatchupAttempted &&
          !statusData.lastRun?.inProgress &&
          !(statusData.lastRun?.sentCount && statusData.lastRun.sentCount > 0)
        ) {
          setAutoCatchupAttempted(true);
          setRunningAutoCatchup(true);
          try {
            const catchupRes = await fetch("/api/cron/payroll?catchup=1", { cache: "no-store" });
            const catchupData = await catchupRes.json().catch(() => null);
            if (catchupData?.triggered) {
              await Promise.all([fetchAutoDispatchStatus(), fetchPayslipGroups()]);
              setPayslipEmailMsg({
                type: (catchupData.result?.sentCount ?? 0) > 0 ? "success" : "error",
                text: `5:00 PM Auto-Dispatch (${statusData.targetMonthLabel}): ${catchupData.reason}`,
              });
            }
          } finally {
            setRunningAutoCatchup(false);
          }
        }
      });
    }
    if (activeTab === "logs") fetchAttendanceLogs();
    if (activeTab === "history") { fetchYearHistory(); fetchEmployees(); fetchPolicies(); }
    if (activeTab === "add-employee") { fetchEmployees(); fetchPolicies(); }
  }, [currentUser, activeTab, autoCatchupAttempted, fetchAttendanceLogs, fetchAutoDispatchStatus, fetchEmployees, fetchLeaves, fetchPayslipGroups, fetchPolicies, fetchResignations, fetchWfh, fetchYearHistory]);

  useEffect(() => {
    setLogsPage(1);
  }, [logsSearch]);

  // Default historyYearFilter to the most recent archived year
  useEffect(() => {
    if (yearHistory.length > 0 && historyYearFilter === null) {
      setHistoryYearFilter(yearHistory[0].year);
    }
  }, [yearHistory, historyYearFilter]);



  // Sync leave limit drafts when policies load
  useEffect(() => {
    if (policies !== null) {
      if (typeof policies.annualLeaves === "number") setAnnualLeavesDraft(policies.annualLeaves);
      if (typeof policies.sickLeaves === "number") setSickLeavesDraft(policies.sickLeaves);
      if (typeof policies.casualLeaves === "number") setCasualLeavesDraft(policies.casualLeaves);
      if (typeof policies.paidLeaves === "number") setPaidLeavesDraft(policies.paidLeaves);
      if (typeof policies.hraRate === "number") setHraRateDraft(policies.hraRate * 100);
      if (typeof policies.daRate === "number") setDaRateDraft(policies.daRate * 100);
      if (typeof policies.allowanceRate === "number") setAllowanceRateDraft(policies.allowanceRate * 100);
      if (typeof policies.pfRate === "number") setPfRateDraft(policies.pfRate * 100);
      if (typeof policies.taxRate === "number") setTaxRateDraft(policies.taxRate * 100);
    }
  }, [policies]);

  useEffect(() => {
    if (!isDraggingAttendanceDays) return;
    const handleMouseUp = () => {
      setIsDraggingAttendanceDays(false);
    };
    window.addEventListener("mouseup", handleMouseUp);
    return () => window.removeEventListener("mouseup", handleMouseUp);
  }, [isDraggingAttendanceDays]);

  function resetAttendanceDaySelection() {
    setIsDraggingAttendanceDays(false);
    setDragAttendanceDates([]);
    setDragAttendanceStatusByDate({});
    setDragAttendanceLeaveTypeByDate({});
  }

  function closeAttendanceDayEditor() {
    setEditingDay(null);
    resetAttendanceDaySelection();
  }

  function closeAttendanceRecordEditor() {
    closeAttendanceDayEditor();
    setEditingAttRecord(null);
  }

  // ─── Save edited attendance record ─────────────────────────────────────────────
  async function saveAttRecord() {
    if (!editingAttRecord) return;
    setSavingAttRecord(true);
    try {
      const { monthLabel, record } = editingAttRecord;
      const previousMonth = monthlyAttendance.find((m) => m.monthLabel === monthLabel);
      const previousRecord = previousMonth?.records.find(
        (r) =>
          normalizeName(r.employeeName ?? "") === normalizeName(record.employeeName ?? "") ||
          (record.employeeCode && record.employeeCode !== "—" && record.employeeCode !== "-" && r.employeeCode === record.employeeCode)
      );
      const safeRecord = { ...record, balance: record.balance ?? 0 };

      // Cap: present + absent + leaves must not exceed actual days in the month
      const _monthDate = new Date("01 " + monthLabel);
      const _daysInMonth = !isNaN(_monthDate.getTime())
        ? new Date(_monthDate.getFullYear(), _monthDate.getMonth() + 1, 0).getDate()
        : 31;
      const _rawSum = (safeRecord.present || 0) + (safeRecord.absent || 0) + (safeRecord.leaves || 0);
      if (_rawSum > _daysInMonth) {
        const _excess = _rawSum - _daysInMonth;
        const _absReduction = Math.min(safeRecord.absent || 0, _excess);
        safeRecord.absent = Math.max(0, (safeRecord.absent || 0) - _absReduction);
        const _remaining = _excess - _absReduction;
        safeRecord.present = Math.max(0, (safeRecord.present || 0) - _remaining);
      }

      // Update local state
      let updatedMonths: MonthlyAttendanceData[];
      const monthIdx = monthlyAttendance.findIndex((m) => m.monthLabel === monthLabel);
      if (monthIdx >= 0) {
        updatedMonths = monthlyAttendance.map((m) => {
          if (m.monthLabel !== monthLabel) return m;
          return {
            ...m,
            records: m.records.map((r) =>
              normalizeName(r.employeeName ?? "") === normalizeName(record.employeeName ?? "") ||
              (record.employeeCode && record.employeeCode !== "—" && record.employeeCode !== "-" && r.employeeCode === record.employeeCode)
                ? { ...safeRecord }
                : r
            ),
          };
        });
      } else {
        // Month doesn't exist yet, create it with all employees from the synthetic view
        // But for simplicity, we'll just use the synthetic view we built in the UI
        // Wait, it's better to fetch the current state of activeMonthData if we can.
        // Actually, we can just construct it here.
        updatedMonths = [...monthlyAttendance, {
          monthLabel,
          fileName: "manual-entry",
          rawRange: "",
          records: activeEmployees.map(emp => {
            if (emp.employeeCode === record.employeeCode || emp.name === record.employeeName) {
              return { ...safeRecord };
            }
            return {
              employeeCode: emp.employeeCode || "—",
              employeeName: emp.name,
              present: 0,
              absent: 0,
              leaves: 0,
              balance: emp.totalLeaves ?? (policies?.annualLeaves ?? 0),
              daily: []
            };
          })
        }];
      }
      setMonthlyAttendance(updatedMonths);
      // Persist to DB
      const month = updatedMonths.find((m) => m.monthLabel === monthLabel)!;
      await fetch("/api/monthly-attendance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(month),
      });

      if (previousRecord && currentUser) {
        const fields: Array<{ key: keyof typeof record; label: string }> = [
          { key: "present", label: "present" },
          { key: "absent", label: "absent" },
          { key: "leaves", label: "leaves" },
        ];
        const createdAt = new Date().toISOString();
        const logs: AttendanceLog[] = fields
          .filter(({ key }) => (previousRecord as unknown as Record<string, unknown>)[key] !== (safeRecord as unknown as Record<string, unknown>)[key])
          .map(({ key, label }) => ({
            editorId: currentUser.id,
            editorName: currentUser.name,
            employeeCode: record.employeeCode,
            employeeName: record.employeeName,
            monthLabel,
            date: monthLabel,
            field: label,
            fromState: String((previousRecord as unknown as Record<string, unknown>)[key] ?? ""),
            toState: String((safeRecord as unknown as Record<string, unknown>)[key] ?? ""),
            changeType: "summary",
            createdAt,
          }));

        if (logs.length > 0) {
          await fetch("/api/attendance-logs", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ logs }),
          });
        }
      }
      setEditingAttRecord(null);
    } finally {
      setSavingAttRecord(false);
    }
  }

  function recalcDailyCounts(
    daily: AttendanceDayEntry[],
    monthLabel: string,
    bankHolidays: Set<string>,
    companyHolidays: Set<string>,
    leaveLimit: number,
    leaveDates: Set<string>,
    wfhDates: Set<string>
  ): { present: number; absent: number; leaves: number } {
    return computeCountsFromDaily({
      daily,
      monthLabel,
      bankHolidays,
      companyHolidays,
      leaveDates,
      wfhDates,
      leaveLimit,
    });
  }

  async function saveDayStatusEdit() {
    if (!editingAttRecord || !editingDay || editingDay.dates.length === 0) return;
    if (editingDay.status === "leave" && !editingDay.leaveType) return;
    setSavingDayEdit(true);
    try {
      const matchedEmployee = employees.find(
        (u) => normalizeName(u.name ?? "") === normalizeName(editingAttRecord.record.employeeName)
      );
      const leaveLimit = typeof policies?.annualLeaves === "number"
        ? policies.annualLeaves
        : typeof matchedEmployee?.totalLeaves === "number"
        ? matchedEmployee.totalLeaves
        : Number.POSITIVE_INFINITY;

      const bankHolidays = new Set(policies?.bankHolidays ?? []);
      const companyHolidays = new Set(policies?.companyHolidays ?? []);

      const leaveDates = new Set<string>();
      const wfhDates = new Set<string>();
      if (matchedEmployee?.id) {
        const approvedLeaves = leaves.filter(
          (l) => l.status === "approved" && !l.adminHidden && l.userId === matchedEmployee.id
        );
        const approvedWfh = wfhRequests.filter(
          (r) => r.status === "approved" && !r.adminHidden && r.userId === matchedEmployee.id
        );
        for (const leave of approvedLeaves) addRangeToSet(leaveDates, leave.fromDate, leave.toDate);
        for (const wfh of approvedWfh) addRangeToSet(wfhDates, wfh.fromDate, wfh.toDate);
      }

      const daily = [...(editingAttRecord.record.daily ?? [])];
      const selectedLeaveType = editingDay.status === "leave" ? editingDay.leaveType : null;
      for (const date of editingDay.dates) {
        const idx = daily.findIndex((d) => d.date === date);
        if (idx >= 0) {
          const updatedEntry: AttendanceDayEntry = { ...daily[idx], status: editingDay.status, isManual: true };
          if (selectedLeaveType) updatedEntry.leaveType = selectedLeaveType;
          else delete updatedEntry.leaveType;
          daily[idx] = updatedEntry;
        } else {
          const newEntry: AttendanceDayEntry = { date, time: "", status: editingDay.status, isManual: true };
          if (selectedLeaveType) newEntry.leaveType = selectedLeaveType;
          daily.push(newEntry);
        }
      }

      const { present, absent, leaves: leavesCount } = recalcDailyCounts(
        daily,
        editingAttRecord.monthLabel,
        bankHolidays,
        companyHolidays,
        leaveLimit,
        leaveDates,
        wfhDates
      );
      const updatedRecord = {
        ...editingAttRecord.record,
        daily,
        present,
        absent,
        leaves: leavesCount,
        balance: editingAttRecord.record.balance ?? 0,
      };

      setEditingAttRecord({ ...editingAttRecord, record: updatedRecord });

      let updatedMonths: MonthlyAttendanceData[];
      const monthIdx = monthlyAttendance.findIndex((m) => m.monthLabel === editingAttRecord.monthLabel);
      if (monthIdx >= 0) {
        updatedMonths = monthlyAttendance.map((m) => {
          if (m.monthLabel !== editingAttRecord.monthLabel) return m;
          const targetName = normalizeName(updatedRecord.employeeName);
          const hasRecord = m.records.some((r) =>
            (updatedRecord.employeeCode && updatedRecord.employeeCode !== "—" && r.employeeCode === updatedRecord.employeeCode) ||
            normalizeName(r.employeeName) === targetName
          );
          const newRecords = hasRecord
            ? m.records.map((r) =>
                ((updatedRecord.employeeCode && updatedRecord.employeeCode !== "—" && r.employeeCode === updatedRecord.employeeCode) ||
                 normalizeName(r.employeeName) === targetName)
                  ? { ...updatedRecord }
                  : r
              )
            : [...m.records, { ...updatedRecord }];
          return {
            ...m,
            records: newRecords,
          };
        });
      } else {
        updatedMonths = [...monthlyAttendance, {
          monthLabel: editingAttRecord.monthLabel,
          fileName: "manual-entry",
          rawRange: "",
          records: activeEmployees.map(emp => {
            if (emp.employeeCode === updatedRecord.employeeCode || emp.name === updatedRecord.employeeName) {
              return { ...updatedRecord };
            }
            return {
              employeeCode: emp.employeeCode || "—",
              employeeName: emp.name,
              present: 0,
              absent: 0,
              leaves: 0,
              balance: emp.totalLeaves ?? (policies?.annualLeaves ?? 0),
              daily: []
            };
          })
        }];
      }
      setMonthlyAttendance(updatedMonths);

      const month = updatedMonths.find((m) => m.monthLabel === editingAttRecord.monthLabel);
      if (month) {
        await fetch("/api/monthly-attendance", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(month),
        });
      }

      if (currentUser) {
        const createdAt = new Date().toISOString();
        const formatState = (status: EditableDayStatus, leaveType: LeaveType | null): string => {
          if (status === "halfday") return "half day";
          if (status !== "leave") return status;
          return leaveType ? `leave (${leaveType})` : "leave";
        };
        const logs: AttendanceLog[] = editingDay.dates
          .filter((date) => {
            const previousStatus = editingDay.previousStatusByDate[date] ?? "present";
            if (previousStatus !== editingDay.status) return true;
            if (editingDay.status !== "leave") return false;
            const previousLeaveType = editingDay.previousLeaveTypeByDate[date] ?? null;
            return previousLeaveType !== editingDay.leaveType;
          })
          .map((date) => ({
            editorId: currentUser.id,
            editorName: currentUser.name,
            employeeCode: updatedRecord.employeeCode,
            employeeName: updatedRecord.employeeName,
            monthLabel: editingAttRecord.monthLabel,
            date,
            field: "status",
            fromState: formatState(
              editingDay.previousStatusByDate[date] ?? "present",
              editingDay.previousLeaveTypeByDate[date] ?? null
            ),
            toState: formatState(editingDay.status, editingDay.leaveType),
            changeType: "daily",
            createdAt,
          }));

        if (logs.length > 0) {
          await fetch("/api/attendance-logs", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ logs }),
          });
        }
      }
      closeAttendanceDayEditor();
    } finally {
      setSavingDayEdit(false);
    }
  }

  // ─── Delete employee everywhere ─────────────────────────────────────────────
  async function handleDeleteEmployee() {
    if (!deletingEmp) return;
    setDeletingEmpInProgress(true);
    try {
      const params = new URLSearchParams({ empName: deletingEmp.empName });
      if (deletingEmp.userId) params.set("userId", deletingEmp.userId);
      if (deletingEmp.email)  params.set("email",  deletingEmp.email);
      const res = await fetch(`/api/users?${params.toString()}`, { method: "DELETE" });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        // Refresh data from server
        await fetchMonthlyAttendance();
        await fetchEmployees();
        setDeletingEmp(null);
      } else {
        alert(`Delete failed: ${body?.error ?? res.status}`);
      }
    } catch (err) {
      alert(`Delete error: ${String(err)}`);
    } finally {
      setDeletingEmpInProgress(false);
    }
  }

  // ─── Mark employee as Ex-Employee (disables old login permanently) ─────────
  async function handleConfirmExEmployee() {
    if (!exEmployeeTarget) return;
    if (exEmployeeTarget.confirmText.trim().toUpperCase() !== "CONFIRM") return;
    setMarkingExEmployee(true);
    try {
      const res = await fetch("/api/users", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: exEmployeeTarget.user.id,
          isExEmployee: true,
          exEmployeeAt: exEmployeeTarget.date || new Date().toISOString().slice(0, 10),
          exEmployeeReason: exEmployeeTarget.reason,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(body?.error || "Failed to mark employee as ex-employee.");
        return;
      }
      setExEmployeeTarget(null);
      setSelectedEmpDetail(null);
      await Promise.all([
        fetchEmployees(),
        fetchLeaves(),
        fetchWfh(),
        fetchMonthlyAttendance(),
      ]);
    } finally {
      setMarkingExEmployee(false);
    }
  }

  async function handleDownloadEmployeeReport(
    params: {
      empCode: string;
      empName: string;
      user: Omit<User, "password"> | null;
    },
    mode: "download" | "view" = "download"
  ) {
    const key = params.user?.id || params.empName;
    setDownloadingEmpReportKey(key);
    try {
      const targetUser = params.user;
      const nameNorm = normalizeName(targetUser?.name || params.empName);
      const reportYear = empMonthFilter
        ? new Date("01 " + empMonthFilter).getFullYear()
        : new Date().getFullYear();

      const sortedMonths = [...monthlyAttendance].sort(
        (a, b) => new Date("01 " + a.monthLabel).getTime() - new Date("01 " + b.monthLabel).getTime()
      );
      const monthlyRows = sortedMonths
        .map((m) => {
          const rec = mergeAttendanceRecords(m.records || []).find(
            (r) => normalizeName(r.employeeName) === nameNorm
          );
          if (!rec) return null;
          const wfhCount = Array.isArray(rec.daily)
            ? rec.daily.filter((d) => d.status === "wfh").length
            : 0;
          return {
            monthLabel: m.monthLabel,
            present: Number(rec.present) || 0,
            leaves: safeLeaves(rec, m.monthLabel),
            absent: Number(rec.absent) || 0,
            wfh: wfhCount,
          };
        })
        .filter((r): r is NonNullable<typeof r> => r !== null);

      const empLeaves = targetUser?.id
        ? leaves
            .filter((l) => !l.adminHidden && l.userId === targetUser.id)
            .sort((a, b) => new Date(b.fromDate).getTime() - new Date(a.fromDate).getTime())
        : [];
      const empWfh = targetUser?.id
        ? wfhRequests
            .filter((w) => !w.adminHidden && w.userId === targetUser.id)
            .sort((a, b) => new Date(b.fromDate).getTime() - new Date(a.fromDate).getTime())
        : [];

      const leaveStats = calculateEmployeeLeaveStats({
        employeeName: targetUser?.name || params.empName,
        userId: targetUser?.id,
        userTotalLeaves: targetUser?.totalLeaves,
        policies,
        monthlyAttendance,
        leaveRequests: leaves,
        targetYear: reportYear,
      });

      const salarySummary = getEmployeeSalarySummary(
        targetUser ?? {
          id: params.empCode,
          name: params.empName,
          employeeCode: params.empCode,
        }
      );

      const pdfBytes = await createEmployeeReportPdfBytes({
        employee: {
          id: targetUser?.id,
          name: targetUser?.name || params.empName,
          employeeCode:
            (targetUser as any)?.employeeCode ||
            (targetUser as any)?.empCode ||
            params.empCode ||
            "—",
          email:
            targetUser?.email ||
            resolveConfiguredEmployeeEmail(targetUser?.name || params.empName) ||
            "Not registered",
          phone: targetUser?.phone || "—",
          role: targetUser?.role || "employee",
          designation: targetUser?.designation || "Employee",
          department: targetUser?.department || "General",
          dateOfJoining: targetUser?.dateOfJoining || targetUser?.doj || "—",
          bankAccount: targetUser?.bankAccount || "—",
          ifscCode: targetUser?.ifscCode || "—",
          isExEmployee: targetUser?.isExEmployee,
          exEmployeeAt: targetUser?.exEmployeeAt,
          exEmployeeReason: targetUser?.exEmployeeReason,
          photoUrl: targetUser?.photoUrl,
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
        reportYear,
      });

      const blob = new Blob([Uint8Array.from(pdfBytes)], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      if (mode === "view") {
        window.open(url, "_blank", "noopener,noreferrer");
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      } else {
        const safeFile = (targetUser?.name || params.empName).replace(/[^a-zA-Z0-9_-]+/g, "_");
        const link = document.createElement("a");
        link.href = url;
        link.download = `Droxcare_Employee_Report_${safeFile}_${reportYear}.pdf`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
      }
    } finally {
      setDownloadingEmpReportKey(null);
    }
  }

  async function handleSendAdminEmailOtp() {
    if (!adminEmailChange) return;
    setAdminEmailChange({ ...adminEmailChange, loading: true, error: "", success: "" });
    try {
      const res = await fetch("/api/users/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "send_new_email_otp",
          userId: adminEmailChange.userId,
          newEmail: adminEmailChange.newEmail,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAdminEmailChange((prev) =>
          prev ? { ...prev, loading: false, error: data.error || "Failed to send OTP." } : prev
        );
        return;
      }
      setAdminEmailChange((prev) =>
        prev
          ? {
              ...prev,
              loading: false,
              step: "verify",
              success: data.message || "OTP sent to the new email ID.",
            }
          : prev
      );
    } catch {
      setAdminEmailChange((prev) =>
        prev ? { ...prev, loading: false, error: "Network error while sending OTP." } : prev
      );
    }
  }

  async function handleVerifyAdminEmailOtp() {
    if (!adminEmailChange) return;
    setAdminEmailChange({ ...adminEmailChange, loading: true, error: "", success: "" });
    try {
      const res = await fetch("/api/users/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "verify_new_email_otp",
          userId: adminEmailChange.userId,
          newEmail: adminEmailChange.newEmail,
          code: adminEmailChange.otpCode,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAdminEmailChange((prev) =>
          prev ? { ...prev, loading: false, error: data.error || "Invalid or expired OTP." } : prev
        );
        return;
      }
      await fetchEmployees();
      setAdminEmailChange((prev) =>
        prev
          ? {
              ...prev,
              loading: false,
              step: "input",
              otpCode: "",
              success: data.message || "Registered email updated successfully.",
            }
          : prev
      );
    } catch {
      setAdminEmailChange((prev) =>
        prev ? { ...prev, loading: false, error: "Network error verifying OTP." } : prev
      );
    }
  }

  async function handleUploadEmployeePhoto(userId: string, file: File) {
    setUploadingEmpPhoto(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const img = new Image();
          img.onload = () => {
            const size = 240;
            const canvas = document.createElement("canvas");
            canvas.width = size;
            canvas.height = size;
            const ctx = canvas.getContext("2d");
            if (!ctx) {
              reject(new Error("Canvas unavailable"));
              return;
            }
            const scale = Math.max(size / img.width, size / img.height);
            const dw = img.width * scale;
            const dh = img.height * scale;
            ctx.drawImage(img, (size - dw) / 2, (size - dh) / 2, dw, dh);
            resolve(canvas.toDataURL("image/jpeg", 0.85));
          };
          img.onerror = reject;
          img.src = String(reader.result || "");
        };
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });

      const res = await fetch("/api/users", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, photoUrl: dataUrl }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(err.error || "Failed to save employee photo.");
        return;
      }
      await fetchEmployees();
    } catch {
      alert("Could not process image file.");
    } finally {
      setUploadingEmpPhoto(false);
    }
  }

  // ─── Prefill Add Employee for a Rejoining Ex-Employee (forces new ID/password)
  function handleRejoinExEmployee(exEmp: Omit<User, "password">) {
    const sal = getEmployeeSalarySummary(exEmp);
    const isRejoinIntern = exEmp.employmentType === "intern";
    const stipendVal = isRejoinIntern ? Number(exEmp.stipend ?? sal.totalMonthlySalary ?? 0) : 0;
    setRejoiningFromExEmp(exEmp);
    setSelectedPendingEmp(null);
    setAddEmpError("");
    setAddEmpSuccess(null);
    setAutoGenerateCode(true);
    setNewEmpForm({
      name: exEmp.name || "",
      employeeCode: "",
      email: "",
      password: "",
      role: "employee",
      employmentType: isRejoinIntern ? "intern" : "employee",
      designation: exEmp.designation || "",
      department: exEmp.department || "Nexgen",
      officeLocation: exEmp.officeLocation || "Malad West, Mumbai",
      address: exEmp.address || "",
      dateOfJoining: new Date().toISOString().split("T")[0],
      basicSalary: isRejoinIntern ? stipendVal : sal.basic,
      hra: isRejoinIntern ? 0 : sal.hra,
      otherAllowances: isRejoinIntern ? 0 : sal.otherAllowances,
      stipend: stipendVal,
      bankAccount: exEmp.bankAccount || "",
      ifscCode: exEmp.ifscCode || "",
      totalLeaves: policies?.annualLeaves ?? 22,
    });
    setActiveTab("add-employee");
  }

  // ─── Save employee edits ────────────────────────────────────────────────────
  async function saveUser() {
    if (!editingUser) return;
    setSavingUser(true);
    try {
      const totalSalary =
        Math.round(Number(editingUser.basicSalary) || 0) +
        Math.round(Number(editingUser.hra) || 0) +
        Math.round(Number(editingUser.otherAllowances) || 0);
      await fetch("/api/users", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: editingUser.id,
          basicSalary: Math.round(Number(editingUser.basicSalary) || 0),
          hra: Math.round(Number(editingUser.hra) || 0),
          otherAllowances: Math.round(Number(editingUser.otherAllowances) || 0),
          salary: totalSalary,
          totalLeaves: editingUser.totalLeaves,
        }),
      });
      setEditingUser(null);
      await fetchEmployees();
      await fetchPayslipGroups();
    } finally {
      setSavingUser(false);
    }
  }

  async function changeRole(userId: string, newRole: "admin" | "employee") {
    setIsUpdatingRole(true);
    try {
      const res = await fetch("/api/users", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, role: newRole }),
      });
      if (res.ok) {
        setConfirmingRoleChange(null);
        fetchEmployees();
      } else {
        const data = await res.json();
        alert(data.error || "Failed to update role.");
      }
    } catch {
      alert("Something went wrong.");
    } finally {
      setIsUpdatingRole(false);
    }
  }

  // ─── Attendance Excel upload ────────────────────────────────────────────────
  async function handleAttendanceUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setParsingFile(true);
    setAttendanceUploadMsg(null);
    try {
      const approvedLeaves = leaves
        .filter((l) => l.status === "approved" && !l.deletionRequested && l.leaveType !== "UL")
        .map((l) => {
          const user = employees.find((u) => u.id === l.userId);
          return { employeeName: user?.name ?? "Unknown", fromDate: l.fromDate, toDate: l.toDate };
        });

      const approvedWfhs = wfhRequests
        .filter((w) => w.status === "approved" && !w.deletionRequested)
        .map((w) => {
          const user = employees.find((u) => u.id === w.userId);
          return { employeeName: user?.name ?? "Unknown", fromDate: w.fromDate, toDate: w.toDate };
        });

      const manualOverrides = monthlyAttendance.flatMap((m) =>
        m.records.map((r) => ({
          monthLabel: m.monthLabel,
          employeeName: r.employeeName,
          daily: r.daily || [],
        }))
      );
      
      const result = await parseAttendanceFile(file, {
        bankHolidays: policies?.bankHolidays ?? [],
        companyHolidays: policies?.companyHolidays ?? [],
        approvedLeaves,
        approvedWfhs,
        manualOverrides,
        knownUsers: employees,
      });
      if (result.records.length === 0) {
        setAttendanceUploadMsg({ type: "error", text: "No employee records found in the file. Please check the format." });
      } else {
        const entry: MonthlyAttendanceData = { ...result, fileName: file.name };

        // Persist to server (auto-flags >10:30 yellow / >11:00 red & emails report PDFs to registered emails)
        const saveRes = await fetch("/api/monthly-attendance", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...entry, sendEmails: true }),
        });
        const saveData = await saveRes.json().catch(() => ({}));
        const savedEntry: MonthlyAttendanceData =
          saveRes.ok && Array.isArray(saveData?.records)
            ? { ...entry, records: saveData.records }
            : entry;

        // Update local state
        setMonthlyAttendance((prev) => {
          const exists = prev.findIndex((m) => m.monthLabel === savedEntry.monthLabel);
          if (exists !== -1) {
            const updated = [...prev];
            updated[exists] = savedEntry;
            return updated;
          }
          return [...prev, savedEntry].sort((a, b) => {
            const parse = (label: string) => new Date("01 " + label);
            return parse(a.monthLabel).getTime() - parse(b.monthLabel).getTime();
          });
        });
        setSelectedMonth(savedEntry.monthLabel);
        setAttendanceSearch("");
        const yCount = Number(saveData?.lateFlags?.yellow ?? 0);
        const rCount = Number(saveData?.lateFlags?.red ?? 0);
        const mailSum = saveData?.emailSummary as { attempted?: number; sent?: number; skipped?: number; failed?: number } | null | undefined;
        const flagNote =
          yCount > 0 || rCount > 0
            ? ` Late flags: ${yCount} Yellow (>10:30), ${rCount} Red (>11:00).`
            : " No late arrivals after 10:30 AM.";
        const emailNote = mailSum
          ? ` Emailed ${mailSum.sent ?? 0}/${mailSum.attempted ?? 0} report(s)${(mailSum.failed ?? 0) > 0 ? ` (${mailSum.failed} failed)` : ""}.`
          : "";
        setAttendanceUploadMsg({
          type: "success",
          text: `Uploaded ${result.records.length} records for ${result.monthLabel}${
            result.rawRange ? ` (${result.rawRange})` : ""
          }.${flagNote}${emailNote}`,
        });
      }
    } catch {
      setAttendanceUploadMsg({ type: "error", text: "Failed to parse the file. Please ensure it matches the expected format." });
    } finally {
      setParsingFile(false);
      e.target.value = "";
    }
  }

  // ─── Delete a single month's attendance data ───────────────────────────────
  async function handleDeleteMonth(monthLabel: string) {
    setDeletingMonthInProgress(true);
    try {
      await fetch(`/api/monthly-attendance?monthLabel=${encodeURIComponent(monthLabel)}`, {
        method: "DELETE",
      });
      setMonthlyAttendance((prev) => prev.filter((m) => m.monthLabel !== monthLabel));
      // If deleted month was selected, move to previous/next or null
      setSelectedMonth((prev) => {
        if (prev !== monthLabel) return prev;
        const remaining = monthlyAttendance.filter((m) => m.monthLabel !== monthLabel);
        return remaining.length > 0 ? remaining[remaining.length - 1].monthLabel : null;
      });
      // If employees tab was filtered to this month, clear that filter too
      setEmpMonthFilter((prev) => (prev === monthLabel ? null : prev));
      setAttendanceUploadMsg({ type: "success", text: `${monthLabel} data deleted successfully.` });
    } catch {
      setAttendanceUploadMsg({ type: "error", text: "Failed to delete month data. Please try again." });
    } finally {
      setDeletingMonthInProgress(false);
      setDeletingMonth(null);
    }
  }

  // ─── Approve / reject leave ─────────────────────────────────────────────────
  async function updateLeave(
    leaveId: string,
    userId: string,
    status: "approved" | "rejected"
  ) {
    setUpdatingLeave(leaveId);
    setLeaveActionNotice(null);
    const empName = employees.find((e) => e.id === userId)?.name || "Employee";
    try {
      const res = await fetch("/api/leaves", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leaveId, userId, status }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setLeaveActionNotice({
          type: "error",
          text: data.error || `Failed to mark leave as ${status} for ${empName}.`,
        });
        return;
      }
      setLeaves((prev) =>
        prev.map((l) =>
          l.id === leaveId
            ? {
                ...l,
                status,
                ...(typeof data.updatedLeave?.appliedLeaves === "number"
                  ? { appliedLeaves: data.updatedLeave.appliedLeaves }
                  : {}),
                ...(typeof data.updatedLeave?.appliedAbsent === "number"
                  ? { appliedAbsent: data.updatedLeave.appliedAbsent }
                  : {}),
              }
            : l
        )
      );
      const mailNote =
        data.emailSent === true
          ? " Notification email sent."
          : data.emailError
          ? ` (Email notice skipped: ${data.emailError})`
          : "";
      setLeaveActionNotice({
        type: "success",
        text: data.alreadyProcessed
          ? `Leave was already ${status} for ${empName}. Refreshed status.`
          : `Leave ${status} for ${empName}.${mailNote}`,
      });
      await Promise.all([
        fetchLeaves(),
        fetchEmployees(),
        fetchMonthlyAttendance(),
        fetchAttendanceLogs(),
      ]);
    } catch {
      setLeaveActionNotice({
        type: "error",
        text: `Network error while updating leave for ${empName}.`,
      });
    } finally {
      setUpdatingLeave(null);
    }
  }

  // ─── Approve / reject WFH ────────────────────────────────────────────────
  async function updateWfh(
    wfhId: string,
    userId: string,
    status: "approved" | "rejected"
  ) {
    setUpdatingWfh(wfhId);
    try {
      const res = await fetch("/api/work-from-home", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wfhId, userId, status }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setWfhRequests((prev) =>
          prev.map((w) =>
            w.id === wfhId
              ? {
                  ...w,
                  status,
                  ...(typeof data.updatedWfh?.appliedPresent === "number"
                    ? { appliedPresent: data.updatedWfh.appliedPresent }
                    : {}),
                }
              : w
          )
        );
      }
      await Promise.all([
        fetchWfh(),
        fetchLeaves(),
        fetchEmployees(),
        fetchMonthlyAttendance(),
        fetchAttendanceLogs(),
      ]);
    } finally {
      setUpdatingWfh(null);
    }
  }
  // ─── Confirm deletion — admin tick ────────────────────────────────────────────
  async function confirmDeletion(leaveId: string) {
    setConfirmingDeletion(leaveId);
    setLeaveActionNotice(null);
    try {
      const res = await fetch("/api/leaves", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "confirm_deletion", leaveId }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setLeaves((prev) =>
          prev.map((l) => (l.id === leaveId ? { ...l, deletionRequested: true, deletionStatus: "approved" } : l))
        );
      }
      setLeaveActionNotice(
        res.ok
          ? { type: "success", text: "Leave deletion approved and employee balance restored." }
          : { type: "error", text: data.error || "Failed to confirm deletion." }
      );
      await Promise.all([
        fetchLeaves(),
        fetchEmployees(),
        fetchMonthlyAttendance(),
        fetchAttendanceLogs(),
      ]);
    } finally {
      setConfirmingDeletion(null);
    }
  }

  // ─── Confirm WFH deletion — admin tick ───────────────────────────────────
  async function confirmWfhDeletion(wfhId: string) {
    setConfirmingWfhDeletion(wfhId);
    try {
      const res = await fetch("/api/work-from-home", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "confirm_deletion", wfhId }),
      });
      if (res.ok) {
        setWfhRequests((prev) =>
          prev.map((w) => (w.id === wfhId ? { ...w, deletionRequested: true, deletionStatus: "approved" } : w))
        );
      }
      await Promise.all([fetchWfh(), fetchMonthlyAttendance(), fetchAttendanceLogs()]);
    } finally {
      setConfirmingWfhDeletion(null);
    }
  }

  // ─── Reject deletion — admin cross ────────────────────────────────────────────
  async function rejectDeletion(leaveId: string) {
    setRejectingDeletion(leaveId);
    setLeaveActionNotice(null);
    try {
      const res = await fetch("/api/leaves", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reject_deletion", leaveId }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setLeaves((prev) =>
          prev.map((l) => (l.id === leaveId ? { ...l, deletionRequested: true, deletionStatus: "rejected" } : l))
        );
      }
      setLeaveActionNotice(
        res.ok
          ? { type: "success", text: "Leave deletion request rejected." }
          : { type: "error", text: data.error || "Failed to reject deletion." }
      );
      await Promise.all([fetchLeaves(), fetchAttendanceLogs()]);
    } finally {
      setRejectingDeletion(null);
    }
  }

  // ─── Reject WFH deletion — admin cross ───────────────────────────────────
  async function rejectWfhDeletion(wfhId: string) {
    setRejectingWfhDeletion(wfhId);
    try {
      const res = await fetch("/api/work-from-home", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reject_deletion", wfhId }),
      });
      if (res.ok) {
        setWfhRequests((prev) =>
          prev.map((w) => (w.id === wfhId ? { ...w, deletionRequested: true, deletionStatus: "rejected" } : w))
        );
      }
      await Promise.all([fetchWfh(), fetchAttendanceLogs()]);
    } finally {
      setRejectingWfhDeletion(null);
    }
  }
  // ─── Logout ─────────────────────────────────────────────────────────────────
  async function logout() {
    await fetch("/api/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: "admin" }),
    });
    router.push("/login");
  }

  if (!currentUser) {
    return (
      <DroxcareLoader
        label="Loading Admin Workspace"
        sublabel="Syncing employees, attendance & payroll..."
      />
    );
  }

  const payslipMonthLabel = payslipMonthValue
    ? monthValueToLabel(payslipMonthValue)
    : getPayslipWindowInfo().payslipMonthLabel;

  const downloadPayslip = async (record: PayslipRecord) => {
    const pdfBytes = await createPayslipPdfBytes(mapPayslipRecordToPdfInput(record));
    const bytes = Uint8Array.from(pdfBytes);
    const blob = new Blob([bytes], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    const safeName = (record.employeeName ?? "employee").replace(/\s+/g, "_");
    const safeMonth = record.monthLabel.replace(/\s+/g, "_");
    const link = document.createElement("a");
    link.href = url;
    link.download = `Payslip_${safeMonth}_${safeName}.pdf`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const viewPayslip = async (record: PayslipRecord) => {
    const pdfBytes = await createPayslipPdfBytes(mapPayslipRecordToPdfInput(record));
    const bytes = Uint8Array.from(pdfBytes);
    const blob = new Blob([bytes], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    window.open(url, "_blank", "noopener,noreferrer");
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const availableYears = Array.from(
    new Set(
      leaves
        .map((l) => (l.postedOn ?? "").slice(0, 4))
        .filter((y) => y.length === 4)
    )
  ).sort((a, b) => parseInt(b) - parseInt(a));

  const availableWfhYears = Array.from(
    new Set(
      wfhRequests
        .map((r) => (r.postedOn ?? "").slice(0, 4))
        .filter((y) => y.length === 4)
    )
  ).sort((a, b) => parseInt(b) - parseInt(a));

  const activeEmployees = employees.filter((e) => !e.isExEmployee);
  const exEmployeesList = employees.filter((e) => !!e.isExEmployee);
  const exEmployeeIdSet = new Set(exEmployeesList.map((e) => e.id));
  const exEmployeeNameSet = new Set(exEmployeesList.map((e) => normalizeName(e.name ?? "")));
  const exEmployeeLeavesList = leaves
    .filter((l) => !l.adminHidden && exEmployeeIdSet.has(l.userId))
    .sort((a, b) => new Date((b.postedOn ?? b.fromDate ?? "").toString()).getTime() - new Date((a.postedOn ?? a.fromDate ?? "").toString()).getTime());
  const exEmployeeWfhList = wfhRequests
    .filter((r) => !r.adminHidden && exEmployeeIdSet.has(r.userId))
    .sort((a, b) => new Date((b.postedOn ?? b.fromDate ?? "").toString()).getTime() - new Date((a.postedOn ?? a.fromDate ?? "").toString()).getTime());

  const effectiveLeaveQuery = leaveSearch.trim() || globalSearch.trim();
  const baseLeavesList = leaves
    .filter((l) => !l.adminHidden && !exEmployeeIdSet.has(l.userId))
    .filter((l) => !leaveYearFilter || (l.postedOn ?? "").startsWith(leaveYearFilter))
    .filter((l) => !monthFilter || (l.postedOn ?? "").startsWith(monthFilter))
    .filter((l) => leaveTypeFilter === "all" || (l.leaveType || "SL") === leaveTypeFilter)
    .filter((l) => {
      if (!effectiveLeaveQuery) return true;
      const q = normalizeName(effectiveLeaveQuery);
      const emp = employees.find((e) => e.id === l.userId);
      return (
        normalizeName(emp?.name ?? "").includes(q) ||
        normalizeName(String((emp as any)?.employeeCode ?? (emp as any)?.empCode ?? "")).includes(q) ||
        normalizeName(l.reason ?? "").includes(q) ||
        (l.fromDate ?? "").includes(effectiveLeaveQuery)
      );
    });

  const leaveCounts = {
    all: baseLeavesList.length,
    pending: baseLeavesList.filter((l) => l.status === "pending" && !l.deletionRequested).length,
    approved: baseLeavesList.filter((l) => l.status === "approved" && !l.deletionRequested).length,
    rejected: baseLeavesList.filter((l) => l.status === "rejected" && !l.deletionRequested).length,
    deleted: baseLeavesList.filter((l) => !!l.deletionRequested).length,
    deletedPending: baseLeavesList.filter((l) => !!l.deletionRequested && (!l.deletionStatus || l.deletionStatus === "pending")).length,
  };

  const filteredLeavesByStatus = baseLeavesList
    .filter((l) => {
      if (leaveStatusFilter === "all") return true;
      if (leaveStatusFilter === "deleted") return !!l.deletionRequested;
      if (leaveStatusFilter === "pending") return l.status === "pending" && !l.deletionRequested;
      if (leaveStatusFilter === "approved") return l.status === "approved" && !l.deletionRequested;
      if (leaveStatusFilter === "rejected") return l.status === "rejected" && !l.deletionRequested;
      return true;
    })
    .sort((a, b) => {
      const aTime = new Date((a.postedOn ?? a.fromDate ?? "").toString()).getTime();
      const bTime = new Date((b.postedOn ?? b.fromDate ?? "").toString()).getTime();
      return bTime - aTime;
    });

  const filteredLeaves = effectiveLeaveQuery
    ? sortAndFilterBySearch(
        filteredLeavesByStatus,
        effectiveLeaveQuery,
        (l) => employees.find((e) => e.id === l.userId)?.name ?? "",
        (l) => {
          const emp = employees.find((e) => e.id === l.userId);
          return [(emp as any)?.employeeCode ?? (emp as any)?.empCode, l.reason, l.fromDate];
        },
        (a, b) =>
          new Date((b.postedOn ?? b.fromDate ?? "").toString()).getTime() -
          new Date((a.postedOn ?? a.fromDate ?? "").toString()).getTime()
      )
    : filteredLeavesByStatus;

  const effectiveWfhQuery = wfhSearch.trim() || globalSearch.trim();
  const baseWfhList = wfhRequests
    .filter((r) => !r.adminHidden && !exEmployeeIdSet.has(r.userId))
    .filter((r) => !wfhYearFilter || (r.postedOn ?? "").startsWith(wfhYearFilter))
    .filter((r) => !wfhMonthFilter || (r.postedOn ?? "").startsWith(wfhMonthFilter))
    .filter((r) => {
      if (wfhStatusFilter === "all") return true;
      if (wfhStatusFilter === "deleted") return !!r.deletionRequested;
      if (wfhStatusFilter === "pending") return r.status === "pending" && !r.deletionRequested;
      if (wfhStatusFilter === "approved") return r.status === "approved" && !r.deletionRequested;
      if (wfhStatusFilter === "rejected") return r.status === "rejected" && !r.deletionRequested;
      return true;
    })
    .sort((a, b) => {
      const aTime = new Date((a.postedOn ?? a.fromDate ?? "").toString()).getTime();
      const bTime = new Date((b.postedOn ?? b.fromDate ?? "").toString()).getTime();
      return bTime - aTime;
    });

  const filteredWfh = effectiveWfhQuery
    ? sortAndFilterBySearch(
        baseWfhList,
        effectiveWfhQuery,
        (r) => employees.find((e) => e.id === r.userId)?.name ?? "",
        (r) => {
          const emp = employees.find((e) => e.id === r.userId);
          return [(emp as any)?.employeeCode ?? (emp as any)?.empCode, r.reason, r.fromDate];
        },
        (a, b) =>
          new Date((b.postedOn ?? b.fromDate ?? "").toString()).getTime() -
          new Date((a.postedOn ?? a.fromDate ?? "").toString()).getTime()
      )
    : baseWfhList;

  // Employees detected in attendance sheets who are not registered in the system (new employees only)
  const unconfiguredEmployees = (() => {
    const registeredNames = new Set(employees.map((u) => normalizeName(u.name || "")));
    const unconfiguredMap = new Map<string, { name: string; employeeCode: string; months: string[] }>();

    for (const m of monthlyAttendance) {
      for (const r of m.records || []) {
        const norm = normalizeName(r.employeeName || "");
        if (!norm) continue;
        // Skip non-employee eSSL rows (e.g. "31", "Kavita", "Kartika", "Safiya", "Rahul", numeric placeholders)
        if (!isValidAttendanceEmployeeRow({ employeeName: r.employeeName, employeeCode: r.employeeCode })) continue;
        // Match against registered users by EITHER Employee Code OR Name
        if (matchAttendanceRecordToUser({ employeeCode: r.employeeCode, employeeName: r.employeeName }, employees)) continue;
        // Skip registered users and known existing/historical staff
        if (registeredNames.has(norm) || KNOWN_EXISTING_STAFF.has(norm)) continue;

        const existing = unconfiguredMap.get(norm);
        if (existing) {
          if (!existing.months.includes(m.monthLabel)) existing.months.push(m.monthLabel);
          if ((!existing.employeeCode || existing.employeeCode === "—") && r.employeeCode && r.employeeCode !== "—") {
            existing.employeeCode = r.employeeCode;
          }
        } else {
          unconfiguredMap.set(norm, {
            name: r.employeeName,
            employeeCode: r.employeeCode && r.employeeCode !== "—" ? r.employeeCode : "",
            months: [m.monthLabel],
          });
        }
      }
    }
    return Array.from(unconfiguredMap.values());
  })();

  // ─── UI ──────────────────────────────────────────────────────────────────────
  const pendingLeavesList = leaves.filter((l) => !l.adminHidden && !exEmployeeIdSet.has(l.userId) && l.status === "pending" && !l.deletionRequested);
  const pendingDeletionLeavesList = leaves.filter(
    (l) => !l.adminHidden && !exEmployeeIdSet.has(l.userId) && !!l.deletionRequested && (!l.deletionStatus || l.deletionStatus === "pending")
  );
  const pendingWfhList = wfhRequests.filter((w) => !w.adminHidden && !exEmployeeIdSet.has(w.userId) && w.status === "pending" && !w.deletionRequested);
  const openResignationsList = resignations.filter((r) => r.status === "pending" || r.status === "discussion");
  const totalPendingRequests = pendingLeavesList.length + pendingDeletionLeavesList.length + pendingWfhList.length + openResignationsList.length;

  const greetingHour = new Date().getHours();
  const greetingText = greetingHour < 12 ? "Good Morning" : greetingHour < 17 ? "Good Afternoon" : "Good Evening";

  const sidebarItems: Array<{ id: Tab; label: string; badge?: number; icon: string }> = [
    { id: "dashboard", label: "Dashboard", icon: "M4 5a1 1 0 011-1h4a1 1 0 011 1v5a1 1 0 01-1 1H5a1 1 0 01-1-1V5zm10 0a1 1 0 011-1h4a1 1 0 011 1v2a1 1 0 01-1 1h-4a1 1 0 01-1-1V5zm-10 9a1 1 0 011-1h4a1 1 0 011 1v5a1 1 0 01-1 1H5a1 1 0 01-1-1v-5zm10-3a1 1 0 011-1h4a1 1 0 011 1v8a1 1 0 01-1 1h-4a1 1 0 01-1-1v-8z" },
    { id: "employees", label: "Employees", icon: "M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" },
    { id: "ex-employees", label: "Ex-Employees", badge: exEmployeesList.length, icon: "M13 7a4 4 0 11-8 0 4 4 0 018 0zM9 14a6 6 0 00-6 6v1h12v-1a6 6 0 00-6-6zM21 12h-6" },
    { id: "attendance", label: "Time Attendance", icon: "M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" },
    { id: "leaves", label: "Leave Requests", badge: pendingLeavesList.length + pendingDeletionLeavesList.length, icon: "M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" },
    { id: "wfh", label: "Work From Home", badge: pendingWfhList.length, icon: "M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" },
    { id: "resignations", label: "Resignations", badge: openResignationsList.length, icon: "M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" },
    { id: "payslip", label: "Payroll & Payslips", icon: "M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" },
    { id: "logs", label: "Audit Logs", icon: "M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" },
    { id: "history", label: "Year History", icon: "M5 8h14M5 8a2 2 0 110-4h14a2 2 0 110 4M5 8v10a2 2 0 002 2h10a2 2 0 002-2V8m-9 4h4" },
    { id: "add-employee", label: "Add Employee", badge: unconfiguredEmployees.length, icon: "M18 9v3m0 0v3m0-3h3m-3 0h-3m-2-5a4 4 0 11-8 0 4 4 0 018 0zM3 20a6 6 0 0112 0v1H3v-1z" },
    ...(isKrunalOfferAdmin(currentUser)
      ? [
          {
            id: "offers" as Tab,
            label: "Offer Letters",
            icon: "M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z",
          },
          {
            id: "salary-sheet" as Tab,
            label: "Salary Sheet",
            icon: "M3 10h18M3 14h18m-9-4v8m-7 0h14a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z",
          },
        ]
      : []),
    { id: "profile", label: "Profile Settings", icon: "M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" },
  ];

  return (
    <div className="min-h-screen bg-[#F8F9FA] text-[#424242] flex">
      {/* Mobile Sidebar Backdrop */}
      {mobileSidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-[#121214]/60 backdrop-blur-sm lg:hidden animate-fade"
          onClick={() => setMobileSidebarOpen(false)}
        />
      )}

      {/* Left Droxcare Ink/Plum Sidebar */}
      <aside
        className={`fixed lg:sticky top-0 left-0 z-50 h-screen w-64 shrink-0 hris-sidebar text-white flex flex-col overflow-hidden shadow-2xl shadow-black/30 transition-transform duration-300 ease-out ${
          mobileSidebarOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0"
        }`}
      >
        <TriangularAmbientBg variant="dark" />

        {/* Brand */}
        <div className="relative px-6 pt-7 pb-5 flex items-center justify-between border-b border-white/10">
          <DroxcareLogo theme="dark" size="md" subtitle="Admin Workspace" />
          <button
            onClick={() => setMobileSidebarOpen(false)}
            className="lg:hidden text-white/80 hover:text-[#FFAC80] text-lg"
            aria-label="Close menu"
          >
            ✕
          </button>
        </div>

        {/* Navigation */}
        <div className="relative flex-1 overflow-y-auto px-3.5 py-4 space-y-6">
          <div>
            <p className="px-3 text-[10px] font-bold uppercase tracking-widest text-[#FFAC80]/75 mb-2">
              Menu
            </p>
            <nav className="space-y-1">
              {sidebarItems.map((item) => {
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileSidebarOpen(false);
                    }}
                    className={`w-full flex items-center justify-between gap-2.5 px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-medium transition-all duration-200 ${
                      isActive
                        ? "bg-[#FF5800] text-white font-bold shadow-lg shadow-orange-950/35 translate-x-0.5"
                        : "text-slate-200 hover:bg-white/10 hover:text-[#FFAC80] hover:translate-x-0.5"
                    }`}
                  >
                    <span className="flex items-center gap-3 truncate">
                      <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={item.icon} />
                      </svg>
                      <span className="truncate">{item.label}</span>
                    </span>
                    {typeof item.badge === "number" && item.badge > 0 && (
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
                          isActive
                            ? "bg-white text-[#FF5800]"
                            : item.id === "add-employee"
                            ? "bg-[#FFAC80] text-[#121214]"
                            : "bg-[#FF5800] text-white"
                        }`}
                      >
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          <div>
            <p className="px-3 text-[10px] font-bold uppercase tracking-widest text-[#FFAC80]/75 mb-2">
              Settings
            </p>
            <nav className="space-y-1">
              <button
                onClick={() => {
                  setActiveTab("policies");
                  setMobileSidebarOpen(false);
                }}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-medium transition-all duration-200 ${
                  activeTab === "policies"
                    ? "bg-[#FF5800] text-white font-bold shadow-lg shadow-orange-950/35 translate-x-0.5"
                    : "text-slate-200 hover:bg-white/10 hover:text-[#FFAC80] hover:translate-x-0.5"
                }`}
              >
                <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                </svg>
                <span>Policies &amp; Rates</span>
              </button>
              <button
                onClick={logout}
                className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-medium text-rose-100 hover:bg-rose-500/25 hover:text-white transition-all duration-200"
              >
                <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
                </svg>
                <span>Logout</span>
              </button>
            </nav>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar */}
        <header className="sticky top-0 z-20 bg-white/90 backdrop-blur-md border-b border-slate-200/80">
          <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 h-16 sm:h-20 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 flex-1 max-w-md">
              <button
                onClick={() => setMobileSidebarOpen(true)}
                className="lg:hidden p-2 rounded-xl bg-orange-50 text-[#FF5800] hover:bg-orange-100 transition-colors"
                aria-label="Open menu"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
                </svg>
              </button>
              <div className="relative flex-1">
                <svg className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
                <input
                  type="text"
                  value={globalSearch}
                  onFocus={() => setSearchDropdownOpen(true)}
                  onBlur={() => setTimeout(() => setSearchDropdownOpen(false), 180)}
                  onChange={(e) => {
                    const val = e.target.value;
                    setGlobalSearch(val);
                    setSearchDropdownOpen(true);
                    setAttendanceSearch(val);
                    setLeaveSearch(val);
                    setWfhSearch(val);
                    setPayslipSearch(val);
                    setExEmpSearch(val);
                    setLogsSearch(val);
                    setHistorySearch(val);
                    setResignationSearch(val);
                  }}
                  placeholder="Search employee name, code, payslips, requests, logs..."
                  className="w-full pl-10 pr-8 py-2 rounded-full bg-[#F4F5F7] border border-transparent focus:bg-white focus:border-[#FF5800] focus:outline-none focus:ring-2 focus:ring-[#FF5800]/20 text-xs sm:text-sm text-[#121214] transition-all"
                />
                {globalSearch && (
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setGlobalSearch("");
                      setAttendanceSearch("");
                      setLeaveSearch("");
                      setWfhSearch("");
                      setPayslipSearch("");
                      setExEmpSearch("");
                      setLogsSearch("");
                      setHistorySearch("");
                      setResignationSearch("");
                      setSearchDropdownOpen(false);
                    }}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 text-xs font-bold"
                    aria-label="Clear search"
                  >
                    ✕
                  </button>
                )}

                {/* Automatic Employee Search Dropdown */}
                {searchDropdownOpen && globalSearch.trim().length > 0 && (() => {
                  const q = normalizeName(globalSearch);
                  const scoreMatch = (name: string) => {
                    const n = normalizeName(name);
                    if (n.startsWith(q)) return 0;
                    if (n.split(/\s+/).some((word) => word.startsWith(q))) return 1;
                    return 2;
                  };

                  type SearchCandidate = {
                    empCode: string;
                    name: string;
                    email: string;
                    designation: string;
                    userId?: string;
                    photoUrl?: string;
                    exEmployeeAt?: string;
                    isEx: boolean;
                  };

                  // Active pool: active registered users + active attendance-sheet names
                  const candidateMap = new Map<string, SearchCandidate>();
                  for (const u of activeEmployees) {
                    const code = String((u as any).employeeCode || (u as any).empCode || "—");
                    candidateMap.set(normalizeName(u.name || ""), {
                      empCode: code,
                      name: u.name,
                      email: u.email || "",
                      designation: u.designation || u.role || "Employee",
                      userId: u.id,
                      photoUrl: u.photoUrl,
                      isEx: false,
                    });
                  }
                  for (const m of monthlyAttendance) {
                    for (const rec of m.records || []) {
                      const norm = normalizeName(rec.employeeName || "");
                      if (!norm || /^\d+$/.test(norm) || norm.length <= 2) continue;
                      if (exEmployeeNameSet.has(norm) || candidateMap.has(norm)) continue;
                      candidateMap.set(norm, {
                        empCode: rec.employeeCode || "—",
                        name: rec.employeeName,
                        email: "Attendance record only",
                        designation: "Staff",
                        isEx: false,
                      });
                    }
                  }

                  const activeMatches = Array.from(candidateMap.values())
                    .filter(
                      (c) =>
                        normalizeName(c.name).includes(q) ||
                        normalizeName(c.email).includes(q) ||
                        normalizeName(c.empCode).includes(q)
                    )
                    .sort((a, b) => {
                      const sa = scoreMatch(a.name);
                      const sb = scoreMatch(b.name);
                      if (sa !== sb) return sa - sb;
                      return a.name.localeCompare(b.name);
                    });

                  // Only check Ex-Employees when the searched name is NOT found in active Employees
                  const exMatches: SearchCandidate[] =
                    activeMatches.length === 0
                      ? exEmployeesList
                          .filter(
                            (u) =>
                              normalizeName(u.name || "").includes(q) ||
                              normalizeName(u.email || "").includes(q) ||
                              normalizeName(String((u as any).employeeCode || (u as any).empCode || "")).includes(q)
                          )
                          .map((u) => ({
                            empCode: String((u as any).employeeCode || (u as any).empCode || "—"),
                            name: u.name,
                            email: u.email || "",
                            designation: u.designation || "Ex-Employee",
                            userId: u.id,
                            photoUrl: u.photoUrl,
                            exEmployeeAt: u.exEmployeeAt,
                            isEx: true,
                          }))
                          .sort((a, b) => {
                            const sa = scoreMatch(a.name);
                            const sb = scoreMatch(b.name);
                            if (sa !== sb) return sa - sb;
                            return a.name.localeCompare(b.name);
                          })
                      : [];

                  const results = activeMatches.length > 0 ? activeMatches : exMatches;
                  const showingExFallback = activeMatches.length === 0 && exMatches.length > 0;

                  return (
                    <div className="absolute left-0 right-0 mt-2 rounded-2xl border border-slate-200 bg-white shadow-2xl z-50 overflow-hidden animate-modal">
                      <div
                        className={`px-3.5 py-2 text-[10px] font-bold uppercase tracking-wider flex items-center justify-between border-b ${
                          showingExFallback
                            ? "bg-slate-50 text-slate-400 border-slate-100"
                            : "bg-[#FFF4EE]/70 text-[#B83D00] border-[#FFAC80]/30"
                        }`}
                      >
                        <span>
                          {showingExFallback
                            ? `Not in Employees — Found in Ex-Employees (${exMatches.length})`
                            : activeMatches.length > 0
                            ? `Employees (${activeMatches.length})`
                            : "Search Results"}
                        </span>
                        {results.length > 0 && (
                          <span className="font-normal normal-case text-[10px]">
                            Click to view details
                          </span>
                        )}
                      </div>

                      <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
                        {results.length === 0 ? (
                          <div className="px-4 py-5 text-center text-xs text-slate-400">
                            No employee or ex-employee matching &ldquo;{globalSearch}&rdquo;
                          </div>
                        ) : (
                          results.slice(0, 12).map((item, i) => (
                            <button
                              key={`${item.userId || item.name}-${i}`}
                              type="button"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => {
                                setSearchDropdownOpen(false);
                                setSelectedEmpDetail({
                                  empCode: item.empCode,
                                  empName: item.name,
                                  userId: item.userId,
                                });
                              }}
                              className={`w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-3 transition-colors ${
                                item.isEx
                                  ? "bg-slate-50/60 hover:bg-slate-100/80 text-slate-400"
                                  : "hover:bg-[#FFF4EE]/60 text-[#121214]"
                              }`}
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                {item.photoUrl ? (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img
                                    src={item.photoUrl}
                                    alt={item.name}
                                    className={`w-8 h-8 rounded-full object-cover shrink-0 ${
                                      item.isEx ? "opacity-55 grayscale" : "border border-[#FFAC80]/60"
                                    }`}
                                  />
                                ) : (
                                  <div
                                    className={`w-8 h-8 rounded-full font-bold text-xs flex items-center justify-center shrink-0 ${
                                      item.isEx
                                        ? "bg-slate-200/80 text-slate-400"
                                        : "bg-[#FFE5D6] text-[#B83D00]"
                                    }`}
                                  >
                                    {item.name?.[0]?.toUpperCase() || "E"}
                                  </div>
                                )}
                                <div className="min-w-0">
                                  <div
                                    className={`text-xs sm:text-sm font-bold truncate ${
                                      item.isEx ? "text-slate-500" : "text-[#121214]"
                                    }`}
                                  >
                                    {item.name}
                                  </div>
                                  <div
                                    className={`text-[11px] truncate ${
                                      item.isEx ? "text-slate-400" : "text-slate-500"
                                    }`}
                                  >
                                    Code: {item.empCode} • {item.designation}
                                  </div>
                                </div>
                              </div>

                              <span
                                className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                  item.isEx
                                    ? "bg-slate-200/70 text-slate-500"
                                    : "bg-[#FFF4EE] text-[#FF5800]"
                                }`}
                              >
                                {item.isEx ? "Ex-Employee" : "Details →"}
                              </span>
                            </button>
                          ))
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>

            <div className="flex items-center gap-3 relative">
              <div className="relative">
                <button
                  onClick={() => setNotificationsOpen((v) => !v)}
                  title="Pending leave, deletion & WFH notifications"
                  className="relative p-2.5 rounded-full bg-[#F4F5F7] hover:bg-orange-50 text-[#424242] hover:text-[#FF5800] transition-colors"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
                  </svg>
                  {totalPendingRequests > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-[#FF5800] text-white text-[9px] font-bold flex items-center justify-center">
                      {totalPendingRequests}
                    </span>
                  )}
                </button>

                {notificationsOpen && (
                  <div className="absolute right-0 mt-2 w-80 sm:w-96 rounded-2xl bg-white border border-slate-200 shadow-2xl z-50 overflow-hidden animate-modal">
                    <div className="px-4 py-3 bg-[#121214] text-white flex items-center justify-between">
                      <span className="text-xs font-bold tracking-wide">
                        Action Notifications ({totalPendingRequests})
                      </span>
                      <button
                        onClick={() => setNotificationsOpen(false)}
                        className="text-white/70 hover:text-white text-xs"
                      >
                        ✕
                      </button>
                    </div>
                    <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                      {totalPendingRequests === 0 ? (
                        <div className="px-4 py-6 text-center text-xs text-slate-400">
                          All leave, deletion &amp; WFH requests are resolved.
                        </div>
                      ) : (
                        <>
                          {pendingLeavesList.slice(0, 5).map((l) => {
                            const emp = employees.find((e) => e.id === l.userId);
                            return (
                              <button
                                key={`notif-leave-${l.id}`}
                                onClick={() => {
                                  setNotificationsOpen(false);
                                  setLeaveStatusFilter("pending");
                                  setActiveTab("leaves");
                                }}
                                className="w-full text-left px-4 py-3 hover:bg-[#FFF4EE]/60 transition-colors flex items-start gap-2.5"
                              >
                                <span className="w-2 h-2 rounded-full bg-[#FF5800] mt-1.5 shrink-0" />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-xs font-bold text-slate-800 truncate">
                                      {emp?.name || "Employee"} • {l.leaveType || "Leave"}
                                    </span>
                                    <span className="text-[10px] font-semibold text-[#FF5800] shrink-0">Pending</span>
                                  </div>
                                  <div className="text-[11px] text-slate-500 truncate mt-0.5">
                                    {l.fromDate} → {l.toDate}
                                  </div>
                                </div>
                              </button>
                            );
                          })}
                          {pendingDeletionLeavesList.slice(0, 3).map((l) => {
                            const emp = employees.find((e) => e.id === l.userId);
                            return (
                              <button
                                key={`notif-del-${l.id}`}
                                onClick={() => {
                                  setNotificationsOpen(false);
                                  setLeaveStatusFilter("deleted");
                                  setActiveTab("leaves");
                                }}
                                className="w-full text-left px-4 py-3 hover:bg-rose-50/60 transition-colors flex items-start gap-2.5"
                              >
                                <span className="w-2 h-2 rounded-full bg-rose-500 mt-1.5 shrink-0" />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-xs font-bold text-slate-800 truncate">
                                      {emp?.name || "Employee"} • Deletion Req.
                                    </span>
                                    <span className="text-[10px] font-semibold text-rose-600 shrink-0">Review</span>
                                  </div>
                                  <div className="text-[11px] text-slate-500 truncate mt-0.5">
                                    {l.fromDate} → {l.toDate}
                                  </div>
                                </div>
                              </button>
                            );
                          })}
                          {pendingWfhList.slice(0, 3).map((w) => {
                            const emp = employees.find((e) => e.id === w.userId);
                            return (
                              <button
                                key={`notif-wfh-${w.id}`}
                                onClick={() => {
                                  setNotificationsOpen(false);
                                  setWfhStatusFilter("pending");
                                  setActiveTab("wfh");
                                }}
                                className="w-full text-left px-4 py-3 hover:bg-sky-50/60 transition-colors flex items-start gap-2.5"
                              >
                                <span className="w-2 h-2 rounded-full bg-sky-500 mt-1.5 shrink-0" />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-xs font-bold text-slate-800 truncate">
                                      {emp?.name || "Employee"} • WFH
                                    </span>
                                    <span className="text-[10px] font-semibold text-sky-600 shrink-0">Pending</span>
                                  </div>
                                  <div className="text-[11px] text-slate-500 truncate mt-0.5">
                                    {w.fromDate} → {w.toDate}
                                  </div>
                                </div>
                              </button>
                            );
                          })}
                        </>
                      )}
                    </div>
                    <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-100 flex items-center justify-between">
                      <button
                        onClick={() => {
                          setNotificationsOpen(false);
                          setLeaveStatusFilter("pending");
                          setActiveTab("leaves");
                        }}
                        className="text-xs font-semibold text-[#FF5800] hover:text-[#B83D00]"
                      >
                        Review Leaves →
                      </button>
                      <button
                        onClick={() => {
                          setNotificationsOpen(false);
                          setWfhStatusFilter("pending");
                          setActiveTab("wfh");
                        }}
                        className="text-xs font-semibold text-slate-600 hover:text-[#121214]"
                      >
                        WFH ({pendingWfhList.length}) →
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <button
                onClick={() => setActiveTab("add-employee")}
                className="hidden sm:inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#FF5800] hover:bg-[#E04D00] text-white text-xs font-semibold shadow-sm shadow-orange-500/25 transition-all active:scale-95"
              >
                <span>+ Add New</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab("profile")}
                title="Open Admin Profile Settings"
                className="flex items-center gap-2.5 pl-2 border-l border-slate-200 hover:opacity-90 transition-opacity"
              >
                {currentUser.photoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={currentUser.photoUrl}
                    alt={currentUser.name}
                    className="w-9 h-9 rounded-full object-cover border border-[#FFAC80] shadow-sm"
                  />
                ) : (
                  <div className="w-9 h-9 rounded-full bg-gradient-to-br from-[#FF5800] to-[#1B1319] text-white font-bold text-sm flex items-center justify-center shadow-sm">
                    {currentUser.name?.[0]?.toUpperCase() || "A"}
                  </div>
                )}
                <div className="hidden md:block text-left">
                  <div className="text-xs font-bold text-[#121214] leading-tight">{currentUser.name}</div>
                  <div className="text-[10px] text-[#424242] font-medium">HR Administrator</div>
                </div>
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
          {/* New year global banner */}
          {newYearBanner && (
            <div className="flex items-start gap-3 mb-6 bg-amber-50 border border-amber-200 rounded-2xl px-5 py-4 animate-enter">
              <span className="text-amber-500 text-xl flex-shrink-0">🎉</span>
              <p className="flex-1 text-sm font-medium text-amber-800">{newYearBanner}</p>
              <button onClick={() => setNewYearBanner(null)} className="text-amber-400 hover:text-amber-600 text-lg leading-none flex-shrink-0">✕</button>
            </div>
          )}

          {/* Unconfigured Attendance Employees Global Alert Banner */}
          {unconfiguredEmployees.length > 0 && (
            <div className="mb-6 bg-amber-50 border border-amber-300 rounded-2xl px-4 py-3 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-enter">
              <div className="flex items-center gap-3 min-w-0">
                <span className="text-xl flex-shrink-0">⚠️</span>
                <div className="min-w-0 text-xs sm:text-sm">
                  <span className="font-bold text-amber-900">
                    Action Required: {unconfiguredEmployees.length} New Employee{unconfiguredEmployees.length > 1 ? "s" : ""} Missing Profile &amp; Salary Details
                  </span>
                  <span className="text-amber-700 hidden sm:inline"> — Detected from uploaded attendance sheets: </span>
                  <span className="font-semibold text-amber-950 block sm:inline truncate">
                    {unconfiguredEmployees.map((e) => `${e.name} (Code: ${e.employeeCode || "—"})`).join(", ")}
                  </span>
                </div>
              </div>
              <button
                onClick={() => {
                  setActiveTab("add-employee");
                  if (unconfiguredEmployees.length > 0) {
                    handleSelectPendingEmployee(unconfiguredEmployees[0]);
                  }
                }}
                className="px-3.5 py-1.5 bg-amber-600 hover:bg-amber-700 text-white font-semibold text-xs rounded-xl shadow-sm transition-all shrink-0 flex items-center justify-center gap-1.5"
              >
                <span>Set Up Details</span>
                <span>→</span>
              </button>
            </div>
          )}

          {/* ── Dashboard Overview Tab (Inspired by HRIS Mockups) ────────────── */}
          {activeTab === "dashboard" && (() => {
            const sortedDashboardMonths = [...monthlyAttendance].sort(
              (a, b) => new Date("01 " + a.monthLabel).getTime() - new Date("01 " + b.monthLabel).getTime()
            );
            const activeAttendanceMonths = sortedDashboardMonths.filter(
              (m) =>
                m.fileName !== "leave-generated" ||
                (m.records ?? []).some((r) => (Number(r.present) || 0) > 0)
            );
            const latestMonth =
              activeAttendanceMonths.length > 0
                ? activeAttendanceMonths[activeAttendanceMonths.length - 1]
                : sortedDashboardMonths.length > 0
                ? sortedDashboardMonths[sortedDashboardMonths.length - 1]
                : null;
            const latestRecords = latestMonth
              ? mergeAttendanceRecords(latestMonth.records ?? []).filter(
                  (r) => !exEmployeeNameSet.has(normalizeName(r.employeeName))
                )
              : [];
            const totalPresentSum = Math.round(latestRecords.reduce((s, r) => s + (Number(r.present) || 0), 0) * 10) / 10;
            const totalLeavesSum = Math.round(latestRecords.reduce((s, r) => s + safeLeaves(r as AttRec, latestMonth?.monthLabel ?? ""), 0) * 10) / 10;
            const totalAbsentSum = Math.round(latestRecords.reduce((s, r) => s + (Number(r.absent) || 0), 0) * 10) / 10;
            const totalTrackedDays = totalPresentSum + totalLeavesSum + totalAbsentSum;
            const presentPct = totalTrackedDays > 0 ? Math.round((totalPresentSum / totalTrackedDays) * 100) : 0;
            const nonAdminCount = activeEmployees.filter((e) => e.role !== "admin").length;
            const annualLimitVal = typeof policies?.annualLeaves === "number" ? policies.annualLeaves : 22;

            const nonAdminActive = activeEmployees.filter((e) => e.role !== "admin");
            const filteredDashboardStaff = (
              globalSearch.trim()
                ? sortAndFilterBySearch(
                    nonAdminActive,
                    globalSearch,
                    (e) => e.name ?? "",
                    (e) => [e.email, (e as any).employeeCode ?? (e as any).empCode, e.designation]
                  )
                : nonAdminActive
            ).slice(0, 6);

            return (
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 animate-enter">
                {/* Left / Main 8 columns */}
                <div className="xl:col-span-8 space-y-6">
                  {/* Welcome Hero Banner */}
                  <div className="hris-banner rounded-3xl p-6 sm:p-8 text-white relative overflow-hidden shadow-xl shadow-black/20 animate-enter">
                    <TriangularAmbientBg variant="orange" />
                    <div className="relative z-10 flex flex-col sm:flex-row sm:items-center justify-between gap-6">
                      <div className="max-w-lg">
                        <span className="inline-block px-3 py-1 rounded-full bg-[#FF5800]/25 border border-[#FFAC80]/30 text-[#FFAC80] text-[11px] font-semibold tracking-wide uppercase mb-3">
                          {latestMonth ? `Active Cycle: ${latestMonth.monthLabel}` : "Droxcare HR Management"}
                        </span>
                        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
                          {greetingText}, {currentUser.name}!
                        </h1>
                        <p className="text-slate-200 text-sm mt-2 leading-relaxed">
                          {totalPendingRequests > 0
                            ? `You have ${pendingLeavesList.length} pending leave and ${pendingWfhList.length} WFH request(s) to review today.`
                            : "All employee leave and WFH requests are up to date. Ready to review attendance and payslips."}
                        </p>
                        <div className="mt-5 flex flex-wrap gap-3">
                          <button
                            onClick={() => setActiveTab(totalPendingRequests > 0 ? "leaves" : "payslip")}
                            className="px-5 py-2.5 rounded-xl bg-[#FF5800] hover:bg-[#E04D00] text-white font-bold text-xs sm:text-sm shadow-lg shadow-orange-950/35 transition-all active:scale-95"
                          >
                            {totalPendingRequests > 0 ? "Review Requests" : "Open Payslips"}
                          </button>
                          <button
                            onClick={() => setActiveTab("attendance")}
                            className="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-[#FFAC80] font-semibold text-xs sm:text-sm transition-all"
                          >
                            Upload Attendance
                          </button>
                        </div>
                      </div>

                      {/* Floating animated illustration card */}
                      <div className="hidden sm:flex items-center justify-center shrink-0 animate-float">
                        <div className="w-36 h-36 rounded-3xl bg-[#121214]/75 backdrop-blur-md border border-[#FFAC80]/35 p-4 flex flex-col justify-between shadow-inner">
                          <div className="flex items-center justify-between">
                            <span className="w-8 h-8 rounded-xl bg-[#FF5800] text-white flex items-center justify-center text-sm font-bold">✓</span>
                            <span className="text-[11px] font-semibold text-[#FFAC80]">Attendance</span>
                          </div>
                          <div>
                            <div className="text-2xl font-black text-white">{presentPct}%</div>
                            <div className="text-[11px] text-slate-300">Monthly Presence</div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* 4 KPI Cards */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                    <div
                      onClick={() => setActiveTab("employees")}
                      className="hris-card hris-card-interactive p-4 sm:p-5 cursor-pointer animate-enter stagger-1"
                    >
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="text-xs font-medium text-slate-400">Total Staff</p>
                          <p className="text-2xl font-extrabold text-slate-800 mt-1">{nonAdminCount}</p>
                        </div>
                        <div className="w-10 h-10 rounded-full bg-sky-50 text-sky-600 flex items-center justify-center">
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />
                          </svg>
                        </div>
                      </div>
                    </div>

                    <div
                      onClick={() => setActiveTab("attendance")}
                      className="hris-card hris-card-interactive p-4 sm:p-5 cursor-pointer animate-enter stagger-2"
                    >
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="text-xs font-medium text-slate-400">
                            Present Days {latestMonth ? `(${latestMonth.monthLabel})` : ""}
                          </p>
                          <p className="text-2xl font-extrabold text-slate-800 mt-1">{totalPresentSum}</p>
                        </div>
                        <div className="w-10 h-10 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center">
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                          </svg>
                        </div>
                      </div>
                    </div>

                    <div
                      onClick={() => setActiveTab("leaves")}
                      className="hris-card hris-card-interactive p-4 sm:p-5 cursor-pointer animate-enter stagger-3"
                    >
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="text-xs font-medium text-slate-400">Pending Req.</p>
                          <p className="text-2xl font-extrabold text-slate-800 mt-1">{totalPendingRequests}</p>
                        </div>
                        <div className="w-10 h-10 rounded-full bg-amber-50 text-amber-600 flex items-center justify-center">
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                          </svg>
                        </div>
                      </div>
                    </div>

                    <div
                      onClick={() => setActiveTab("policies")}
                      className="hris-card hris-card-interactive p-4 sm:p-5 cursor-pointer animate-enter stagger-4"
                    >
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="text-xs font-medium text-slate-400">Annual Leave</p>
                          <p className="text-2xl font-extrabold text-slate-800 mt-1">{annualLimitVal}</p>
                        </div>
                        <div className="w-10 h-10 rounded-full bg-purple-50 text-purple-600 flex items-center justify-center">
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                          </svg>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Donut Chart + Pending Requests Queue */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    <AttendanceDonutChart
                      title={latestMonth ? `Attendance (${latestMonth.monthLabel})` : "Attendance Overview"}
                      centerValue={`${presentPct}%`}
                      centerLabel="Present"
                      segments={[
                        { label: "Present", value: Math.round(totalPresentSum * 10) / 10, color: "#FF5800", bgDot: "bg-[#FF5800]" },
                        { label: "Leaves", value: Math.round(totalLeavesSum * 10) / 10, color: "#84cc16", bgDot: "bg-lime-500" },
                        { label: "Absent", value: Math.round(totalAbsentSum * 10) / 10, color: "#f43f5e", bgDot: "bg-rose-500" },
                      ]}
                    />

                    <div className="hris-card p-5 sm:p-6 animate-enter stagger-3 flex flex-col">
                      <div className="flex items-center justify-between mb-4">
                        <h3 className="text-base sm:text-lg font-bold text-slate-800">Pending Approvals</h3>
                        <button
                          onClick={() => setActiveTab("leaves")}
                          className="text-xs font-semibold text-[#FF5800] hover:text-[#B83D00]"
                        >
                          View All →
                        </button>
                      </div>
                      {totalPendingRequests === 0 ? (
                        <div className="flex-1 flex flex-col items-center justify-center py-6 text-center text-slate-400 text-xs">
                          <div className="w-10 h-10 rounded-full bg-emerald-50 text-emerald-500 flex items-center justify-center mb-2 font-bold">✓</div>
                          No pending Leave, WFH, or Resignation requests.
                        </div>
                      ) : (
                        <div className="space-y-2.5 flex-1">
                          {[
                            ...openResignationsList.slice(0, 2).map((r) => ({ kind: "Resignation" as const, id: r.id!, userId: r.userId, fromDate: r.submittedOn, toDate: r.status === "discussion" ? "Discussion" : "Pending", reason: r.reason })),
                            ...pendingLeavesList.slice(0, 3).map((l) => ({ kind: "Leave" as const, id: l.id!, userId: l.userId, fromDate: l.fromDate, toDate: l.toDate, reason: l.reason })),
                            ...pendingWfhList.slice(0, 2).map((w) => ({ kind: "WFH" as const, id: w.id!, userId: w.userId, fromDate: w.fromDate, toDate: w.toDate, reason: w.reason })),
                          ].slice(0, 4).map((item) => {
                            const emp = employees.find((u) => u.id === item.userId);
                            return (
                              <div key={item.id} className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-50/90 hover:bg-[#FFF4EE] transition-colors">
                                <div className="flex items-center gap-3 min-w-0">
                                  <div className="w-9 h-9 rounded-full bg-[#FFE5D6] text-[#B83D00] font-bold text-xs flex items-center justify-center shrink-0">
                                    {emp?.name?.[0]?.toUpperCase() || "E"}
                                  </div>
                                  <div className="min-w-0">
                                    <div className="text-xs font-bold text-slate-800 truncate">{emp?.name || "Employee"}</div>
                                    <div className="text-[11px] text-slate-500 truncate">
                                      <span className="font-semibold text-[#FF5800]">{item.kind}</span> • {item.fromDate} → {item.toDate}
                                    </div>
                                  </div>
                                </div>
                                <button
                                  onClick={() =>
                                    setActiveTab(
                                      item.kind === "Leave"
                                        ? "leaves"
                                        : item.kind === "WFH"
                                        ? "wfh"
                                        : "resignations"
                                    )
                                  }
                                  className="px-2.5 py-1 rounded-lg bg-white border border-[#FFAC80]/60 text-[#FF5800] text-[11px] font-semibold hover:bg-[#FF5800] hover:text-white transition-colors shrink-0"
                                >
                                  Review
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Team Roster Quick View */}
                  <div className="hris-card p-5 sm:p-6 animate-enter stagger-4">
                    <div className="flex items-center justify-between mb-4">
                      <div>
                        <h3 className="text-base sm:text-lg font-bold text-slate-800">Team Directory</h3>
                        <p className="text-xs text-slate-400">Click Calendar to view an employee&apos;s personalized monthly attendance</p>
                      </div>
                      <button
                        onClick={() => setActiveTab("employees")}
                        className="px-3 py-1.5 rounded-xl bg-[#FFF4EE] text-[#FF5800] hover:bg-[#FFE5D6] text-xs font-semibold transition-colors"
                      >
                        View All ({nonAdminCount})
                      </button>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs sm:text-sm">
                        <thead>
                          <tr className="text-left text-slate-400 text-[11px] uppercase tracking-wider border-b border-slate-100">
                            <th className="pb-3 font-semibold">Employee</th>
                            <th className="pb-3 font-semibold">Designation</th>
                            <th className="pb-3 font-semibold">In-Hand Salary</th>
                            <th className="pb-3 font-semibold text-right">Calendar</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {filteredDashboardStaff.map((emp) => {
                            const inHandSal = resolveEmployeeInHandSalary({
                              user: emp,
                              empName: emp.name,
                              empCode: (emp as any).employeeCode || (emp as any).empCode,
                              payslipGroups,
                            });
                            return (
                              <tr key={emp.id} className="hover:bg-[#FFF4EE]/70 transition-colors group">
                                <td className="py-3 pr-3">
                                  <div className="flex items-center gap-3">
                                    <div className="w-8 h-8 rounded-full bg-[#FFE5D6] text-[#B83D00] font-bold text-xs flex items-center justify-center shrink-0">
                                      {emp.name?.[0]?.toUpperCase()}
                                    </div>
                                    <div>
                                      <div className="font-semibold text-slate-800">{emp.name}</div>
                                      <div className="text-[11px] text-slate-400">{emp.email}</div>
                                    </div>
                                  </div>
                                </td>
                                <td className="py-3 pr-3 text-slate-600">{emp.designation || "Employee"}</td>
                                <td className="py-3 pr-3">
                                  <div className="font-semibold text-slate-800">₹{inHandSal.netPayable.toLocaleString("en-IN")}</div>
                                  <div className="text-[10px] text-emerald-700">Net Payable (Subject to TDS)</div>
                                </td>
                                <td className="py-3 text-right">
                                  <button
                                    onClick={() =>
                                      setCalendarModalEmp({
                                        name: emp.name,
                                        code: emp.employeeCode || emp.empCode || "—",
                                        userId: emp.id,
                                      })
                                    }
                                    className="px-2.5 py-1 rounded-lg bg-[#FFF4EE] text-[#FF5800] hover:bg-[#FF5800] hover:text-white text-xs font-semibold transition-colors"
                                  >
                                    Calendar
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                          {filteredDashboardStaff.length === 0 && (
                            <tr>
                              <td colSpan={4} className="py-6 text-center text-slate-400 text-xs">
                                No matching employees found.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>

                {/* Right 4 columns */}
                <div className="xl:col-span-4 space-y-6">
                  <MiniScheduleCalendar
                    bankHolidays={policies?.bankHolidays || []}
                    companyHolidays={policies?.companyHolidays || []}
                    onOpenFullCalendar={() => setActiveTab("policies")}
                  />

                  <div className="hris-card p-5 animate-enter stagger-4 space-y-3">
                    <h3 className="text-sm font-bold text-slate-800">Quick Actions</h3>
                    <div className="grid grid-cols-2 gap-2.5">
                      <button
                        onClick={() => setActiveTab("add-employee")}
                        className="p-3 rounded-xl bg-[#FFF4EE] hover:bg-[#FF5800] text-[#B83D00] hover:text-white text-xs font-semibold transition-all text-left"
                      >
                        + Add Employee
                      </button>
                      <button
                        onClick={() => setActiveTab("attendance")}
                        className="p-3 rounded-xl bg-sky-50 hover:bg-sky-600 text-sky-700 hover:text-white text-xs font-semibold transition-all text-left"
                      >
                        Upload Excel
                      </button>
                      <button
                        onClick={() => setActiveTab("payslip")}
                        className="p-3 rounded-xl bg-emerald-50 hover:bg-emerald-600 text-emerald-700 hover:text-white text-xs font-semibold transition-all text-left"
                      >
                        Manage Payslips
                      </button>
                      <button
                        onClick={() => setActiveTab("logs")}
                        className="p-3 rounded-xl bg-purple-50 hover:bg-purple-600 text-purple-700 hover:text-white text-xs font-semibold transition-all text-left"
                      >
                        Audit Logs
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}

        {/* ── Employees Tab ─────────────────────────────────────────────────── */}
        {activeTab === "employees" && (() => {
          // Leaves allowed from policies
          const leavesAllowed: number | null =
            typeof policies?.annualLeaves === "number" ? policies.annualLeaves : null;

          // Build merged row list
          type EmpRow = {
            empCode: string;
            empName: string;
            registered: boolean;
            user: Omit<User, "password"> | null;
            present: number | null;
            taken: number;
            absent: number;
          };

          const allMonths = generateAllMonths(monthlyAttendance);

          let rows: EmpRow[];

          if (empMonthFilter) {
            // Specific month — use effective records resolved against active employees (Code OR Name), excluding ex-employees
            const effectiveRecs = resolveAttendanceRecordsWithUsers(
              getEffectiveRecords(empMonthFilter, monthlyAttendance),
              employees,
              empMonthFilter
            ).filter((rec) => !exEmployeeNameSet.has(normalizeName(rec.employeeName)));
            rows = effectiveRecs.map((rec) => {
              const matchedUser =
                matchAttendanceRecordToUser(
                  { employeeCode: rec.employeeCode, employeeName: rec.employeeName },
                  activeEmployees
                ) ?? null;
              const displayCode =
                (matchedUser && ((matchedUser as any).employeeCode || (matchedUser as any).empCode)) ||
                rec.employeeCode;
              return {
                empCode: displayCode,
                empName: matchedUser?.name || rec.employeeName,
                registered: !!matchedUser,
                user: matchedUser,
                present: rec.present,
                taken: safeLeaves(rec, empMonthFilter),
                absent: rec.absent,
              };
            });
            // Append registered active users not matched in effective records (by user ID or Name)
            const matchedUserIds = new Set(rows.map((r) => r.user?.id).filter(Boolean));
            const inExcel = new Set(rows.map((r) => normalizeName(r.empName)));
            for (const emp of activeEmployees) {
              if (!matchedUserIds.has(emp.id) && !inExcel.has(normalizeName(emp.name ?? ""))) {
                rows.push({ empCode: (emp as any).employeeCode || (emp as any).empCode || resolveFallbackEmployeeCode(emp.name) || "—", empName: emp.name, registered: true, user: emp, present: 0, taken: 0, absent: 0 });
              }
            }
            rows.sort((a, b) => compareEmployeeCodes(a.empCode, b.empCode));
          } else if (monthlyAttendance.length > 0) {
            // "All" filter — aggregate totals across every uploaded month (matching Code OR Name, active employees only)
            const aggMap = new Map<string, { empCode: string; empName: string; user: Omit<User, "password"> | null; present: number; taken: number; absent: number }>();
            for (const month of monthlyAttendance) {
              for (const rec of resolveAttendanceRecordsWithUsers(month.records, employees, month.monthLabel)) {
                const matchedUser =
                  matchAttendanceRecordToUser(
                    { employeeCode: rec.employeeCode, employeeName: rec.employeeName },
                    employees
                  ) ?? null;
                if (matchedUser?.isExEmployee || exEmployeeNameSet.has(normalizeName(rec.employeeName))) continue;
                const displayName = matchedUser?.name || rec.employeeName;
                const displayCode =
                  (matchedUser && ((matchedUser as any).employeeCode || (matchedUser as any).empCode)) ||
                  rec.employeeCode;
                const key = matchedUser?.id ? `uid:${matchedUser.id}` : normalizeName(displayName);
                const safeLv = safeLeaves(rec, month.monthLabel);
                const ex = aggMap.get(key);
                if (ex) {
                  ex.present += rec.present;
                  ex.taken   += safeLv;
                  ex.absent  += rec.absent;
                  if ((!ex.empCode || ex.empCode === "—") && displayCode && displayCode !== "—") {
                    ex.empCode = displayCode;
                  }
                } else {
                  aggMap.set(key, {
                    empCode: displayCode,
                    empName: displayName,
                    user: matchedUser && !matchedUser.isExEmployee ? matchedUser : null,
                    present: rec.present,
                    taken:   safeLv,
                    absent:  rec.absent,
                  });
                }
              }
            }
            rows = Array.from(aggMap.values())
              .sort((a, b) => compareEmployeeCodes(a.empCode, b.empCode))
              .map((agg) => {
                const matchedUser =
                  agg.user ??
                  matchAttendanceRecordToUser(
                    { employeeCode: agg.empCode, employeeName: agg.empName },
                    activeEmployees
                  ) ??
                  null;
                const resolvedCode =
                  (matchedUser && ((matchedUser as any).employeeCode || (matchedUser as any).empCode)) ||
                  (agg.empCode && agg.empCode !== "—" ? agg.empCode : "") ||
                  resolveFallbackEmployeeCode(matchedUser?.name || agg.empName) ||
                  "—";
                return {
                  empCode: resolvedCode,
                  empName: matchedUser?.name || agg.empName,
                  registered: !!matchedUser,
                  user: matchedUser,
                  present: agg.present,
                  taken: agg.taken,
                  absent: agg.absent,
                };
              });
            // Append registered active users not matched in any uploaded Excel (by user ID or Name)
            const matchedUserIds = new Set(rows.map((r) => r.user?.id).filter(Boolean));
            const inExcel = new Set(rows.map((r) => normalizeName(r.empName)));
            for (const emp of activeEmployees) {
              if (!matchedUserIds.has(emp.id) && !inExcel.has(normalizeName(emp.name ?? ""))) {
                rows.push({ empCode: (emp as any).employeeCode || (emp as any).empCode || resolveFallbackEmployeeCode(emp.name) || "—", empName: emp.name, registered: true, user: emp, present: 0, taken: 0, absent: 0 });
              }
            }
            rows.sort((a, b) => compareEmployeeCodes(a.empCode, b.empCode));
          } else {
            // No attendance data yet — show active registered users only
            rows = activeEmployees
              .map((emp) => ({
                empCode: (emp as any).employeeCode || (emp as any).empCode || resolveFallbackEmployeeCode(emp.name) || "—",
                empName: emp.name,
                registered: true,
                user: emp,
                present: 0,
                taken: 0,
                absent: 0,
              }))
              .sort((a, b) => compareEmployeeCodes(a.empCode, b.empCode));
          }

          const empSearchNorm = normalizeName(globalSearch);
          if (empSearchNorm) {
            rows = sortAndFilterBySearch(
              rows,
              globalSearch,
              (r) => r.empName ?? "",
              (r) => [r.empCode, r.user?.email]
            );
          }

          const exEmpFallbackMatches =
            empSearchNorm && rows.length === 0
              ? sortAndFilterBySearch(
                  exEmployeesList,
                  globalSearch,
                  (e) => e.name ?? "",
                  (e) => [e.email, (e as any).employeeCode ?? (e as any).empCode]
                )
              : [];

          return (
            <div>
              {/* Employee delete confirmation banner */}
              {deletingEmp && (
                <div className="mb-6 bg-red-50 border border-red-300 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <p className="text-sm text-red-700 font-medium">
                    Delete <strong>{deletingEmp.empName}</strong> permanently? This removes them from all attendance records{deletingEmp.userId ? " and their user account" : ""}.
                  </p>
                  <div className="flex gap-2 shrink-0">
                    <button
                      onClick={() => setDeletingEmp(null)}
                      disabled={deletingEmpInProgress}
                      className="text-xs px-3 py-1.5 rounded-lg bg-white border border-gray-300 text-gray-600 hover:bg-gray-50 transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={handleDeleteEmployee}
                      disabled={deletingEmpInProgress}
                      className="text-xs px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white font-semibold transition-colors"
                    >
                      {deletingEmpInProgress ? "Deleting…" : "Yes, Delete"}
                    </button>
                  </div>
                </div>

              )}


              {/* Header + month filter */}
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 mb-6 sm:mb-8">
                <div className="flex items-center gap-3 flex-wrap">
                  <h2 className="text-2xl sm:text-3xl lg:text-4xl font-bold text-gray-800">All Employees</h2>
                  {exEmployeesList.length > 0 && (
                    <button
                      onClick={() => setActiveTab("ex-employees")}
                      className="px-3 py-1 rounded-full bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 text-xs font-semibold transition-colors"
                    >
                      Ex-Employees ({exEmployeesList.length}) →
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-3 flex-wrap">
                  <label className="text-sm font-medium text-gray-600 whitespace-nowrap">Month:</label>
                  <input
                    type="month"
                    value={
                      empMonthFilter
                        ? (() => {
                            const d = new Date("01 " + empMonthFilter);
                            return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
                          })()
                        : ""
                    }
                    onChange={(e) => {
                      if (!e.target.value) { setEmpMonthFilter(null); return; }
                      const d = new Date(e.target.value + "-01");
                      setEmpMonthFilter(d.toLocaleString("en-US", { month: "short" }) + " " + d.getFullYear());
                    }}
                    className="px-3 py-1.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                  />
                  {empMonthFilter && (
                    <button
                      onClick={() => setEmpMonthFilter(null)}
                      className="text-xs text-[#FF5800] hover:text-[#B83D00] underline"
                    >
                      All time
                    </button>
                  )}
                </div>
              </div>

              {/* Leaves allowed banner */}
              {leavesAllowed !== null && (
                <div className="mb-5 inline-flex items-center gap-2 bg-[#FFF4EE] border border-[#FFAC80]/60 rounded-lg px-4 py-2 text-sm">
                  <span className="text-[#B83D00] font-medium">Annual leave limit:</span>
                  <span className="text-[#FF5800] font-bold text-base">{leavesAllowed}</span>
                  <span className="text-[#FF7A33] text-xs">(configured in Policies)</span>
                </div>
              )}

              {loadingEmployees ? (
                <p className="text-gray-400 text-sm">Loading employees...</p>
              ) : (
                <div className="overflow-x-auto rounded-xl sm:rounded-2xl border border-gray-200 bg-white shadow-sm">
                  <table className="w-full text-xs sm:text-sm">
                    <thead>
                      <tr className="bg-gray-50 text-left text-gray-500 uppercase text-xs tracking-wider border-b border-gray-200">
                        <th className="px-3 sm:px-5 py-3 sm:py-4 whitespace-nowrap">Code</th>
                        <th className="px-3 sm:px-5 py-3 sm:py-4">Name</th>
                        <th className="px-3 sm:px-5 py-3 sm:py-4">Email</th>
                        <th className="hidden sm:table-cell px-3 sm:px-5 py-3 sm:py-4">Role</th>
                        <th className="px-3 sm:px-5 py-3 sm:py-4 whitespace-nowrap">In-Hand Salary</th>
                        <th className="px-3 sm:px-5 py-3 sm:py-4 whitespace-nowrap" title="Remaining leaves (Total Limit - Taken)">Remaining</th>
                        <th className="px-3 sm:px-5 py-3 sm:py-4 whitespace-nowrap">Present</th>
                        <th className="px-3 sm:px-5 py-3 sm:py-4">Taken</th>
                        <th className="px-3 sm:px-5 py-3 sm:py-4">Absent</th>
                        <th className="px-3 sm:px-5 py-3 sm:py-4">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {rows.length === 0 && (
                        <>
                          <tr>
                            <td colSpan={10} className="px-4 py-8 text-center text-gray-400 text-sm">
                              {empSearchNorm
                                ? `No active employees match "${globalSearch}".`
                                : empMonthFilter
                                ? `No attendance records found for ${empMonthFilter}.`
                                : "No employees found. Upload an attendance file to see all employees."}
                            </td>
                          </tr>
                          {exEmpFallbackMatches.map((ex) => {
                            const exCode = (ex as any).employeeCode || (ex as any).empCode || "—";
                            return (
                              <tr
                                key={`ex-fallback-${ex.id}`}
                                onClick={() =>
                                  setSelectedEmpDetail({
                                    empCode: exCode,
                                    empName: ex.name,
                                    userId: ex.id,
                                  })
                                }
                                className="cursor-pointer bg-slate-50/70 hover:bg-slate-100/80 text-slate-400 transition-colors"
                              >
                                <td className="px-3 sm:px-5 py-3 font-mono text-xs text-slate-400">{exCode}</td>
                                <td className="px-3 sm:px-5 py-3 font-semibold text-slate-500">
                                  {ex.name}{" "}
                                  <span className="ml-1.5 px-2 py-0.5 rounded-full bg-slate-200/70 text-slate-500 text-[10px] font-bold">
                                    Ex-Employee
                                  </span>
                                </td>
                                <td className="px-3 sm:px-5 py-3 text-xs text-slate-400">{ex.email}</td>
                                <td colSpan={7} className="px-3 sm:px-5 py-3 text-xs text-slate-400">
                                  Left {ex.exEmployeeAt || "—"} • Click to view Ex-Employee dossier &amp; report
                                </td>
                              </tr>
                            );
                          })}
                        </>
                      )}
                      {rows.map((row, idx) => {
                        const emp = row.user;
                        const empSal = getEmployeeSalarySummary(
                          emp ?? { id: row.empCode, name: row.empName, employeeCode: row.empCode }
                        );
                        const inHandSal = resolveEmployeeInHandSalary({
                          user: emp,
                          empName: row.empName,
                          empCode: row.empCode,
                          payslipGroups,
                          monthFilter: empMonthFilter,
                        });
                        return (
                          <tr
                            key={idx}
                            onClick={() =>
                              setSelectedEmpDetail({
                                empCode: row.empCode,
                                empName: row.empName,
                                userId: emp?.id,
                              })
                            }
                            className={`cursor-pointer hover:bg-[#FFF4EE]/55 transition-colors group ${
                              !row.registered ? "opacity-80" : ""
                            }`}
                          >
                            {/* Code */}
                            <td className="px-3 sm:px-5 py-3 sm:py-4 font-mono text-gray-400 text-xs">{row.empCode}</td>
                            {/* Name */}
                            <td 
                              className="px-3 sm:px-5 py-3 sm:py-4 font-semibold text-gray-900 whitespace-nowrap"
                              onContextMenu={(e) => {
                                if (emp) {
                                  handleContextMenu(e, emp as Omit<User, "password">);
                                }
                              }}
                            >
                              <div className="group-hover:text-[#FF5800] transition-colors">{row.empName}</div>
                              <div className="text-[10px] font-medium text-[#FF5800] opacity-80 group-hover:opacity-100">
                                Click for details &amp; PDF →
                              </div>
                            </td>
                            {/* Email */}
                            <td className="px-3 sm:px-5 py-3 sm:py-4 text-xs">
                              {(() => {
                                const resolvedEmail = emp?.email || resolveConfiguredEmployeeEmail(row.empName);
                                return resolvedEmail
                                  ? <span className="text-gray-600">{resolvedEmail}</span>
                                  : <span className="italic text-gray-400">Not registered yet</span>;
                              })()}
                            </td>
                            {/* Role */}
                            <td className="hidden sm:table-cell px-3 sm:px-5 py-3 sm:py-4">
                              {row.registered && emp ? (
                                <span className={`inline-block px-2.5 py-1 rounded-full text-xs font-medium ${
                                  emp.role === "admin"
                                    ? "bg-purple-100 text-purple-700"
                                    : emp.employmentType === "intern"
                                      ? "bg-teal-100 text-teal-800"
                                      : "bg-blue-100 text-blue-700"
                                }`}>
                                  {emp.role === "admin" ? "admin" : emp.employmentType === "intern" ? "intern" : "employee"}
                                </span>
                              ) : <span className="text-gray-300 text-xs">—</span>}
                            </td>
                            {/* Salary */}
                            <td className="px-3 sm:px-5 py-3 sm:py-4 min-w-[205px]">
                              {emp?.role === "admin" ? (
                                <span className="text-xs text-gray-400">—</span>
                              ) : inHandSal.grossAmount > 0 || inHandSal.netPayable > 0 ? (
                                <div>
                                  <div className="flex items-center gap-1.5 whitespace-nowrap">
                                    <span className="font-bold text-slate-900">
                                      ₹{inHandSal.netPayable.toLocaleString("en-IN")}
                                    </span>
                                    {inHandSal.sourceMonth && (
                                      <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold">
                                        {inHandSal.sourceMonth}
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-[11px] font-medium text-emerald-700 leading-tight mt-0.5">
                                    {emp?.employmentType === "intern" ? "Net Stipend Payable" : "Net amount Payable for the month"}
                                  </div>
                                  <div className="text-[10px] text-slate-500 leading-tight">
                                    {emp?.employmentType === "intern" ? "(Intern · No PT Deduction)" : "(Subject to TDS, as applicable)"}
                                  </div>
                                  <div className="text-[10px] text-slate-400 mt-0.5 whitespace-nowrap">
                                    {emp?.employmentType === "intern"
                                      ? `Stipend ₹${inHandSal.grossAmount.toLocaleString("en-IN")}`
                                      : `Gross ₹${inHandSal.grossAmount.toLocaleString("en-IN")} · Basic ₹${empSal.basic.toLocaleString("en-IN")}`}
                                  </div>
                                </div>
                              ) : (
                                <span className="text-xs italic text-amber-600">Not set</span>
                              )}
                            </td>
                            {/* Remaining Leaves */}
                            <td className="px-3 sm:px-5 py-3 sm:py-4 text-center">
                              {(() => {
                                const limit = getLeaveLimit(emp, policies?.annualLeaves);
                                const remaining = limit - row.taken;
                                return (
                                  <span className={`inline-block px-2.5 py-1 rounded-full text-xs font-semibold ${remaining > 0 ? "bg-green-50 text-green-700" : "bg-red-50 text-red-700"}`}>
                                    {remaining}
                                  </span>
                                );
                              })()}
                            </td>
                            {/* Present */}
                            <td className="px-3 sm:px-5 py-3 sm:py-4 text-center">
                              {row.present !== null
                                ? <span className="inline-block px-2 py-0.5 rounded-full bg-green-100 text-green-700 font-semibold text-xs">{row.present}</span>
                                : <span className="text-gray-300 text-xs">—</span>}
                            </td>
                            {/* Taken */}
                            <td className="px-3 sm:px-5 py-3 sm:py-4 text-center text-gray-700 font-medium">{row.taken}</td>
                            {/* Absent */}
                            <td className="px-3 sm:px-5 py-3 sm:py-4 text-center">
                              <span className={`font-semibold ${
                                row.absent > 0 ? "text-red-600" : "text-gray-700"
                              }`}>{row.absent}</span>
                            </td>
                            {/* Actions */}
                            <td className="px-3 sm:px-5 py-3 sm:py-4" onClick={(e) => e.stopPropagation()}>
                              <div className="flex items-center gap-1.5">
                                <button
                                  onClick={() =>
                                    handleDownloadEmployeeReport(
                                      {
                                        empCode: row.empCode,
                                        empName: row.empName,
                                        user: emp,
                                      },
                                      "view"
                                    )
                                  }
                                  disabled={downloadingEmpReportKey === (emp?.id || row.empName)}
                                  title="View Employee Report PDF"
                                  className="p-1.5 rounded-lg text-indigo-600 hover:text-indigo-800 hover:bg-indigo-50 disabled:opacity-50 transition-colors"
                                >
                                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                                  </svg>
                                </button>
                                <button
                                  onClick={() =>
                                    handleDownloadEmployeeReport(
                                      {
                                        empCode: row.empCode,
                                        empName: row.empName,
                                        user: emp,
                                      },
                                      "download"
                                    )
                                  }
                                  disabled={downloadingEmpReportKey === (emp?.id || row.empName)}
                                  title="Download Employee Report PDF"
                                  className="p-1.5 rounded-lg text-emerald-600 hover:text-emerald-800 hover:bg-emerald-50 disabled:opacity-50 transition-colors"
                                >
                                  {downloadingEmpReportKey === (emp?.id || row.empName) ? (
                                    <span className="text-[10px] font-bold">…</span>
                                  ) : (
                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                    </svg>
                                  )}
                                </button>
                                <button
                                  onClick={() =>
                                    setCalendarModalEmp({
                                      name: row.empName,
                                      code: row.empCode,
                                      userId: emp?.id,
                                    })
                                  }
                                  title="View personalized attendance calendar"
                                  className="p-1.5 rounded-lg text-sky-500 hover:text-sky-700 hover:bg-sky-50 transition-colors"
                                >
                                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                                  </svg>
                                </button>
                                {row.registered && emp && (
                                  <button
                                    onClick={() => {
                                      const summary = getEmployeeSalarySummary(emp);
                                      setEditingUser({
                                        id: emp.id,
                                        name: emp.name,
                                        basicSalary: summary.basic,
                                        hra: summary.hra,
                                        otherAllowances: summary.otherAllowances,
                                        salary: summary.totalMonthlySalary,
                                        totalLeaves: emp.totalLeaves ?? (policies?.annualLeaves ?? 22),
                                      });
                                    }}
                                    title="Edit salary & leave quota"
                                    className="p-1.5 rounded-lg text-[#FF5800] hover:text-[#B83D00] hover:bg-[#FFF4EE] transition-colors"
                                  >
                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                                    </svg>
                                  </button>
                                )}
                                {/* Trash — delete employee from everywhere */}
                                <button
                                  onClick={() => setDeletingEmp({
                                    empCode: row.empCode,
                                    empName: row.empName,
                                    userId: emp?.id,
                                    email: emp?.email,
                                  })}
                                  title="Delete employee"
                                  className="p-1.5 rounded-lg text-red-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                                >
                                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                  </svg>
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })()}

        {/* ── Ex-Employees Segment ────────────────────────────────────────── */}
        {activeTab === "ex-employees" && (() => {
          const effectiveExQuery = exEmpSearch.trim() || globalSearch.trim();
          const filteredExEmps = sortAndFilterBySearch(
            exEmployeesList,
            effectiveExQuery,
            (emp) => emp.name ?? "",
            (emp) => [
              emp.email,
              (emp as any).employeeCode ?? (emp as any).empCode,
              emp.designation,
              emp.exEmployeeReason,
            ]
          );

          const filteredExLeaves = sortAndFilterBySearch(
            exEmployeeLeavesList,
            effectiveExQuery,
            (l) => employees.find((e) => e.id === l.userId)?.name ?? "",
            (l) => [l.reason, l.fromDate]
          );

          const filteredExWfh = sortAndFilterBySearch(
            exEmployeeWfhList,
            effectiveExQuery,
            (w) => employees.find((e) => e.id === w.userId)?.name ?? "",
            (w) => [w.reason, w.fromDate]
          );

          return (
            <div className="space-y-6 animate-enter">
              {/* Top Header & Policy Callout */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h2 className="text-2xl sm:text-3xl font-bold text-[#121214]">Ex-Employees</h2>
                  <p className="text-xs sm:text-sm text-slate-500 mt-1">
                    Former employees whose accounts have been deactivated. All their requests and records are isolated here from active working queues.
                  </p>
                </div>
                <input
                  type="text"
                  value={exEmpSearch}
                  onChange={(e) => setExEmpSearch(e.target.value)}
                  placeholder="Search ex-employee, reason, code..."
                  className="w-full sm:w-72 px-3.5 py-2 border border-gray-300 rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                />
              </div>

              <div className="rounded-2xl border border-amber-200 bg-amber-50/80 p-4 flex items-start gap-3">
                <span className="text-amber-600 text-lg leading-none mt-0.5">🔒</span>
                <div className="text-xs sm:text-sm text-amber-900">
                  <strong>Account Security &amp; Rejoin Policy:</strong> Ex-employee login credentials and password resets are disabled automatically.
                  If an ex-employee rejoins the company, click <strong>Rejoin (New ID &amp; Password)</strong> to create a fresh account with a new Login ID (email) and password.
                </div>
              </div>

              {/* KPI Strip */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="hris-card p-4">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Ex-Employees</div>
                  <div className="text-2xl font-extrabold text-[#121214] mt-1">{exEmployeesList.length}</div>
                  <div className="text-[11px] text-rose-600 font-semibold mt-0.5">Old logins disabled</div>
                </div>
                <div className="hris-card p-4">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Moved Leave Requests</div>
                  <div className="text-2xl font-extrabold text-[#121214] mt-1">{exEmployeeLeavesList.length}</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">Separated from working queue</div>
                </div>
                <div className="hris-card p-4">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Moved WFH Requests</div>
                  <div className="text-2xl font-extrabold text-[#121214] mt-1">{exEmployeeWfhList.length}</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">Separated from working queue</div>
                </div>
              </div>

              {/* Sub-navigation tabs */}
              <div className="flex flex-wrap gap-1.5 bg-gray-100 rounded-xl p-1 self-start w-fit">
                {([
                  { id: "directory", label: "Directory", count: filteredExEmps.length },
                  { id: "leaves", label: "Leave Requests", count: filteredExLeaves.length },
                  { id: "wfh", label: "WFH Requests", count: filteredExWfh.length },
                ] as const).map((st) => (
                  <button
                    key={st.id}
                    onClick={() => setExEmpSectionTab(st.id)}
                    className={`px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-colors flex items-center gap-1.5 ${
                      exEmpSectionTab === st.id
                        ? "bg-white shadow text-[#121214]"
                        : "text-gray-500 hover:text-gray-800"
                    }`}
                  >
                    <span>{st.label}</span>
                    <span className={`px-1.5 py-0.5 rounded-full text-[10px] ${
                      exEmpSectionTab === st.id
                        ? "bg-[#FFF4EE] text-[#FF5800]"
                        : "bg-gray-200/80 text-gray-600"
                    }`}>
                      {st.count}
                    </span>
                  </button>
                ))}
              </div>

              {/* Sub-tab 1: Ex-Employee Directory */}
              {exEmpSectionTab === "directory" && (
                <div className="overflow-x-auto rounded-2xl border border-gray-200 bg-white shadow-sm">
                  <table className="w-full text-xs sm:text-sm">
                    <thead>
                      <tr className="bg-gray-50 text-left text-gray-500 uppercase text-xs tracking-wider border-b border-gray-200">
                        <th className="px-4 py-3.5">Code</th>
                        <th className="px-4 py-3.5">Employee</th>
                        <th className="px-4 py-3.5">Deactivated Login ID</th>
                        <th className="px-4 py-3.5">Role / Dept</th>
                        <th className="px-4 py-3.5">Exit Date &amp; Reason</th>
                        <th className="px-4 py-3.5">Requests</th>
                        <th className="px-4 py-3.5">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {filteredExEmps.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="px-4 py-10 text-center text-gray-400 text-sm">
                            {exEmployeesList.length === 0
                              ? "No ex-employees yet. Mark an employee as Ex-Employee from the Employees tab when they leave."
                              : "No ex-employees match your search."}
                          </td>
                        </tr>
                      ) : (
                        filteredExEmps.map((emp) => {
                          const code = (emp as any).employeeCode || (emp as any).empCode || "—";
                          const reqCount =
                            exEmployeeLeavesList.filter((l) => l.userId === emp.id).length +
                            exEmployeeWfhList.filter((w) => w.userId === emp.id).length;
                          return (
                            <tr key={emp.id} className="hover:bg-gray-50 transition-colors">
                              <td className="px-4 py-3.5 font-mono text-xs text-gray-400">{code}</td>
                              <td className="px-4 py-3.5">
                                <div className="font-bold text-gray-900">{emp.name}</div>
                                <span className="inline-block mt-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-700">
                                  Login Disabled
                                </span>
                              </td>
                              <td className="px-4 py-3.5 text-xs text-gray-500 line-through">
                                {emp.email}
                              </td>
                              <td className="px-4 py-3.5 text-xs text-gray-600">
                                <div className="font-semibold text-gray-800">{emp.designation || "Employee"}</div>
                                <div className="text-[11px] text-gray-400">{emp.department || "—"}</div>
                              </td>
                              <td className="px-4 py-3.5 text-xs">
                                <div className="font-semibold text-gray-700">{emp.exEmployeeAt || "—"}</div>
                                {emp.exEmployeeReason && (
                                  <div className="text-[11px] text-gray-500 max-w-xs truncate">{emp.exEmployeeReason}</div>
                                )}
                              </td>
                              <td className="px-4 py-3.5 text-xs font-semibold text-slate-600">
                                {reqCount} archived
                              </td>
                              <td className="px-4 py-3.5">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <button
                                    onClick={() =>
                                      handleDownloadEmployeeReport(
                                        {
                                          empCode: code,
                                          empName: emp.name,
                                          user: emp,
                                        },
                                        "view"
                                      )
                                    }
                                    disabled={downloadingEmpReportKey === emp.id}
                                    title="View Employee Report PDF"
                                    className="px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700 hover:bg-indigo-100 disabled:opacity-50 text-xs font-semibold transition-colors"
                                  >
                                    View PDF
                                  </button>
                                  <button
                                    onClick={() =>
                                      handleDownloadEmployeeReport(
                                        {
                                          empCode: code,
                                          empName: emp.name,
                                          user: emp,
                                        },
                                        "download"
                                      )
                                    }
                                    disabled={downloadingEmpReportKey === emp.id}
                                    title="Download Employee Report PDF"
                                    className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 text-xs font-semibold transition-colors"
                                  >
                                    {downloadingEmpReportKey === emp.id ? "PDF…" : "Download PDF"}
                                  </button>
                                  <button
                                    onClick={() =>
                                      setCalendarModalEmp({
                                        name: emp.name,
                                        code,
                                        userId: emp.id,
                                      })
                                    }
                                    title="View past attendance calendar"
                                    className="px-2.5 py-1 rounded-lg bg-sky-50 text-sky-700 hover:bg-sky-100 text-xs font-semibold transition-colors"
                                  >
                                    Calendar
                                  </button>
                                  <button
                                    onClick={() => handleRejoinExEmployee(emp)}
                                    title="Create new account with new Login ID & password for rejoining employee"
                                    className="px-2.5 py-1 rounded-lg bg-[#FFF4EE] text-[#B83D00] hover:bg-[#FF5800] hover:text-white text-xs font-bold transition-colors whitespace-nowrap"
                                  >
                                    Rejoin (New ID &amp; Password)
                                  </button>
                                  <button
                                    onClick={() =>
                                      setDeletingEmp({
                                        empCode: code,
                                        empName: emp.name,
                                        userId: emp.id,
                                        email: emp.email,
                                      })
                                    }
                                    title="Permanently delete ex-employee"
                                    className="p-1.5 rounded-lg text-red-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                                  >
                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                    </svg>
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Sub-tab 2: Moved Leave Requests from Ex-Employees */}
              {exEmpSectionTab === "leaves" && (
                <div className="overflow-x-auto rounded-2xl border border-gray-200 bg-white shadow-sm">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="bg-gray-50 text-left text-gray-500 uppercase text-xs tracking-wider border-b border-gray-200">
                        <th className="px-4 py-3.5">Ex-Employee</th>
                        <th className="px-4 py-3.5">Applied</th>
                        <th className="px-4 py-3.5">Type</th>
                        <th className="px-4 py-3.5">Dates</th>
                        <th className="px-4 py-3.5">Reason</th>
                        <th className="px-4 py-3.5">Status</th>
                        <th className="px-4 py-3.5">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {filteredExLeaves.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="px-4 py-10 text-center text-gray-400 text-sm">
                            No leave requests under Ex-Employees.
                          </td>
                        </tr>
                      ) : (
                        filteredExLeaves.map((leave) => {
                          const emp = employees.find((e) => e.id === leave.userId);
                          return (
                            <tr
                              key={leave.id}
                              onClick={() => setSelectedLeaveDetail({ userId: leave.userId, leave })}
                              className="hover:bg-[#FFF4EE]/45 transition-colors cursor-pointer"
                            >
                              <td className="px-4 py-3.5">
                                <div className="font-semibold text-gray-900">{emp?.name ?? "Ex-Employee"}</div>
                                <div className="text-[11px] text-rose-600 font-semibold">
                                  Ex-Employee {emp?.exEmployeeAt ? `• Left ${emp.exEmployeeAt}` : ""}
                                </div>
                              </td>
                              <td className="px-4 py-3.5 text-xs text-gray-500">{leave.postedOn ?? "—"}</td>
                              <td className="px-4 py-3.5">
                                <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-slate-100 text-slate-700">
                                  {leave.leaveType === "UL" ? "Unpaid (UL)" : leave.leaveType || "Leave"}
                                </span>
                              </td>
                              <td className="px-4 py-3.5 text-xs font-semibold text-gray-700">
                                {leave.fromDate} → {leave.toDate}
                              </td>
                              <td className="px-4 py-3.5 text-xs text-gray-600 max-w-xs truncate">
                                {leave.reason}
                              </td>
                              <td className="px-4 py-3.5">
                                <span className={`inline-block px-2.5 py-0.5 rounded-full text-xs font-semibold capitalize ${
                                  leave.deletionRequested
                                    ? "bg-rose-100 text-rose-700"
                                    : leave.status === "approved"
                                    ? "bg-emerald-100 text-emerald-700"
                                    : leave.status === "rejected"
                                    ? "bg-rose-100 text-rose-600"
                                    : "bg-amber-100 text-amber-800"
                                }`}>
                                  {leave.deletionRequested ? `Deletion (${leave.deletionStatus || "pending"})` : leave.status}
                                </span>
                              </td>
                              <td className="px-4 py-3.5" onClick={(e) => e.stopPropagation()}>
                                {leave.status === "pending" && !leave.deletionRequested ? (
                                  <div className="flex gap-2">
                                    <button
                                      onClick={() => updateLeave(leave.id!, leave.userId, "approved")}
                                      disabled={updatingLeave === leave.id}
                                      className="text-xs bg-emerald-600 hover:bg-emerald-700 text-white px-2.5 py-1 rounded-lg font-semibold"
                                    >
                                      Approve
                                    </button>
                                    <button
                                      onClick={() => updateLeave(leave.id!, leave.userId, "rejected")}
                                      disabled={updatingLeave === leave.id}
                                      className="text-xs bg-rose-500 hover:bg-rose-600 text-white px-2.5 py-1 rounded-lg font-semibold"
                                    >
                                      Reject
                                    </button>
                                  </div>
                                ) : (
                                  <span className="text-xs text-gray-400">Archived</span>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Sub-tab 3: Moved WFH Requests from Ex-Employees */}
              {exEmpSectionTab === "wfh" && (
                <div className="overflow-x-auto rounded-2xl border border-gray-200 bg-white shadow-sm">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="bg-gray-50 text-left text-gray-500 uppercase text-xs tracking-wider border-b border-gray-200">
                        <th className="px-4 py-3.5">Ex-Employee</th>
                        <th className="px-4 py-3.5">Posted On</th>
                        <th className="px-4 py-3.5">Dates</th>
                        <th className="px-4 py-3.5">Reason</th>
                        <th className="px-4 py-3.5">Status</th>
                        <th className="px-4 py-3.5">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {filteredExWfh.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-4 py-10 text-center text-gray-400 text-sm">
                            No WFH requests under Ex-Employees.
                          </td>
                        </tr>
                      ) : (
                        filteredExWfh.map((req) => {
                          const emp = employees.find((e) => e.id === req.userId);
                          return (
                            <tr key={req.id} className="hover:bg-gray-50 transition-colors">
                              <td className="px-4 py-3.5">
                                <div className="font-semibold text-gray-900">{emp?.name ?? "Ex-Employee"}</div>
                                <div className="text-[11px] text-rose-600 font-semibold">
                                  Ex-Employee {emp?.exEmployeeAt ? `• Left ${emp.exEmployeeAt}` : ""}
                                </div>
                              </td>
                              <td className="px-4 py-3.5 text-xs text-gray-500">{req.postedOn ?? "—"}</td>
                              <td className="px-4 py-3.5 text-xs font-semibold text-gray-700">
                                {req.fromDate} → {req.toDate}
                              </td>
                              <td className="px-4 py-3.5 text-xs text-gray-600 max-w-xs truncate">
                                {req.reason}
                              </td>
                              <td className="px-4 py-3.5">
                                <span className={`inline-block px-2.5 py-0.5 rounded-full text-xs font-semibold capitalize ${
                                  req.status === "approved"
                                    ? "bg-emerald-100 text-emerald-700"
                                    : req.status === "rejected"
                                    ? "bg-rose-100 text-rose-600"
                                    : "bg-amber-100 text-amber-800"
                                }`}>
                                  {req.status}
                                </span>
                              </td>
                              <td className="px-4 py-3.5">
                                {req.status === "pending" && !req.deletionRequested ? (
                                  <div className="flex gap-2">
                                    <button
                                      onClick={() => updateWfh(req.id!, req.userId, "approved")}
                                      disabled={updatingWfh === req.id}
                                      className="text-xs bg-emerald-600 hover:bg-emerald-700 text-white px-2.5 py-1 rounded-lg font-semibold"
                                    >
                                      Approve
                                    </button>
                                    <button
                                      onClick={() => updateWfh(req.id!, req.userId, "rejected")}
                                      disabled={updatingWfh === req.id}
                                      className="text-xs bg-rose-500 hover:bg-rose-600 text-white px-2.5 py-1 rounded-lg font-semibold"
                                    >
                                      Reject
                                    </button>
                                  </div>
                                ) : (
                                  <span className="text-xs text-gray-400">Archived</span>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })()}

        {/* ── Payslip Tab ─────────────────────────────────────────────────── */}
        {activeTab === "payslip" && (() => {
          const activeGroup = payslipGroups.find((group) => group.monthLabel === payslipMonthLabel) ?? null;
          const effectivePayslipQuery = payslipSearch.trim() || globalSearch.trim();
          const payslipRecords = sortAndFilterBySearch(
            activeGroup?.records ?? [],
            effectivePayslipQuery,
            (r) => r.employeeName ?? "",
            (r) => [r.employeeCode, r.employeeId, r.department, r.designation]
          );

          return (
            <div className="space-y-6">
              <div className="bg-white rounded-xl sm:rounded-2xl border border-gray-200 p-4 sm:p-5 shadow-sm">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-lg sm:text-xl font-bold text-gray-800">Generated Months</h2>
                    <p className="text-xs sm:text-sm text-gray-500 mt-0.5">
                      Payslips are generated automatically from attendance uploads.
                    </p>
                  </div>
                  {payslipGroups.length === 0 ? (
                    <span className="text-sm text-gray-400">No generated payslips yet.</span>
                  ) : (
                    <div className="flex flex-wrap items-center gap-3">
                      <select
                        value={activeGroup?.monthLabel ?? ""}
                        onChange={(e) => {
                          const selectedLabel = e.target.value;
                          if (!selectedLabel) return;
                          setPayslipMonthValue(monthLabelToInputValue(selectedLabel));
                          setPayslipEmailMsg(null);
                        }}
                        aria-label="Select generated payslip month"
                        className="px-3.5 py-2 border border-gray-300 rounded-xl text-sm font-medium text-gray-800 bg-white focus:outline-none focus:ring-2 focus:ring-[#FF5800] min-w-[230px]"
                      >
                        {!activeGroup && (
                          <option value="">Select generated month...</option>
                        )}
                        {payslipGroups.map((group) => (
                          <option key={group.id} value={group.monthLabel}>
                            {group.monthLabel} ({group.count} employees)
                          </option>
                        ))}
                      </select>
                      {activeGroup && (
                        <span className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 whitespace-nowrap">
                          Generated:{" "}
                          <strong className="text-slate-700">
                            {activeGroup.generatedAt
                              ? new Date(activeGroup.generatedAt).toLocaleString("en-IN")
                              : "—"}
                          </strong>
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div className="bg-white rounded-xl sm:rounded-2xl border border-gray-200 p-5 sm:p-6 lg:p-8 shadow-sm">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-5">
                  <div>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <h2 className="text-xl sm:text-2xl font-bold text-gray-800">Payslips</h2>
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                        Auto-email: 5th of every month at 5:00 PM IST ({getNextAutoPayslipScheduleLabel()})
                      </span>
                      {autoDispatchStatus && (
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold border ${
                            !autoDispatchStatus.smtpConfigured
                              ? "bg-rose-50 text-rose-700 border-rose-200"
                              : (autoDispatchStatus.lastRun?.sentCount ?? 0) > 0
                              ? "bg-blue-50 text-blue-700 border-blue-200"
                              : autoDispatchStatus.windowDue
                              ? "bg-amber-50 text-amber-800 border-amber-200"
                              : "bg-slate-50 text-slate-600 border-slate-200"
                          }`}
                        >
                          {!autoDispatchStatus.smtpConfigured
                            ? "SMTP env vars missing (emails disabled)"
                            : (autoDispatchStatus.lastRun?.sentCount ?? 0) > 0
                            ? `${autoDispatchStatus.targetMonthLabel}: ${autoDispatchStatus.lastRun?.sentCount} auto-sent`
                            : runningAutoCatchup
                            ? `Dispatching ${autoDispatchStatus.targetMonthLabel}...`
                            : autoDispatchStatus.windowDue
                            ? `${autoDispatchStatus.targetMonthLabel} 5 PM run pending`
                            : `Target: ${autoDispatchStatus.targetMonthLabel}`}
                        </span>
                      )}
                      {autoDispatchStatus?.windowDue &&
                        autoDispatchStatus.smtpConfigured &&
                        !(autoDispatchStatus.lastRun?.sentCount && autoDispatchStatus.lastRun.sentCount > 0) && (
                          <button
                            type="button"
                            disabled={runningAutoCatchup || sendingPayslipEmails}
                            onClick={async () => {
                              setRunningAutoCatchup(true);
                              setPayslipEmailMsg(null);
                              try {
                                const res = await fetch("/api/cron/payroll", {
                                  method: "POST",
                                  headers: { "Content-Type": "application/json" },
                                  body: JSON.stringify({}),
                                });
                                const data = await res.json();
                                await Promise.all([fetchAutoDispatchStatus(), fetchPayslipGroups()]);
                                setPayslipEmailMsg({
                                  type: res.ok && (data.sentCount ?? 0) > 0 ? "success" : "error",
                                  text: data.message || data.error || "Auto-dispatch finished.",
                                });
                              } catch {
                                setPayslipEmailMsg({ type: "error", text: "Failed to trigger 5 PM payslip auto-dispatch." });
                              } finally {
                                setRunningAutoCatchup(false);
                              }
                            }}
                            className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-[#FF5800] hover:bg-[#E04D00] text-white disabled:opacity-50 transition-colors"
                          >
                            {runningAutoCatchup ? "Sending..." : `Send ${autoDispatchStatus.targetMonthLabel} Now`}
                          </button>
                        )}
                    </div>
                    {autoDispatchStatus && !autoDispatchStatus.cronSecretConfigured && (
                      <p className="text-xs text-amber-700 mt-1">
                        Note: <code className="bg-amber-50 px-1 rounded">CRON_SECRET</code> is not set in environment variables — Vercel Cron calls to <code className="bg-amber-50 px-1 rounded">/api/cron/payroll</code> require <code className="bg-amber-50 px-1 rounded">CRON_SECRET</code> in Vercel Project Settings (or catch-up runs when Admin opens Payslips).
                      </p>
                    )}
                    <p className="text-sm text-gray-500 mt-1">
                      Select a month to view or download employee payslips. Previous month&apos;s payslip &amp; report emails dispatch automatically on the 5th at 5:00 PM.
                    </p>
                  </div>
                  <div className="flex items-center gap-3 flex-wrap">
                    <input
                      type="text"
                      value={payslipSearch}
                      onChange={(e) => setPayslipSearch(e.target.value)}
                      placeholder="Search payslip employee..."
                      className="px-3 py-1.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800] w-48"
                    />
                    <label className="text-sm font-medium text-gray-600 whitespace-nowrap">Month:</label>
                    <input
                      type="month"
                      value={payslipMonthValue}
                      onChange={(e) => {
                        setPayslipMonthValue(e.target.value);
                        setPayslipEmailMsg(null);
                      }}
                      className="px-3 py-1.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                    />
                    {isKrunalOfferAdmin(currentUser) && (
                      <button
                        type="button"
                        onClick={() => setActiveTab("salary-sheet")}
                        className="px-3.5 py-1.5 bg-[#002060] hover:bg-blue-950 text-white text-xs sm:text-sm font-semibold rounded-lg transition-colors"
                      >
                        Excel Salary Sheet Builder →
                      </button>
                    )}
                    {activeGroup && payslipRecords.length > 0 && (
                      <div className="flex items-center gap-2">
                        <button
                          disabled={sendingPayslipEmails}
                          onClick={async () => {
                            const parsed = new Date("01 " + payslipMonthLabel);
                            if (Number.isNaN(parsed.getTime())) return;
                            setSendingPayslipEmails(true);
                            setPayslipEmailMsg(null);
                            try {
                              const res = await fetch("/api/payslips/generate", {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                  year: parsed.getFullYear(),
                                  month: parsed.getMonth() + 1,
                                  sendEmail: false,
                                }),
                              });
                              const data = await res.json();
                              if (!res.ok) {
                                setPayslipEmailMsg({ type: "error", text: data.error || "Failed to recalculate payslips." });
                                return;
                              }
                              await fetchPayslipGroups();
                              setPayslipEmailMsg({
                                type: "success",
                                text: `Recalculated ${data.generatedCount ?? payslipRecords.length} payslip(s) for ${payslipMonthLabel}.`,
                              });
                            } catch {
                              setPayslipEmailMsg({ type: "error", text: "Error recalculating payslips." });
                            } finally {
                              setSendingPayslipEmails(false);
                            }
                          }}
                          className="px-3.5 py-1.5 bg-slate-100 hover:bg-slate-200 disabled:opacity-60 text-slate-700 text-xs sm:text-sm font-semibold rounded-lg transition-colors"
                        >
                          Recalculate Month
                        </button>
                        <button
                          disabled={sendingPayslipEmails}
                          onClick={async () => {
                            const parsed = new Date("01 " + payslipMonthLabel);
                            if (Number.isNaN(parsed.getTime())) return;
                            setSendingPayslipEmails(true);
                            setPayslipEmailMsg(null);
                            try {
                              const res = await fetch("/api/payslips/generate", {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                  year: parsed.getFullYear(),
                                  month: parsed.getMonth() + 1,
                                  sendEmail: true,
                                }),
                              });
                              const data = await res.json();
                              if (!res.ok) {
                                setPayslipEmailMsg({ type: "error", text: data.error || "Failed to send payslip emails." });
                                return;
                              }
                              const results = Array.isArray(data.emailResults) ? data.emailResults : [];
                              const sentCount = results.filter((r: any) => r.sent).length;
                              const failedCount = results.length - sentCount;
                              setPayslipEmailMsg({
                                type: sentCount > 0 ? "success" : "error",
                                text: `Payslip emails processed for ${payslipMonthLabel}: ${sentCount} sent${failedCount > 0 ? `, ${failedCount} failed` : ""}.`,
                              });
                            } catch {
                              setPayslipEmailMsg({ type: "error", text: "Error sending payslip emails." });
                            } finally {
                              setSendingPayslipEmails(false);
                            }
                          }}
                          className="px-3.5 py-1.5 bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-60 text-white text-xs sm:text-sm font-semibold rounded-lg transition-colors"
                        >
                          {sendingPayslipEmails ? "Sending Emails..." : "Email Payslips"}
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {payslipEmailMsg && (
                  <div className={`mb-4 rounded-lg px-4 py-2.5 text-sm ${
                    payslipEmailMsg.type === "success"
                      ? "bg-green-50 border border-green-200 text-green-700"
                      : "bg-red-50 border border-red-200 text-red-600"
                  }`}>
                    {payslipEmailMsg.text}
                  </div>
                )}

                <div className="overflow-x-auto">
                  {!activeGroup ? (
                    <p className="text-gray-400 text-sm">No payslips generated for {payslipMonthLabel}.</p>
                  ) : payslipRecords.length === 0 ? (
                    <p className="text-gray-400 text-sm">No payslip records found for {payslipMonthLabel}.</p>
                  ) : (
                    <table className="w-full text-xs sm:text-sm">
                      <thead>
                        <tr className="bg-gray-50 text-left text-gray-600">
                          <th className="px-3 sm:px-5 py-3 sm:py-4">Employee</th>
                          <th className="px-3 sm:px-5 py-3 sm:py-4">Emp Code</th>
                          <th className="px-3 sm:px-5 py-3 sm:py-4">Basic</th>
                          <th className="px-3 sm:px-5 py-3 sm:py-4">Earned Gross</th>
                          <th className="px-3 sm:px-5 py-3 sm:py-4">Net Salary (In-Hand)</th>
                          <th className="px-3 sm:px-5 py-3 sm:py-4">Status</th>
                          <th className="px-3 sm:px-5 py-3 sm:py-4">Payslip</th>
                        </tr>
                      </thead>
                      <tbody>
                        {payslipRecords.map((record) => (
                          <tr key={record.id} className="border-t border-gray-100">
                            <td className="px-3 sm:px-5 py-3 sm:py-4">
                              <button
                                onClick={() => setActionSelectionEmp(record)}
                                className="text-left group"
                              >
                                <div className="font-semibold text-gray-800 group-hover:text-[#FF5800] transition-colors">
                                  {record.employeeName ?? "-"}
                                </div>
                                <div className="text-xs text-gray-400">{record.department ?? "-"}</div>
                              </button>
                            </td>
                            <td className="px-3 sm:px-5 py-3 sm:py-4 text-gray-700">{record.employeeCode ?? record.employeeId ?? "-"}</td>
                            <td className="px-3 sm:px-5 py-3 sm:py-4 text-gray-700">₹{(record.basicSalary ?? 0).toLocaleString("en-IN")}</td>
                            <td className="px-3 sm:px-5 py-3 sm:py-4 text-gray-700">₹{(record.earnings?.grossSalary ?? 0).toLocaleString("en-IN")}</td>
                            <td className="px-3 sm:px-5 py-3 sm:py-4 font-semibold text-gray-900">₹{(record.netSalary ?? 0).toLocaleString("en-IN")}</td>
                            <td className="px-3 sm:px-5 py-3 sm:py-4">
                              <span className={`inline-block px-2 py-1 rounded-full text-xs font-semibold ${
                                record.status === "generated"
                                  ? "bg-green-100 text-green-700"
                                  : "bg-amber-100 text-amber-700"
                              }`}>
                                {record.status}
                              </span>
                              {record.warnings.length > 0 && (
                                <div className="text-[11px] text-amber-600 mt-1">{record.warnings.join(" ")}</div>
                              )}
                            </td>
                            <td className="px-3 sm:px-5 py-3 sm:py-4">
                              <div className="flex flex-wrap items-center gap-3">
                                <button
                                  onClick={() => viewPayslip(record)}
                                  className="inline-flex items-center gap-2 text-gray-600 hover:text-gray-800 text-xs sm:text-sm font-medium"
                                >
                                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M2.46 12S5.27 6.5 12 6.5 21.54 12 21.54 12 18.73 17.5 12 17.5 2.46 12 2.46 12z" />
                                    <circle cx="12" cy="12" r="3" strokeWidth={1.8} />
                                  </svg>
                                  View
                                </button>
                                <button
                                  onClick={() => downloadPayslip(record)}
                                  className="inline-flex items-center gap-2 text-[#FF5800] hover:text-[#B83D00] text-xs sm:text-sm font-medium"
                                >
                                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M12 3v12m0 0l4-4m-4 4l-4-4M5 20h14" />
                                  </svg>
                                  Download
                                </button>
                                <button
                                  onClick={() => {
                                    setEditingPayslip(record);
                                    const existing = (record as any)?.overrides ?? {};
                                    setPayslipEditForm({
                                      basic: typeof existing.basic === "number" ? existing.basic : (record.earnings?.earnedSalary ?? 0),
                                      hra: typeof existing.hra === "number" ? existing.hra : (record.earnings?.hra ?? 0),
                                      other: typeof existing.other === "number" ? existing.other : (record.earnings?.otherAllowances ?? 0),
                                      pt: typeof existing.pt === "number" ? existing.pt : (record.deductions?.tax ?? 0),
                                      otherDeductions: typeof existing.otherDeductions === "number" ? existing.otherDeductions : (record.deductions?.otherDeductions ?? 0),
                                      absentDeduction: typeof existing.absentDeduction === "number" ? existing.absentDeduction : (record.deductions?.absentDeduction ?? 0),
                                    });
                                  }}
                                  className="inline-flex items-center gap-2 text-amber-600 hover:text-amber-800 text-xs sm:text-sm font-medium"
                                >
                                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                                  </svg>
                                  Edit
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            </div>
          );
        })()}

        {/* ── Attendance Tab ────────────────────────────────────────────────── */}
        {activeTab === "attendance" && (() => {
          const rawMonthData = monthlyAttendance.find((m) => m.monthLabel === selectedMonth) ?? null;
          const selectedMonthIsUploaded = selectedMonth !== null && monthlyAttendance.some((m) => m.monthLabel === selectedMonth && m.fileName !== "leave-generated");
          
          // Generate activeMonthData: if uploaded, use that; if not, build from employees list.
          let activeMonthData: MonthlyAttendanceData | null = rawMonthData;
          
          const isExExcludedForSelectedMonth = (empName: string, monthLbl: string | null): boolean => {
            const matchedEx = exEmployeesList.find(
              (ex) => normalizeName(ex.name ?? "") === normalizeName(empName)
            );
            if (!matchedEx) return false;
            if (!monthLbl) return true;
            return hasEmployeeLeftBeforeMonth(matchedEx, monthLbl);
          };

          if (!activeMonthData && selectedMonth) {
            // Build synthetic month data from active employees only
            activeMonthData = {
              monthLabel: selectedMonth,
              fileName: "manual-entry",
              rawRange: "",
              records: activeEmployees
                .map((emp) => ({
                  employeeCode: (emp as any).employeeCode || (emp as any).empCode || resolveFallbackEmployeeCode(emp.name) || "—",
                  employeeName: emp.name,
                  present: 0,
                  absent: 0,
                  leaves: 0,
                  balance: emp.totalLeaves ?? (policies?.annualLeaves ?? 0),
                  daily: [],
                }))
                .sort((a, b) => compareEmployeeCodes(a.employeeCode, b.employeeCode)),
            };
          } else if (activeMonthData && selectedMonth) {
            // Resolve records against active employees (Code OR Name), exclude ex-employees who left prior to this month, and fill missing active employees
            const resolvedMonthRecords = resolveAttendanceRecordsWithUsers(
              activeMonthData.records.filter(
                (r) => !isExExcludedForSelectedMonth(r.employeeName, selectedMonth)
              ),
              employees,
              selectedMonth
            );
            const matchedIds = new Set(
              resolvedMonthRecords
                .map((r) => matchAttendanceRecordToUser({ employeeCode: r.employeeCode, employeeName: r.employeeName }, activeEmployees)?.id)
                .filter(Boolean)
            );
            const inMonth = new Set(resolvedMonthRecords.map((r) => normalizeName(r.employeeName)));
            const missing = activeEmployees.filter(
              (emp) => !matchedIds.has(emp.id) && !inMonth.has(normalizeName(emp.name))
            );
            activeMonthData = {
              ...activeMonthData,
              records: [
                ...resolvedMonthRecords,
                ...missing.map((emp) => ({
                  employeeCode: (emp as any).employeeCode || (emp as any).empCode || resolveFallbackEmployeeCode(emp.name) || "—",
                  employeeName: emp.name,
                  present: 0,
                  absent: 0,
                  leaves: 0,
                  balance: emp.totalLeaves ?? (policies?.annualLeaves ?? 0),
                  daily: [],
                })),
              ].sort((a, b) => compareEmployeeCodes(a.employeeCode, b.employeeCode)),
            };
          }

          const effectiveAttQuery = attendanceSearch.trim() || globalSearch.trim();
          const filteredRecords = sortAndFilterBySearch(
            activeMonthData?.records ?? [],
            effectiveAttQuery,
            (r) => r.employeeName ?? "",
            (r) => [r.employeeCode]
          );

          // Convert selectedMonth label ("Mar 2026") → input value ("2026-03")
          const selectedMonthInputValue = selectedMonth
            ? (() => {
                const d = new Date("01 " + selectedMonth);
                return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
              })()
            : "";

          return (
            <div className="w-full">
              {/* Header row */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-1">
                <div>
                  <h2 className="text-xl font-semibold text-gray-800">Attendance</h2>
                  <p className="text-sm text-gray-500 mt-0.5">Upload monthly First In Report files — each file auto-detected by date range.</p>
                </div>
                <div className="flex items-center gap-2.5 flex-wrap">
                  <button
                    disabled={parsingFile}
                    onClick={async () => {
                      setParsingFile(true);
                      setAttendanceUploadMsg(null);
                      try {
                        const res = await fetch("/api/monthly-attendance", {
                          method: "PATCH",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify(selectedMonth ? { monthLabel: selectedMonth } : {}),
                        });
                        const data = await res.json();
                        if (!res.ok) {
                          setAttendanceUploadMsg({ type: "error", text: data.error || "Failed to sync attendance totals." });
                          return;
                        }
                        await Promise.all([fetchMonthlyAttendance(), fetchPayslipGroups()]);
                        setAttendanceUploadMsg({
                          type: "success",
                          text: data.message || "Attendance totals synchronized with daily calendar.",
                        });
                      } catch {
                        setAttendanceUploadMsg({ type: "error", text: "Error syncing attendance totals." });
                      } finally {
                        setParsingFile(false);
                      }
                    }}
                    className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-semibold transition-colors disabled:opacity-50"
                  >
                    Sync Totals
                  </button>
                  <button
                    type="button"
                    disabled={exportingAttendanceReport || filteredRecords.length === 0}
                    onClick={async () => {
                      if (!activeMonthData || filteredRecords.length === 0) return;
                      setExportingAttendanceReport(true);
                      setAttendanceUploadMsg(null);
                      try {
                        const empByCode = new Map<string, Omit<User, "password">>();
                        const empByName = new Map<string, Omit<User, "password">>();
                        for (const emp of activeEmployees) {
                          const code = String((emp as any).employeeCode || (emp as any).empCode || "").trim().toLowerCase();
                          if (code) empByCode.set(code, emp);
                          const norm = normalizeAttendanceName(emp.name);
                          if (norm) empByName.set(norm, emp);
                        }

                        const rows = filteredRecords.map((rec) => {
                          const codeKey = String(rec.employeeCode || "").trim().toLowerCase();
                          const matched =
                            (codeKey ? empByCode.get(codeKey) : undefined) ??
                            empByName.get(normalizeAttendanceName(rec.employeeName));
                          return {
                            employeeCode: rec.employeeCode || (matched as any)?.employeeCode || "-",
                            employeeName: rec.employeeName,
                            designation: matched?.designation || "",
                            department: matched?.department || "",
                            present: rec.present,
                            leaves: rec.leaves,
                            absent: rec.absent,
                          };
                        });

                        const logoBytes = await fetchPublicAssetBytes("/icon-192.png");
                        const pdfBytes = await createMonthlyAttendanceReportPdfBytes({
                          monthLabel: activeMonthData.monthLabel,
                          rawRange: activeMonthData.rawRange,
                          fileName: activeMonthData.fileName,
                          searchFilter: attendanceSearch.trim() || undefined,
                          rows,
                          logoBytes,
                        });

                        const blob = new Blob([Uint8Array.from(pdfBytes)], { type: "application/pdf" });
                        const url = URL.createObjectURL(blob);
                        const safeMonth = activeMonthData.monthLabel.replace(/[^a-zA-Z0-9_-]+/g, "_");
                        const link = document.createElement("a");
                        link.href = url;
                        link.download = `Attendance_Report_${safeMonth}.pdf`;
                        document.body.appendChild(link);
                        link.click();
                        document.body.removeChild(link);
                        URL.revokeObjectURL(url);
                      } catch {
                        setAttendanceUploadMsg({ type: "error", text: "Failed to generate Attendance Report PDF." });
                      } finally {
                        setExportingAttendanceReport(false);
                      }
                    }}
                    className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg bg-[#121214] hover:bg-slate-800 text-white text-xs sm:text-sm font-semibold transition-colors disabled:opacity-50"
                  >
                    <svg className="w-4 h-4 text-[#FF8A4C]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                    </svg>
                    {exportingAttendanceReport ? "Generating PDF..." : "Download Report (PDF)"}
                  </button>
                  {/* Send Attendance Report Emails button */}
                  <button
                    type="button"
                    disabled={sendingAttendanceEmails || !activeMonthData || activeMonthData.records.length === 0}
                    onClick={async () => {
                      if (!activeMonthData) return;
                      setSendingAttendanceEmails(true);
                      setAttendanceUploadMsg(null);
                      try {
                        const res = await fetch("/api/monthly-attendance/send-reports", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ monthLabel: activeMonthData.monthLabel }),
                        });
                        const data = await res.json().catch(() => ({}));
                        if (!res.ok) {
                          setAttendanceUploadMsg({ type: "error", text: data.error || "Failed to send attendance report emails." });
                        } else {
                          setAttendanceUploadMsg({
                            type: "success",
                            text: data.message || `Sent attendance report emails for ${activeMonthData.monthLabel}.`,
                          });
                        }
                      } catch {
                        setAttendanceUploadMsg({ type: "error", text: "Error sending attendance report emails." });
                      } finally {
                        setSendingAttendanceEmails(false);
                      }
                    }}
                    className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs sm:text-sm font-semibold transition-colors disabled:opacity-50"
                  >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                    </svg>
                    {sendingAttendanceEmails ? "Sending Emails..." : "Email Reports"}
                  </button>
                  {/* Upload button */}
                  <label className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border-2 border-dashed cursor-pointer transition-colors text-sm font-semibold ${
                    parsingFile
                      ? "border-gray-300 text-gray-400 bg-gray-50 cursor-not-allowed"
                      : "border-[#FFAC80] text-[#B83D00] bg-[#FFF4EE] hover:border-[#FF5800] hover:bg-[#FFE5D6]"
                  }`}>
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                    </svg>
                    {parsingFile ? "Working..." : "Upload Excel"}
                    <input
                      type="file"
                      accept=".xls,.xlsx"
                      className="hidden"
                      onChange={handleAttendanceUpload}
                      disabled={parsingFile}
                    />
                  </label>
                </div>
              </div>

              {/* Upload status message */}
              {attendanceUploadMsg && (
                <div className={`mt-3 mb-4 flex items-start gap-2 text-sm rounded-lg px-4 py-3 max-w-xl ${
                  attendanceUploadMsg.type === "success"
                    ? "bg-green-50 border border-green-200 text-green-700"
                    : "bg-red-50 border border-red-200 text-red-600"
                }`}>
                  <span className="mt-0.5">{attendanceUploadMsg.type === "success" ? "✓" : "✕"}</span>
                  <span>{attendanceUploadMsg.text}</span>
                  <button onClick={() => setAttendanceUploadMsg(null)} className="ml-auto text-current opacity-50 hover:opacity-100">✕</button>
                </div>
              )}

              {/* Month selector + quick month pills */}
              <div className="flex flex-col gap-2.5 mt-4 mb-4">
                <div className="flex items-center gap-3 flex-wrap">
                  <label className="text-sm font-medium text-gray-600 whitespace-nowrap">Month:</label>
                  <input
                    type="month"
                    value={selectedMonthInputValue}
                    onChange={(e) => {
                      if (!e.target.value) { setSelectedMonth(null); setAttendanceSearch(""); return; }
                      const d = new Date(e.target.value + "-01");
                      const label = d.toLocaleString("en-US", { month: "short" }) + " " + d.getFullYear();
                      setSelectedMonth(label);
                      setAttendanceSearch("");
                    }}
                    className="px-3 py-1.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                  />
                  {selectedMonth && (
                    <button
                      onClick={() => { setSelectedMonth(null); setAttendanceSearch(""); }}
                      className="text-xs text-[#FF5800] hover:text-[#B83D00] underline"
                    >
                      Clear
                    </button>
                  )}
                </div>
                {monthlyAttendance.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-xs font-medium text-gray-400 mr-1">Uploaded:</span>
                    {[...monthlyAttendance]
                      .sort((a, b) => new Date("01 " + b.monthLabel).getTime() - new Date("01 " + a.monthLabel).getTime())
                      .map((m) => (
                        <button
                          key={m.monthLabel}
                          type="button"
                          onClick={() => {
                            setSelectedMonth(m.monthLabel);
                            setAttendanceSearch("");
                          }}
                          className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors ${
                            selectedMonth === m.monthLabel
                              ? "bg-[#121214] text-white"
                              : "bg-gray-100 hover:bg-[#FFF4EE] text-gray-700 hover:text-[#B83D00]"
                          }`}
                        >
                          {m.monthLabel}
                        </button>
                      ))}
                  </div>
                )}
              </div>

              {/* Delete month confirmation banner */}
              {deletingMonth && (
                <div className="mb-5 flex flex-col sm:flex-row sm:items-center gap-3 bg-red-50 border border-red-200 rounded-xl px-4 py-3.5">
                  <svg className="w-5 h-5 text-red-500 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                  </svg>
                  <p className="flex-1 text-sm font-medium text-red-800">
                    Delete <strong>{deletingMonth}</strong> data permanently? This will remove it from Employees, Attendance, and all totals.
                  </p>
                  <div className="flex gap-2 flex-shrink-0">
                    <button
                      onClick={() => setDeletingMonth(null)}
                      disabled={deletingMonthInProgress}
                      className="px-3 py-1.5 text-sm rounded-lg border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={() => handleDeleteMonth(deletingMonth)}
                      disabled={deletingMonthInProgress}
                      className="px-3 py-1.5 text-sm rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white font-semibold transition-colors"
                    >
                      {deletingMonthInProgress ? "Deleting…" : "Yes, Delete"}
                    </button>
                  </div>
                </div>
              )}

              {/* Empty state — no files at all */}
              {monthlyAttendance.length === 0 && !selectedMonth && (
                <div className="flex flex-col items-center justify-center py-20 text-center text-gray-400">
                  <svg className="w-12 h-12 mb-3 opacity-30" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                  </svg>
                  <p className="text-sm">No files uploaded yet. Click <strong>Upload Excel</strong> to get started.</p>
                </div>
              )}

              {/* Records table for selected month */}
              {activeMonthData && (
                <div>
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                    <div className="flex items-center gap-2">
                      <h3 className="text-base font-semibold text-gray-800">
                        {activeMonthData.monthLabel}
                        {activeMonthData.rawRange && (
                          <span className="ml-2 text-xs font-normal text-gray-400">{activeMonthData.rawRange}</span>
                        )}
                        <span className="ml-2 text-xs font-normal text-gray-500">— {activeMonthData.records.length} employees</span>
                      </h3>
                      <button
                        onClick={() => setDeletingMonth(activeMonthData.monthLabel)}
                        title={`Delete ${activeMonthData.monthLabel} data`}
                        className="p-1.5 rounded-lg text-gray-400 hover:text-red-500 hover:bg-red-50 transition-colors"
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                        </svg>
                      </button>
                    </div>
                    <input
                      type="text"
                      placeholder="Search employee..."
                      value={attendanceSearch}
                      onChange={(e) => setAttendanceSearch(e.target.value)}
                      className="w-full sm:w-56 px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                    />
                  </div>

                  {/* Overall Month Color-Coded Attendance & Late Flags Bar */}
                  {(() => {
                    const totals = filteredRecords.reduce(
                      (acc, r) => {
                        const s = computeAttendanceFlagSummary(r);
                        acc.onTime += s.onTimeDays;
                        acc.untracked += s.untrackedPresentDays;
                        acc.yellow += s.lateYellowDays;
                        acc.red += s.lateRedDays;
                        acc.wfh += s.wfhDays;
                        acc.leave += s.leaveDays;
                        acc.absent += s.absentDays;
                        return acc;
                      },
                      { onTime: 0, untracked: 0, yellow: 0, red: 0, wfh: 0, leave: 0, absent: 0 }
                    );
                    const totalSumm = totals.onTime + totals.untracked + totals.yellow + totals.red + totals.wfh + totals.leave + totals.absent;
                    const presentAll = totals.onTime + totals.untracked + totals.yellow + totals.red + totals.wfh;
                    const timedAll = totals.onTime + totals.yellow + totals.red;
                    return (
                      <div className="mb-4">
                        <AttendanceStatusBar
                          title={`${activeMonthData.monthLabel} Team Attendance & Late Flags`}
                          onTimeDays={totals.onTime}
                          untrackedPresentDays={totals.untracked}
                          lateYellowDays={totals.yellow}
                          lateRedDays={totals.red}
                          wfhDays={totals.wfh}
                          leaveDays={totals.leave}
                          absentDays={totals.absent}
                          attendanceRate={totalSumm > 0 ? Math.round((presentAll / totalSumm) * 100) : 0}
                          punctualityRate={timedAll > 0 ? Math.round((totals.onTime / timedAll) * 100) : 100}
                        />
                      </div>
                    );
                  })()}

                  <div className="overflow-x-auto rounded-xl border border-gray-200">
                    <table className="min-w-full text-sm">
                      <thead className="bg-gray-50 border-b border-gray-200">
                        <tr>
                          {["Emp Code", "Name", "Attendance Bar", "Present", ">10:30 (Yellow)", ">11:00 (Red)", "Absent", "Leaves"].map((h) => (
                            <th key={h} className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide whitespace-nowrap">{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {filteredRecords.length === 0 ? (
                          <tr>
                            <td colSpan={8} className="px-4 py-8 text-center text-gray-400 text-sm">No matching records.</td>
                          </tr>
                        ) : (
                          filteredRecords.map((record, idx) => {
                            const fSum = computeAttendanceFlagSummary(record);
                            return (
                              <tr
                                key={idx}
                                onClick={() => setEditingAttRecord({ monthLabel: activeMonthData.monthLabel, record: { ...record } })}
                                className={`cursor-pointer transition-colors ${
                                  fSum.lateRedDays > 0
                                    ? "bg-red-50/40 hover:bg-red-50"
                                    : fSum.lateYellowDays > 0
                                    ? "bg-yellow-50/40 hover:bg-yellow-50"
                                    : "hover:bg-[#FFF4EE]"
                                }`}
                              >
                                <td className="px-4 py-3 font-mono text-gray-700">{record.employeeCode}</td>
                                <td className="px-4 py-3 font-medium text-gray-800 whitespace-nowrap">{record.employeeName}</td>
                                <td className="px-4 py-3">
                                  <AttendanceStatusBar
                                    compact
                                    onTimeDays={fSum.onTimeDays}
                                    untrackedPresentDays={fSum.untrackedPresentDays}
                                    lateYellowDays={fSum.lateYellowDays}
                                    lateRedDays={fSum.lateRedDays}
                                    wfhDays={fSum.wfhDays}
                                    leaveDays={fSum.leaveDays}
                                    absentDays={fSum.absentDays}
                                    attendanceRate={fSum.attendanceRate}
                                  />
                                </td>
                                <td className="px-4 py-3 text-center">
                                  <span className="inline-block px-2 py-0.5 rounded-full bg-green-100 text-green-700 font-semibold text-xs">{record.present}</span>
                                </td>
                                <td className="px-4 py-3 text-center">
                                  <span className={`inline-block px-2 py-0.5 rounded-full font-bold text-xs ${fSum.lateYellowDays > 0 ? "bg-yellow-200 text-yellow-900 border border-yellow-300" : "bg-slate-100 text-slate-400"}`}>
                                    {fSum.lateYellowDays}
                                  </span>
                                </td>
                                <td className="px-4 py-3 text-center">
                                  <span className={`inline-block px-2 py-0.5 rounded-full font-bold text-xs ${fSum.lateRedDays > 0 ? "bg-red-200 text-red-900 border border-red-300" : "bg-slate-100 text-slate-400"}`}>
                                    {fSum.lateRedDays}
                                  </span>
                                </td>
                                <td className="px-4 py-3 text-center">
                                  <span className="inline-block px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 font-semibold text-xs">{record.absent}</span>
                                </td>
                                <td className="px-4 py-3 text-center">
                                  <span className="inline-block px-2 py-0.5 rounded-full bg-violet-100 text-violet-700 font-semibold text-xs">{record.leaves}</span>
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                  <p className="text-xs text-gray-400 mt-3">Source: {activeMonthData.fileName} · Click any row to edit values.</p>
                </div>
              )}

              {/* eSSL Face Recognition & eTimeTrackLite Daily Attendance Log */}
              <BiometricSyncPanel
                selectedMonth={selectedMonth}
                employees={employees}
                onAttendanceUpdated={async () => {
                  await Promise.all([fetchMonthlyAttendance(), fetchPayslipGroups()]);
                }}
              />
            </div>
          );
        })()}

        {/* ── Attendance record edit modal ────────────────────────────────── */}
        {editingAttRecord && (() => {
          const monthInfo = parseMonthLabel(editingAttRecord.monthLabel);
          const dailyMap = new Map((editingAttRecord.record.daily ?? []).map((d) => [d.date, d]));
          const matchedUser = employees.find(
            (u) => normalizeName(u.name ?? "") === normalizeName(editingAttRecord.record.employeeName)
          );
          const approvedLeaves = leaves.filter(
            (l) => l.status === "approved" && !l.adminHidden && l.userId === matchedUser?.id
          );
          const approvedWfh = wfhRequests.filter(
            (r) => r.status === "approved" && !r.adminHidden && r.userId === matchedUser?.id
          );
          const leaveDates = new Set<string>();
          const leaveTypeByDate = new Map<string, LeaveType>();
          const wfhDates = new Set<string>();
          for (const leave of approvedLeaves) {
            if (!leave.fromDate || !leave.toDate) continue;
            const start = new Date(leave.fromDate + "T00:00:00");
            const end = new Date(leave.toDate + "T00:00:00");
            if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) continue;
            if (leave.leaveType === "UL") continue;
            const cur = new Date(start);
            while (cur <= end) {
              const dateKey = toDateKey(cur);
              leaveDates.add(dateKey);
              if (leave.leaveType && !leaveTypeByDate.has(dateKey)) {
                leaveTypeByDate.set(dateKey, leave.leaveType);
              }
              cur.setDate(cur.getDate() + 1);
            }
          }
          for (const wfh of approvedWfh) addRangeToSet(wfhDates, wfh.fromDate, wfh.toDate);
          const bankHolidays = new Set(policies?.bankHolidays ?? []);
          const companyHolidays = new Set(policies?.companyHolidays ?? []);
          const daysInMonth = monthInfo?.daysInMonth ?? 0;
          const firstDay = monthInfo ? new Date(monthInfo.year, monthInfo.monthIndex, 1).getDay() : 0;
          const weekDays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
          const selectedDays = new Set(editingDay?.dates ?? []);
          const draggingDays = new Set(dragAttendanceDates);

          const resolveEditableStatus = (dateStr: string, dailyStatus?: AttendanceDayEntry["status"]): EditableDayStatus => {
            if (dailyStatus === "present" || dailyStatus === "absent" || dailyStatus === "leave" || dailyStatus === "wfh" || dailyStatus === "halfday") {
              return dailyStatus;
            }
            if (leaveDates.has(dateStr)) return "leave";
            if (wfhDates.has(dateStr)) return "wfh";
            return "present";
          };

          const resolveEditableLeaveType = (
            dateStr: string,
            dailyStatus?: AttendanceDayEntry["status"],
            dailyLeaveType?: LeaveType | null
          ): LeaveType | null => {
            if (dailyStatus === "leave") {
              return dailyLeaveType ?? leaveTypeByDate.get(dateStr) ?? null;
            }
            return leaveTypeByDate.get(dateStr) ?? null;
          };

          const openDayStatusEditorForDates = (
            dates: string[],
            previousStatusByDate: Record<string, EditableDayStatus>,
            previousLeaveTypeByDate: Record<string, LeaveType | null>
          ) => {
            const uniqueDates = Array.from(new Set(dates)).sort();
            if (uniqueDates.length === 0) return;
            const normalizedPrevious = uniqueDates.reduce<Record<string, EditableDayStatus>>((acc, date) => {
              acc[date] = previousStatusByDate[date] ?? "present";
              return acc;
            }, {});
            const normalizedLeaveTypes = uniqueDates.reduce<Record<string, LeaveType | null>>((acc, date) => {
              acc[date] = previousLeaveTypeByDate[date] ?? null;
              return acc;
            }, {});
            const firstDate = uniqueDates[0];
            const firstStatus = normalizedPrevious[firstDate];
            setEditingDay({
              dates: uniqueDates,
              status: firstStatus,
              leaveType: firstStatus === "leave" ? normalizedLeaveTypes[firstDate] : null,
              previousStatusByDate: normalizedPrevious,
              previousLeaveTypeByDate: normalizedLeaveTypes,
            });
          };

          return (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => !savingAttRecord && closeAttendanceRecordEditor()}>
              <div className="bg-white rounded-2xl shadow-2xl w-full max-w-5xl p-6 sm:p-7" onClick={(e) => e.stopPropagation()}>
                {/* Header */}
                <div className="flex items-start justify-between mb-5">
                  <div>
                    <h3 className="text-lg font-bold text-gray-900">{editingAttRecord.record.employeeName}</h3>
                    <p className="text-xs text-gray-400 mt-0.5">Code: {editingAttRecord.record.employeeCode} &middot; {editingAttRecord.monthLabel}</p>
                  </div>
                  <button onClick={closeAttendanceRecordEditor} className="text-gray-400 hover:text-gray-600 transition-colors ml-4">
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                  </button>
                </div>

                <div className="flex flex-col lg:flex-row gap-6">
                  {/* Fields grid */}
                  <div className="w-full lg:max-w-md">
                    <div className="grid grid-cols-2 gap-4 mb-6">
                      {(([
                        { key: "present",     label: "Present",     color: "text-green-700" },
                        { key: "absent",      label: "Absent",      color: "text-red-600" },
                        { key: "leaves",      label: "Leaves",      color: "text-yellow-700" },
                      ] as { key: "present"|"absent"|"leaves"; label: string; color: string }[])).map(({ key, label, color }) => (
                        <div key={key}>
                          <label className={`block text-xs font-semibold uppercase tracking-wide mb-1 ${color}`}>{label}</label>
                          <input
                            type="number"
                            step="any"
                            value={editingAttRecord.record[key] as number}
                            onChange={(e) =>
                              setEditingAttRecord((prev) =>
                                prev ? { ...prev, record: { ...prev.record, [key]: Number(e.target.value) } } : prev
                              )
                            }
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                          />
                        </div>
                      ))}
                    </div>

                    {/* Live day-count validator */}
                    {(() => {
                      const _sum = (editingAttRecord.record.present || 0) +
                                   (editingAttRecord.record.absent || 0) +
                                   (editingAttRecord.record.leaves || 0);
                      const _md = new Date("01 " + editingAttRecord.monthLabel);
                      const _dim = !isNaN(_md.getTime())
                        ? new Date(_md.getFullYear(), _md.getMonth() + 1, 0).getDate()
                        : 31;
                      return _sum > _dim ? (
                        <div className="col-span-2 text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2 mb-2">
                          ⚠️ Total ({_sum}) exceeds {_dim} days in {editingAttRecord.monthLabel}. Values will be auto-corrected on save.
                        </div>
                      ) : (
                        <div className="col-span-2 text-xs text-gray-400 mb-2">
                          Total: {_sum} / {_dim} days ✓
                        </div>
                      );
                    })()}

                    {/* Actions */}
                    <div className="flex gap-3">
                      <button
                        onClick={closeAttendanceRecordEditor}
                        disabled={savingAttRecord}
                        className="flex-1 px-4 py-2.5 rounded-xl border border-gray-300 bg-white text-gray-700 text-sm font-medium hover:bg-gray-50 transition-colors"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={saveAttRecord}
                        disabled={savingAttRecord}
                        className="flex-1 px-4 py-2.5 rounded-xl bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-60 text-white text-sm font-semibold transition-colors"
                      >
                        {savingAttRecord ? "Saving…" : "Save Changes"}
                      </button>
                    </div>
                  </div>

                  {/* Mini calendar */}
                  <div className="flex-1">
                    <div className="border border-gray-200 rounded-xl p-4 bg-gray-50">
                      <div className="flex items-center justify-between mb-3">
                        <div className="text-sm font-semibold text-gray-800">
                          {monthInfo ? `${monthInfo.monthName} ${monthInfo.year}` : editingAttRecord.monthLabel}
                        </div>
                        {!editingAttRecord.record.daily && (
                          <span className="text-xs text-gray-400">No daily timings parsed</span>
                        )}
                      </div>

                      <div className="grid grid-cols-7 text-[11px] text-gray-500 mb-2">
                        {weekDays.map((d) => (
                          <div key={d} className="text-center font-semibold">{d}</div>
                        ))}
                      </div>

                      <div className="grid grid-cols-7 gap-1">
                        {monthInfo && Array.from({ length: firstDay }).map((_, idx) => (
                          <div key={`empty-${idx}`} className="h-8" />
                        ))}
                        {monthInfo && Array.from({ length: daysInMonth }).map((_, i) => {
                          const day = i + 1;
                          const dateStr = `${monthInfo.year}-${String(monthInfo.monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
                          const isBankHoliday = isPredefinedBankHoliday(dateStr) || bankHolidays.has(dateStr);
                          const isCompanyHoliday = companyHolidays.has(dateStr);
                          const dailyEntry = dailyMap.get(dateStr);
                          const dailyStatus = dailyEntry?.status;
                          const isLeave = dailyStatus
                            ? dailyStatus === "leave"
                            : leaveDates.has(dateStr);
                          const isWfh = dailyStatus
                            ? dailyStatus === "wfh"
                            : wfhDates.has(dateStr);
                          const isPresent = dailyStatus === "present";
                          const isAbsent = dailyStatus === "absent";
                          const isHalfDay = dailyStatus === "halfday";

                          let cellClass = "bg-white text-gray-700";
                          if (isBankHoliday) cellClass = "bg-yellow-300 text-yellow-900";
                          else if (isCompanyHoliday) cellClass = "bg-yellow-300 text-yellow-900";
                          else if (isLeave) cellClass = "bg-gray-300 text-gray-900";
                          else if (isWfh) cellClass = "bg-blue-700 text-white";
                          else if (isHalfDay) cellClass = "bg-black text-white";
                          else if (isPresent) cellClass = "bg-green-300 text-green-900";
                          else if (isAbsent) cellClass = "bg-red-300 text-red-900";

                          const leaveTypeLabel = dailyStatus === "leave"
                            ? (dailyEntry?.leaveType ?? leaveTypeByDate.get(dateStr) ?? null)
                            : (leaveTypeByDate.get(dateStr) ?? null);

                          const dayLabel = isBankHoliday
                            ? "Bank Holiday"
                            : isCompanyHoliday
                            ? "Company Holiday"
                            : dailyStatus === "leave" || isLeave
                            ? `Leave${leaveTypeLabel ? ` (${leaveTypeLabel})` : ""}`
                            : dailyStatus === "wfh" || isWfh
                            ? "WFH"
                            : dailyStatus === "halfday" || isHalfDay
                            ? "Half Day"
                            : dailyStatus === "present" || isPresent
                            ? "Present"
                            : dailyStatus === "absent" || isAbsent
                            ? "Absent"
                            : "";
                          const editableStatus = resolveEditableStatus(dateStr, dailyStatus);
                          const editableLeaveType = resolveEditableLeaveType(
                            dateStr,
                            dailyStatus,
                            dailyEntry?.leaveType ?? null
                          );
                          const isSelected = selectedDays.has(dateStr) || (isDraggingAttendanceDays && draggingDays.has(dateStr));

                          return (
                            <div
                              key={dateStr}
                              className={`group relative h-8 rounded-md text-[11px] font-semibold flex items-center justify-center ${cellClass} ${
                                isBankHoliday || isCompanyHoliday ? "cursor-not-allowed" : "cursor-pointer"
                              } ${isSelected ? "ring-2 ring-[#FF5800] ring-offset-1" : ""}`}
                              title={dateStr}
                              onMouseDown={(e) => {
                                if (isBankHoliday || isCompanyHoliday) return;
                                e.preventDefault();
                                setIsDraggingAttendanceDays(true);
                                setDragAttendanceDates([dateStr]);
                                setDragAttendanceStatusByDate({ [dateStr]: editableStatus });
                                setDragAttendanceLeaveTypeByDate({ [dateStr]: editableLeaveType });
                              }}
                              onMouseEnter={() => {
                                if (!isDraggingAttendanceDays || isBankHoliday || isCompanyHoliday) return;
                                setDragAttendanceDates((prev) => (prev.includes(dateStr) ? prev : [...prev, dateStr]));
                                setDragAttendanceStatusByDate((prev) => (
                                  prev[dateStr] ? prev : { ...prev, [dateStr]: editableStatus }
                                ));
                                setDragAttendanceLeaveTypeByDate((prev) => (
                                  Object.prototype.hasOwnProperty.call(prev, dateStr)
                                    ? prev
                                    : { ...prev, [dateStr]: editableLeaveType }
                                ));
                              }}
                              onMouseUp={() => {
                                if (!isDraggingAttendanceDays || isBankHoliday || isCompanyHoliday) return;
                                const finalDates = dragAttendanceDates.length === 0
                                  ? [dateStr]
                                  : (dragAttendanceDates.includes(dateStr) ? dragAttendanceDates : [...dragAttendanceDates, dateStr]);
                                const finalStatusByDate = dragAttendanceStatusByDate[dateStr]
                                  ? dragAttendanceStatusByDate
                                  : { ...dragAttendanceStatusByDate, [dateStr]: editableStatus };
                                const finalLeaveTypeByDate = Object.prototype.hasOwnProperty.call(dragAttendanceLeaveTypeByDate, dateStr)
                                  ? dragAttendanceLeaveTypeByDate
                                  : { ...dragAttendanceLeaveTypeByDate, [dateStr]: editableLeaveType };
                                openDayStatusEditorForDates(finalDates, finalStatusByDate, finalLeaveTypeByDate);
                                resetAttendanceDaySelection();
                              }}
                            >
                              <span>{day}</span>
                              {dayLabel && (
                                <div className="pointer-events-none absolute left-1/2 top-full z-10 mt-1 w-max -translate-x-1/2 rounded-md border border-gray-200 bg-white px-2 py-1 text-[10px] font-semibold text-gray-700 shadow-md opacity-0 transition-opacity group-hover:opacity-100">
                                  {dayLabel}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px] text-gray-600">
                        <div className="flex items-center gap-2"><span className="w-3 h-3 rounded-sm bg-green-300" />Present</div>
                        <div className="flex items-center gap-2"><span className="w-3 h-3 rounded-sm bg-red-300" />Absent</div>
                        <div className="flex items-center gap-2"><span className="w-3 h-3 rounded-sm bg-yellow-300" />Bank/Company Holiday</div>
                        <div className="flex items-center gap-2"><span className="w-3 h-3 rounded-sm bg-gray-300" />Leave Approved</div>
                        <div className="flex items-center gap-2"><span className="w-3 h-3 rounded-sm bg-blue-700" />WFH Approved</div>
                        <div className="flex items-center gap-2"><span className="w-3 h-3 rounded-sm bg-black" />Half Day</div>
                      </div>
                      <p className="mt-3 text-[11px] text-gray-500">Tip: click a day or drag across multiple days to edit status in bulk.</p>
                    </div>
                  </div>
                </div>

                {/* Day status edit modal */}
                {editingDay && (
                  <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onClick={() => !savingDayEdit && closeAttendanceDayEditor()}>
                    <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-5" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-start justify-between mb-4">
                        <div>
                          <h4 className="text-base font-bold text-gray-900">Edit Day Status</h4>
                          <p className="text-xs text-gray-400 mt-0.5">
                            {editingDay.dates.length === 1
                              ? editingDay.dates[0]
                              : `${editingDay.dates.length} days selected`}
                          </p>
                        </div>
                        <button onClick={closeAttendanceDayEditor} className="text-gray-400 hover:text-gray-600 transition-colors">
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                        </button>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-4">
                        {([
                          { value: "present", label: "Present", color: "bg-emerald-500" },
                          { value: "absent", label: "Absent", color: "bg-rose-500" },
                          { value: "leave", label: "Leave", color: "bg-[#FF5800]" },
                          { value: "wfh", label: "WFH", color: "bg-teal-500" },
                          { value: "halfday", label: "Half Day", color: "bg-black" },
                        ] as const).map((opt) => (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() =>
                              setEditingDay((prev) => {
                                if (!prev) return prev;
                                return {
                                  ...prev,
                                  status: opt.value,
                                  leaveType: opt.value === "leave"
                                    ? (prev.status === "leave" ? prev.leaveType : null)
                                    : null,
                                };
                              })
                            }
                            className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                              editingDay.status === opt.value
                                ? `${opt.color} text-white border-transparent`
                                : "bg-white border-gray-300 text-gray-600 hover:border-gray-400"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>

                      {editingDay.status === "leave" && (
                        <div className="mb-4">
                          <p className="text-xs font-semibold text-gray-600 mb-2">Select Leave Type</p>
                          <div className="grid grid-cols-3 gap-2">
                            {(["SL", "PL", "CL"] as LeaveType[]).map((leaveType) => (
                              <button
                                key={leaveType}
                                type="button"
                                onClick={() => setEditingDay((prev) => (prev ? { ...prev, leaveType } : prev))}
                                className={`rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                                  editingDay.leaveType === leaveType
                                    ? "bg-[#121214] text-white border-transparent"
                                    : "bg-white border-gray-300 text-gray-600 hover:border-gray-400"
                                }`}
                              >
                                {leaveType}
                              </button>
                            ))}
                          </div>
                          {!editingDay.leaveType && (
                            <p className="mt-2 text-[11px] text-red-500">Choose a leave type to save leave status changes.</p>
                          )}
                        </div>
                      )}

                      <div className="flex gap-2">
                        <button
                          onClick={closeAttendanceDayEditor}
                          disabled={savingDayEdit}
                          className="flex-1 px-3 py-2 rounded-lg border border-gray-300 bg-white text-gray-700 text-xs font-medium hover:bg-gray-50 transition-colors"
                        >
                          Cancel
                        </button>
                        <button
                          onClick={saveDayStatusEdit}
                          disabled={savingDayEdit || (editingDay.status === "leave" && !editingDay.leaveType)}
                          className="flex-1 px-3 py-2 rounded-lg bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-60 text-white text-xs font-semibold transition-colors"
                        >
                          {savingDayEdit
                            ? "Saving..."
                            : editingDay.dates.length > 1
                            ? `Save ${editingDay.dates.length} Days`
                            : "Save Changes"}
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })()}

        {/* ── Leaves Tab ────────────────────────────────────────────────────── */}
        {activeTab === "leaves" && (
          <div className="space-y-6">
            {/* Year reset banner */}
            {yearResetMsg && (
              <div className="flex items-start gap-3 bg-green-50 border border-green-200 rounded-xl px-5 py-4">
                <span className="text-green-600 font-bold text-lg">✓</span>
                <p className="flex-1 text-sm font-medium text-green-800">{yearResetMsg}</p>
                <button onClick={() => setYearResetMsg("")} className="text-green-400 hover:text-green-600 text-lg leading-none">✕</button>
              </div>
            )}

            {/* Action outcome notification banner */}
            {leaveActionNotice && (
              <div className={`flex items-center gap-3 rounded-xl px-5 py-3.5 border animate-enter ${
                leaveActionNotice.type === "success"
                  ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                  : "bg-rose-50 border-rose-200 text-rose-800"
              }`}>
                <span className="font-bold text-base">{leaveActionNotice.type === "success" ? "✓" : "!"}</span>
                <p className="flex-1 text-sm font-medium">{leaveActionNotice.text}</p>
                <button
                  onClick={() => setLeaveActionNotice(null)}
                  className="text-xs font-bold opacity-60 hover:opacity-100"
                >
                  ✕
                </button>
              </div>
            )}

            {/* Segregated Summary KPI Strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {[
                {
                  id: "pending" as const,
                  label: "Pending Approval",
                  count: leaveCounts.pending,
                  sub: "Awaiting admin decision",
                  activeCls: "border-[#FF5800] bg-[#FFF4EE]",
                  numCls: "text-[#FF5800]",
                },
                {
                  id: "deleted" as const,
                  label: "Deletion Requests",
                  count: leaveCounts.deletedPending,
                  sub: `${leaveCounts.deleted} total deletion records`,
                  activeCls: "border-rose-400 bg-rose-50/70",
                  numCls: "text-rose-600",
                },
                {
                  id: "approved" as const,
                  label: "Approved Leaves",
                  count: leaveCounts.approved,
                  sub: "Synced with attendance",
                  activeCls: "border-emerald-400 bg-emerald-50/60",
                  numCls: "text-emerald-700",
                },
                {
                  id: "rejected" as const,
                  label: "Rejected Leaves",
                  count: leaveCounts.rejected,
                  sub: "Declined requests",
                  activeCls: "border-slate-400 bg-slate-50",
                  numCls: "text-slate-700",
                },
              ].map((card) => {
                const isSelected = leaveStatusFilter === card.id;
                return (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => setLeaveStatusFilter(card.id)}
                    className={`hris-card text-left p-4 transition-all border-2 ${
                      isSelected ? card.activeCls : "border-transparent hover:border-slate-200"
                    }`}
                  >
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      {card.label}
                    </div>
                    <div className={`text-2xl font-extrabold mt-1 ${card.numCls}`}>
                      {card.count}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">{card.sub}</div>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-col gap-4">
              {/* Row 1: Title + search + type/year/month filters */}
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 flex-wrap">
                <div>
                  <h2 className="text-xl font-bold text-[#121214]">Leave Requests</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Segregated by request status with live employee quota availability.
                  </p>
                </div>
                <div className="flex items-center gap-2.5 flex-wrap">
                  <input
                    type="text"
                    value={leaveSearch}
                    onChange={(e) => setLeaveSearch(e.target.value)}
                    placeholder="Search employee or reason..."
                    className="px-3 py-1.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800] w-52"
                  />
                  <select
                    value={leaveTypeFilter}
                    onChange={(e) => setLeaveTypeFilter(e.target.value as "all" | "PL" | "SL" | "CL" | "UL")}
                    className="px-3 py-1.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800] bg-white"
                  >
                    <option value="all">All Types</option>
                    <option value="PL">PL (Paid)</option>
                    <option value="SL">SL (Sick)</option>
                    <option value="CL">CL (Casual)</option>
                    <option value="UL">UL (Unpaid)</option>
                  </select>
                  {availableYears.length > 0 && (
                    <select
                      value={leaveYearFilter}
                      onChange={(e) => { setLeaveYearFilter(e.target.value); setMonthFilter(""); }}
                      className="px-3 py-1.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800] bg-white"
                    >
                      <option value="">All years</option>
                      {availableYears.map((y) => (
                        <option key={y} value={y}>{y}</option>
                      ))}
                    </select>
                  )}
                  <input
                    type="month"
                    value={monthFilter}
                    onChange={(e) => { setMonthFilter(e.target.value); setLeaveYearFilter(""); }}
                    className="px-3 py-1.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                  />
                  {(monthFilter || leaveYearFilter || leaveSearch || leaveTypeFilter !== "all") && (
                    <button
                      onClick={() => {
                        setMonthFilter("");
                        setLeaveYearFilter("");
                        setLeaveSearch("");
                        setLeaveTypeFilter("all");
                      }}
                      className="text-xs font-semibold text-[#FF5800] hover:text-[#B83D00] underline"
                    >
                      Clear filters
                    </button>
                  )}
                </div>
              </div>

              {/* Row 2: Segregated Status filter tabs with live counts */}
              <div className="flex flex-wrap gap-1.5 bg-gray-100 rounded-xl p-1 self-start">
                {([
                  { id: "pending", label: "Pending", count: leaveCounts.pending },
                  { id: "deleted", label: "Deletion Req.", count: leaveCounts.deleted },
                  { id: "approved", label: "Approved", count: leaveCounts.approved },
                  { id: "rejected", label: "Rejected", count: leaveCounts.rejected },
                  { id: "all", label: "All", count: leaveCounts.all },
                ] as const).map((f) => (
                  <button
                    key={f.id}
                    onClick={() => setLeaveStatusFilter(f.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-colors flex items-center gap-1.5 ${
                      leaveStatusFilter === f.id
                        ? "bg-white shadow text-[#121214]"
                        : "text-gray-500 hover:text-gray-800"
                    }`}
                  >
                    <span>{f.label}</span>
                    <span className={`px-1.5 py-0.5 rounded-full text-[10px] ${
                      leaveStatusFilter === f.id
                        ? "bg-[#FFF4EE] text-[#FF5800]"
                        : "bg-gray-200/80 text-gray-600"
                    }`}>
                      {f.count}
                    </span>
                  </button>
                ))}
              </div>

              {/* Row 3: Holiday calendar toggle + bulk delete */}
              <div className="flex items-center gap-4 flex-wrap">
                <button
                  onClick={() => setShowLeaveCalendar((v) => !v)}
                  className="inline-flex items-center gap-2 text-sm font-medium text-[#FF5800] hover:text-[#B83D00] transition-colors"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                  </svg>
                  {showLeaveCalendar ? "Hide Holiday Calendar" : "Show Holiday Calendar"}
                </button>
                {filteredLeaves.length > 0 && (
                  <div className="relative">
                    {!showBulkDeleteConfirm ? (
                      <button
                        onClick={() => setShowBulkDeleteConfirm(true)}
                        title={`Delete ${filteredLeaves.length} filtered request(s)`}
                        className="inline-flex items-center gap-2 text-sm font-medium text-red-500 hover:text-red-700 transition-colors"
                      >
                        <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                        </svg>
                        Clear filtered ({filteredLeaves.length})
                      </button>
                    ) : (
                      <div className="inline-flex items-center gap-2 bg-red-50 border border-red-200 rounded-lg px-3 py-1.5">
                        <span className="text-xs text-red-700 font-medium">Hide {filteredLeaves.length} request(s) in admin only?</span>
                        <button
                          onClick={async () => {
                            setBulkDeleting(true);
                            try {
                              const ids = filteredLeaves.map((l) => l.id!).filter(Boolean);
                              await fetch("/api/leaves", {
                                method: "PATCH",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({ action: "admin_hide", leaveIds: ids }),
                              });
                              fetchLeaves();
                              fetchEmployees();
                            } finally {
                              setBulkDeleting(false);
                              setShowBulkDeleteConfirm(false);
                            }
                          }}
                          disabled={bulkDeleting}
                          className="text-xs bg-red-500 hover:bg-red-600 disabled:opacity-60 text-white px-2 py-0.5 rounded font-medium transition-colors"
                        >
                          {bulkDeleting ? "Deleting..." : "Yes"}
                        </button>
                        <button
                          onClick={() => setShowBulkDeleteConfirm(false)}
                          disabled={bulkDeleting}
                          className="text-xs text-gray-500 hover:text-gray-700 px-2 py-0.5 rounded font-medium transition-colors"
                        >
                          No
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {showLeaveCalendar && policies && (
                <div className="border border-gray-200 rounded-xl p-4 bg-white overflow-hidden">
                  <HolidayCalendar
                    bankHolidays={policies.bankHolidays ?? []}
                    companyHolidays={policies.companyHolidays ?? []}
                    isAdmin={false}
                  />
                </div>
              )}
            </div>

            {loadingLeaves ? (
              <p className="text-gray-400 text-sm">Loading leave requests...</p>
            ) : (
              <div className="overflow-x-auto rounded-2xl border border-gray-200 bg-white shadow-sm">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-gray-50 text-left text-gray-500 uppercase text-xs tracking-wider border-b border-gray-200">
                      <th className="px-4 py-3.5">Employee</th>
                      <th className="px-4 py-3.5">Applied</th>
                      <th className="px-4 py-3.5">Type &amp; Balance</th>
                      <th className="px-4 py-3.5">Dates &amp; Days</th>
                      <th className="px-4 py-3.5">Reason</th>
                      <th className="px-4 py-3.5">Status</th>
                      <th className="px-4 py-3.5">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {filteredLeaves.map((leave) => {
                      const isDeletion = !!leave.deletionRequested;
                      const deletionLabel = leave.deletionStatus === "approved"
                        ? "Deletion Approved"
                        : leave.deletionStatus === "rejected"
                        ? "Deletion Rejected"
                        : leave.deletionStatus === "overlap_wfh"
                        ? "WFH Overlap"
                        : leave.deletionStatus === "overlap_leave"
                        ? "Leave Overlap"
                        : "Deletion Pending";
                      const deletionClass = leave.deletionStatus === "approved"
                        ? "bg-green-100 text-green-700"
                        : leave.deletionStatus === "rejected"
                        ? "bg-red-100 text-red-600"
                        : leave.deletionStatus === "overlap_wfh"
                        ? "bg-blue-100 text-blue-700"
                        : leave.deletionStatus === "overlap_leave"
                        ? "bg-[#FFE5D6] text-[#B83D00]"
                        : "bg-yellow-100 text-yellow-700";
                      const canReviewDeletion = isDeletion && (!leave.deletionStatus || leave.deletionStatus === "pending");
                      const emp = employees.find((e) => e.id === leave.userId);
                      const stats = emp
                        ? calculateEmployeeLeaveStats({
                            employeeName: emp.name,
                            userId: emp.id,
                            userTotalLeaves: emp.totalLeaves,
                            policies,
                            monthlyAttendance,
                            leaveRequests: leaves,
                            targetYear: leave.fromDate
                              ? new Date(leave.fromDate + "T00:00:00").getFullYear()
                              : new Date().getFullYear(),
                          })
                        : null;
                      const leaveDaysList = getLeaveDays(
                        leave.fromDate,
                        leave.toDate,
                        policies?.bankHolidays ?? [],
                        policies?.companyHolidays ?? []
                      );
                      const workingDaysCount = leaveDaysList.filter((d) => d.type === "normal").length;
                      const remForType = stats
                        ? leave.leaveType === "SL"
                          ? stats.slRemaining
                          : leave.leaveType === "CL"
                          ? stats.clRemaining
                          : stats.plRemaining
                        : null;
                      const limitForType = stats
                        ? leave.leaveType === "SL"
                          ? stats.slLimit
                          : leave.leaveType === "CL"
                          ? stats.clLimit
                          : stats.plLimit
                        : null;

                      return (
                        <tr
                          key={leave.id}
                          onClick={() => setSelectedLeaveDetail({ userId: leave.userId, leave })}
                          className={`transition-colors cursor-pointer ${
                            isDeletion ? "bg-red-50/60 hover:bg-red-50" : "hover:bg-[#FFF4EE]/45"
                          }`}
                        >
                          <td className="px-4 py-3.5">
                            <div className="flex items-center gap-2.5 group">
                              <div className="w-8 h-8 rounded-full bg-[#FFE5D6] text-[#B83D00] font-bold text-xs flex items-center justify-center shrink-0">
                                {emp?.name?.[0]?.toUpperCase() || "E"}
                              </div>
                              <div>
                                <div className={`font-semibold text-sm group-hover:text-[#FF5800] transition-colors ${isDeletion ? "text-red-500 line-through" : "text-gray-900"}`}>
                                  {emp?.name ?? "—"}
                                </div>
                                <div className="text-[11px] text-gray-400">
                                  {(emp as any)?.employeeCode ? `Code: ${(emp as any).employeeCode} • ` : ""}
                                  <span className="text-[#FF5800] font-medium">View balance →</span>
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className={`px-4 py-3.5 text-xs whitespace-nowrap ${isDeletion ? "text-red-400 line-through" : "text-gray-600"}`}>
                            {leave.postedOn ?? "—"}
                          </td>
                          <td className="px-4 py-3.5">
                            {leave.leaveType ? (
                              <div className="flex flex-col items-start gap-0.5">
                                <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-bold ${
                                  leave.leaveType === "SL" ? "bg-blue-100 text-blue-700" :
                                  leave.leaveType === "PL" ? "bg-green-100 text-green-700" :
                                  leave.leaveType === "UL" ? "bg-amber-100 text-amber-800" :
                                  "bg-purple-100 text-purple-700"
                                }`}>
                                  {leave.leaveType === "UL" ? "Unpaid (UL)" : leave.leaveType}
                                </span>
                                {leave.leaveType === "UL" ? (
                                  <span className="text-[11px] font-semibold text-amber-700 whitespace-nowrap">
                                    Loss of Pay
                                  </span>
                                ) : stats && remForType !== null && limitForType !== null ? (
                                  <span className={`text-[11px] font-semibold whitespace-nowrap ${
                                    remForType <= 0 ? "text-rose-600" : "text-gray-500"
                                  }`}>
                                    {leave.fromDate && new Date(leave.fromDate + "T00:00:00").getFullYear() < new Date().getFullYear()
                                      ? `${new Date(leave.fromDate + "T00:00:00").getFullYear()} Quota: `
                                      : ""}
                                    {remForType}/{limitForType} left {remForType <= 0 ? "• Over" : ""}
                                  </span>
                                ) : null}
                              </div>
                            ) : <span className="text-gray-400 text-xs">—</span>}
                          </td>
                          <td className="px-4 py-3.5">
                            <div className={`text-xs font-semibold whitespace-nowrap ${isDeletion ? "text-red-400 line-through" : "text-gray-800"}`}>
                              {leave.fromDate} → {leave.toDate}
                            </div>
                            <div className="flex flex-wrap items-center gap-1 mt-1">
                              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                                {workingDaysCount}d
                              </span>
                              {leaveDaysList.map(({ date, label, type }) => (
                                <span
                                  key={date}
                                  title={date}
                                  className={`text-[11px] font-medium ${
                                    isDeletion
                                      ? "text-red-300 line-through"
                                      : type === "bank"
                                      ? "text-red-600"
                                      : type === "company"
                                      ? "text-blue-600"
                                      : "text-gray-500"
                                  }`}
                                >
                                  {label}
                                </span>
                              ))}
                            </div>
                          </td>
                          <td className={`px-4 py-3.5 max-w-xs ${isDeletion ? "text-red-400" : "text-gray-700"}`}>
                            <span className={`block truncate text-xs sm:text-sm ${isDeletion ? "line-through" : ""}`}>{leave.reason}</span>
                            {isDeletion && leave.deleteReason && (
                              <span className="block text-xs text-red-500 font-medium mt-0.5">
                                Del. reason: {leave.deleteReason}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3.5">
                            {isDeletion ? (
                              <span className={`inline-block px-2.5 py-1 rounded-full text-xs font-semibold ${deletionClass}`}>
                                {deletionLabel}
                              </span>
                            ) : (
                              <span
                                className={`inline-block px-2.5 py-1 rounded-full text-xs font-semibold capitalize ${
                                  leave.status === "approved"
                                    ? "bg-emerald-100 text-emerald-700"
                                    : leave.status === "rejected"
                                    ? "bg-rose-100 text-rose-600"
                                    : "bg-amber-100 text-amber-800"
                                }`}
                              >
                                {leave.status}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3.5" onClick={(e) => e.stopPropagation()}>
                            {canReviewDeletion ? (
                              <div className="flex gap-2">
                                <button
                                  onClick={() => confirmDeletion(leave.id!)}
                                  disabled={confirmingDeletion === leave.id || rejectingDeletion === leave.id}
                                  title="Accept deletion"
                                  className="w-7 h-7 flex items-center justify-center rounded-full bg-green-100 hover:bg-green-200 disabled:opacity-50 text-green-600 transition-colors"
                                >
                                  {confirmingDeletion === leave.id ? "…" : (
                                    <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                                    </svg>
                                  )}
                                </button>
                                <button
                                  onClick={() => rejectDeletion(leave.id!)}
                                  disabled={confirmingDeletion === leave.id || rejectingDeletion === leave.id}
                                  title="Reject deletion"
                                  className="w-7 h-7 flex items-center justify-center rounded-full bg-gray-100 hover:bg-gray-200 disabled:opacity-50 text-gray-500 transition-colors"
                                >
                                  {rejectingDeletion === leave.id ? "…" : (
                                    <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                                    </svg>
                                  )}
                                </button>
                              </div>
                            ) : isDeletion ? (
                              <span className="text-xs text-gray-400">—</span>
                            ) : leave.status === "pending" ? (
                              <div className="flex gap-2">
                                <button
                                  onClick={() => updateLeave(leave.id!, leave.userId, "approved")}
                                  disabled={updatingLeave === leave.id}
                                  className="text-xs bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white px-3 py-1.5 rounded-lg font-semibold transition-colors"
                                >
                                  {updatingLeave === leave.id ? "…" : "Approve"}
                                </button>
                                <button
                                  onClick={() => updateLeave(leave.id!, leave.userId, "rejected")}
                                  disabled={updatingLeave === leave.id}
                                  className="text-xs bg-rose-500 hover:bg-rose-600 disabled:opacity-60 text-white px-3 py-1.5 rounded-lg font-semibold transition-colors"
                                >
                                  Reject
                                </button>
                              </div>
                            ) : (
                              <span className="text-xs text-gray-400">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}

                    {filteredLeaves.length === 0 && (
                      <tr>
                        <td
                          colSpan={7}
                          className="px-4 py-10 text-center text-gray-400 text-sm"
                        >
                          {leaveStatusFilter === "all" && !monthFilter && !leaveSearch
                            ? "No leave requests found."
                            : `No ${leaveStatusFilter === "deleted" ? "deletion-requested" : leaveStatusFilter === "all" ? "" : leaveStatusFilter} leave requests${monthFilter ? ` for ${monthFilter}` : ""}.`}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ── Work From Home Tab ────────────────────────────────────────── */}
        {activeTab === "wfh" && (
          <div>
            <div className="flex flex-col gap-4 mb-6">
              {/* Row 1: Title + year filter + month filter */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 flex-wrap">
                <h2 className="text-xl font-semibold text-gray-800">WFH Requests</h2>
                <div className="flex items-center gap-3 flex-wrap">
                  <input
                    type="text"
                    value={wfhSearch}
                    onChange={(e) => setWfhSearch(e.target.value)}
                    placeholder="Search employee or reason..."
                    className="px-3 py-1.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800] w-52"
                  />
                  {availableWfhYears.length > 0 && (
                    <>
                      <label className="text-sm font-medium text-gray-600 whitespace-nowrap">Year:</label>
                      <select
                        value={wfhYearFilter}
                        onChange={(e) => { setWfhYearFilter(e.target.value); setWfhMonthFilter(""); }}
                        className="px-3 py-1.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      >
                        <option value="">All years</option>
                        {availableWfhYears.map((y) => (
                          <option key={y} value={y}>{y}</option>
                        ))}
                      </select>
                    </>
                  )}
                  <label className="text-sm font-medium text-gray-600 whitespace-nowrap">Month:</label>
                  <input
                    type="month"
                    value={wfhMonthFilter}
                    onChange={(e) => { setWfhMonthFilter(e.target.value); setWfhYearFilter(""); }}
                    className="px-3 py-1.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                  />
                  {(wfhMonthFilter || wfhYearFilter) && (
                    <button
                      onClick={() => { setWfhMonthFilter(""); setWfhYearFilter(""); }}
                      className="text-xs text-[#FF5800] hover:text-[#B83D00] underline"
                    >
                      Clear filters
                    </button>
                  )}
                </div>
              </div>

              {/* Row 2: Status filter tabs */}
              <div className="flex gap-1 bg-gray-100 rounded-xl p-1 self-start">
                {(["all", "pending", "approved", "rejected", "deleted"] as const).map((f) => (
                  <button
                    key={f}
                    onClick={() => setWfhStatusFilter(f)}
                    className={`px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors capitalize ${
                      wfhStatusFilter === f
                        ? "bg-white shadow text-gray-800"
                        : "text-gray-500 hover:text-gray-700"
                    }`}
                  >
                    {f === "deleted" ? "Deletion Req." : f.charAt(0).toUpperCase() + f.slice(1)}
                  </button>
                ))}
              </div>

              {/* Row 3: Holiday calendar toggle + bulk delete */}
              <div className="flex items-center gap-4">
                <button
                  onClick={() => setShowWfhCalendar((v) => !v)}
                  className="inline-flex items-center gap-2 text-sm font-medium text-[#FF5800] hover:text-[#B83D00] transition-colors"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                  </svg>
                  {showWfhCalendar ? "Hide Holiday Calendar" : "Show Holiday Calendar"}
                </button>
                {filteredWfh.length > 0 && (
                  <div className="relative">
                    {!showWfhBulkDeleteConfirm ? (
                      <button
                        onClick={() => setShowWfhBulkDeleteConfirm(true)}
                        title={`Delete ${filteredWfh.length} filtered request(s)`}
                        className="inline-flex items-center gap-2 text-sm font-medium text-red-500 hover:text-red-700 transition-colors"
                      >
                        <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                        </svg>
                        Delete filtered ({filteredWfh.length})
                      </button>
                    ) : (
                      <div className="inline-flex items-center gap-2 bg-red-50 border border-red-200 rounded-lg px-3 py-1.5">
                        <span className="text-xs text-red-700 font-medium">Hide {filteredWfh.length} request(s) in admin only?</span>
                        <button
                          onClick={async () => {
                            setWfhBulkDeleting(true);
                            try {
                              const ids = filteredWfh.map((r) => r.id!).filter(Boolean);
                              await fetch("/api/work-from-home", {
                                method: "PATCH",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({ action: "admin_hide", wfhIds: ids }),
                              });
                              fetchWfh();
                              fetchMonthlyAttendance();
                            } finally {
                              setWfhBulkDeleting(false);
                              setShowWfhBulkDeleteConfirm(false);
                            }
                          }}
                          disabled={wfhBulkDeleting}
                          className="text-xs bg-red-500 hover:bg-red-600 disabled:opacity-60 text-white px-2 py-0.5 rounded font-medium transition-colors"
                        >
                          {wfhBulkDeleting ? "Deleting..." : "Yes"}
                        </button>
                        <button
                          onClick={() => setShowWfhBulkDeleteConfirm(false)}
                          disabled={wfhBulkDeleting}
                          className="text-xs text-gray-500 hover:text-gray-700 px-2 py-0.5 rounded font-medium transition-colors"
                        >
                          No
                        </button>
                      </div>
                    )}
                  </div>
                )}
                {showWfhCalendar && policies && (
                  <div className="mt-4 border border-gray-200 rounded-xl p-4 bg-white overflow-hidden">
                    <HolidayCalendar
                      bankHolidays={policies.bankHolidays ?? []}
                      companyHolidays={policies.companyHolidays ?? []}
                      isAdmin={false}
                    />
                  </div>
                )}
              </div>
            </div>

            {loadingWfh ? (
              <p className="text-gray-400 text-sm">Loading WFH requests...</p>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-gray-50 text-left text-gray-500 uppercase text-xs tracking-wider">
                      <th className="px-4 py-3">Employee ID</th>
                      <th className="px-4 py-3">Employee Name</th>
                      <th className="px-4 py-3">Posted On</th>
                      <th className="px-4 py-3">From</th>
                      <th className="px-4 py-3">To</th>
                      <th className="px-4 py-3">Days</th>
                      <th className="px-4 py-3">Reason</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {filteredWfh.map((req) => {
                      const isDeletion = !!req.deletionRequested;
                      const deletionLabel = req.deletionStatus === "approved"
                        ? "Deletion Approved"
                        : req.deletionStatus === "rejected"
                        ? "Deletion Rejected"
                        : req.deletionStatus === "overlap_leave"
                        ? "Leave Overlap"
                        : req.deletionStatus === "overlap_wfh"
                        ? "WFH Overlap"
                        : "Deletion Pending";
                      const deletionClass = req.deletionStatus === "approved"
                        ? "bg-green-100 text-green-700"
                        : req.deletionStatus === "rejected"
                        ? "bg-red-100 text-red-600"
                        : req.deletionStatus === "overlap_leave"
                        ? "bg-[#FFE5D6] text-[#B83D00]"
                        : req.deletionStatus === "overlap_wfh"
                        ? "bg-blue-100 text-blue-700"
                        : "bg-yellow-100 text-yellow-700";
                      const canReviewDeletion = isDeletion && (!req.deletionStatus || req.deletionStatus === "pending");
                      return (
                        <tr
                          key={req.id}
                          className={`transition-colors ${
                            isDeletion ? "bg-red-50" : "hover:bg-gray-50"
                          }`}
                        >
                          <td className={`px-4 py-3 font-mono text-xs ${
                            isDeletion ? "text-red-400 line-through" : "text-gray-500"
                          }`}>
                            {(req.userId ?? '').slice(0, 8)}…
                          </td>
                          <td className={`px-4 py-3 text-sm ${
                            isDeletion ? "text-red-400 line-through" : "text-gray-800"
                          }`}>
                            {employees.find((e) => e.id === req.userId)?.name ?? "—"}
                          </td>
                          <td className={`px-4 py-3 ${isDeletion ? "text-red-400 line-through" : ""}`}>
                            {req.postedOn ?? "—"}
                          </td>
                          <td className={`px-4 py-3 ${isDeletion ? "text-red-400 line-through" : ""}`}>
                            {req.fromDate}
                          </td>
                          <td className={`px-4 py-3 ${isDeletion ? "text-red-400 line-through" : ""}`}>
                            {req.toDate}
                          </td>
                          <td className="px-4 py-3">
                            {(() => {
                              const days = getLeaveDays(
                                req.fromDate,
                                req.toDate,
                                policies?.bankHolidays ?? [],
                                policies?.companyHolidays ?? []
                              );
                              const workingDays = days.filter((d) => d.type === "normal");
                              return (
                                <div className="flex flex-wrap gap-1">
                                  <span className={`text-xs font-semibold ${isDeletion ? "text-red-300 line-through" : "text-gray-900"}`}>
                                    {workingDays.length}d
                                  </span>
                                  {workingDays.map(({ date, label }) => (
                                    <span
                                      key={date}
                                      title={date}
                                      className={`text-xs font-semibold ${
                                        isDeletion ? "text-red-300 line-through" : "text-gray-700"
                                      }`}
                                    >
                                      {label}
                                    </span>
                                  ))}
                                </div>
                              );
                            })()}
                          </td>
                          <td className={`px-4 py-3 max-w-xs ${isDeletion ? "text-red-400" : ""}`}>
                            <span className={`block truncate ${isDeletion ? "line-through" : ""}`}>{req.reason}</span>
                            {isDeletion && req.deleteReason && (
                              <span className="block text-xs text-red-500 font-medium mt-0.5">
                                Del. reason: {req.deleteReason}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            {isDeletion ? (
                              <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-medium ${deletionClass}`}>
                                {deletionLabel}
                              </span>
                            ) : (
                              <span
                                className={`inline-block px-2 py-0.5 rounded-full text-xs font-medium ${
                                  req.status === "approved"
                                    ? "bg-green-100 text-green-700"
                                    : req.status === "rejected"
                                    ? "bg-red-100 text-red-600"
                                    : "bg-yellow-100 text-yellow-700"
                                }`}
                              >
                                {req.status}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            {canReviewDeletion ? (
                              <div className="flex gap-2">
                                <button
                                  onClick={() => confirmWfhDeletion(req.id!)}
                                  disabled={confirmingWfhDeletion === req.id || rejectingWfhDeletion === req.id}
                                  title="Accept deletion"
                                  className="w-7 h-7 flex items-center justify-center rounded-full bg-green-100 hover:bg-green-200 disabled:opacity-50 text-green-600 transition-colors"
                                >
                                  {confirmingWfhDeletion === req.id ? (
                                    <span className="text-xs">…</span>
                                  ) : (
                                    <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                                    </svg>
                                  )}
                                </button>
                                <button
                                  onClick={() => rejectWfhDeletion(req.id!)}
                                  disabled={confirmingWfhDeletion === req.id || rejectingWfhDeletion === req.id}
                                  title="Reject deletion"
                                  className="w-7 h-7 flex items-center justify-center rounded-full bg-gray-100 hover:bg-gray-200 disabled:opacity-50 text-gray-500 transition-colors"
                                >
                                  {rejectingWfhDeletion === req.id ? (
                                    <span className="text-xs">…</span>
                                  ) : (
                                    <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                                    </svg>
                                  )}
                                </button>
                              </div>
                            ) : isDeletion ? (
                              <span className="text-xs text-gray-400">—</span>
                            ) : req.status === "pending" ? (
                              <div className="flex gap-2">
                                <button
                                  onClick={() => updateWfh(req.id!, req.userId, "approved")}
                                  disabled={updatingWfh === req.id}
                                  className="text-xs bg-green-500 hover:bg-green-600 disabled:opacity-60 text-white px-3 py-1 rounded-lg transition-colors"
                                >
                                  Approve
                                </button>
                                <button
                                  onClick={() => updateWfh(req.id!, req.userId, "rejected")}
                                  disabled={updatingWfh === req.id}
                                  className="text-xs bg-red-400 hover:bg-red-500 disabled:opacity-60 text-white px-3 py-1 rounded-lg transition-colors"
                                >
                                  Reject
                                </button>
                              </div>
                            ) : (
                              <span className="text-xs text-gray-400">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}

                    {filteredWfh.length === 0 && (
                      <tr>
                        <td
                          colSpan={9}
                          className="px-4 py-8 text-center text-gray-400 text-sm"
                        >
                          {wfhStatusFilter === "all" && !wfhMonthFilter
                            ? "No WFH requests found."
                            : `No ${wfhStatusFilter === "deleted" ? "deletion-requested" : wfhStatusFilter === "all" ? "" : wfhStatusFilter} requests${wfhMonthFilter ? ` for ${wfhMonthFilter}` : ""}.`}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ── Resignations Tab ──────────────────────────────────────────────── */}
        {activeTab === "resignations" && (() => {
          const effResQuery = resignationSearch.trim() || globalSearch.trim();
          const counts = {
            all: resignations.length,
            pending: resignations.filter((r) => r.status === "pending").length,
            discussion: resignations.filter((r) => r.status === "discussion").length,
            approved: resignations.filter((r) => r.status === "approved").length,
            rejected: resignations.filter((r) => r.status === "rejected").length,
            withdrawn: resignations.filter((r) => r.status === "withdrawn").length,
          };
          const statusFiltered = resignations.filter((r) =>
            resignationStatusFilter === "all" ? true : r.status === resignationStatusFilter
          );
          const filteredResignations = sortAndFilterBySearch(
            statusFiltered,
            effResQuery,
            (r) => r.userName || employees.find((e) => e.id === r.userId)?.name || "",
            (r) => [r.reason, r.details, r.userEmail, r.employeeCode, r.status]
          );

          const openResignationAction = (
            req: ResignationRequest,
            action: "discussion" | "approved" | "rejected"
          ) => {
            const defaults = computeDefaultResignationTransition(new Date(), "after_next_month");
            setResignationActionTarget({
              req,
              action,
              discussionCallAt: req.discussionCallAt || "",
              discussionNote: req.discussionNote || "",
              adminNote: req.adminNote || "",
              exEmployeeEffectiveDate: req.exEmployeeEffectiveDate || defaults.exEmployeeEffectiveDate,
              lastWorkingDate: req.lastWorkingDate || defaults.lastWorkingDate,
              confirmText: "",
              otpStep: "form",
              otpCode: "",
              otpNotice: null,
            });
          };

          const sendResignationApprovalOtp = async () => {
            if (!resignationActionTarget || resignationActionTarget.action !== "approved") return;
            if (resignationActionTarget.confirmText.trim().toUpperCase() !== "APPROVE") {
              setResignationActionTarget({
                ...resignationActionTarget,
                otpNotice: {
                  type: "error",
                  text: 'Danger Zone guard: type "APPROVE" to send your verification OTP.',
                },
              });
              return;
            }
            setSavingResignationAction(true);
            setResignationActionTarget({ ...resignationActionTarget, otpNotice: null });
            try {
              const res = await fetch("/api/resignations", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  resignationId: resignationActionTarget.req.id,
                  action: "send_approve_otp",
                  confirmText: resignationActionTarget.confirmText.trim(),
                  exEmployeeEffectiveDate: resignationActionTarget.exEmployeeEffectiveDate,
                  lastWorkingDate: resignationActionTarget.lastWorkingDate,
                }),
              });
              const data = (await res.json().catch(() => ({}))) as {
                error?: string;
                message?: string;
              };
              if (!res.ok) {
                setResignationActionTarget((prev) =>
                  prev
                    ? {
                        ...prev,
                        otpNotice: {
                          type: "error",
                          text: data.error || "Could not send approval OTP.",
                        },
                      }
                    : null
                );
                return;
              }
              setResignationActionTarget((prev) =>
                prev
                  ? {
                      ...prev,
                      otpStep: "verify",
                      otpCode: "",
                      otpNotice: {
                        type: "success",
                        text: data.message || "6-digit approval OTP sent to your admin email.",
                      },
                    }
                  : null
              );
            } catch {
              setResignationActionTarget((prev) =>
                prev
                  ? {
                      ...prev,
                      otpNotice: {
                        type: "error",
                        text: "Network error sending approval OTP.",
                      },
                    }
                  : null
              );
            } finally {
              setSavingResignationAction(false);
            }
          };

          const submitResignationAction = async () => {
            if (!resignationActionTarget) return;
            if (resignationActionTarget.action === "approved") {
              if (resignationActionTarget.otpStep !== "verify") {
                await sendResignationApprovalOtp();
                return;
              }
              if (resignationActionTarget.confirmText.trim().toUpperCase() !== "APPROVE") {
                setResignationActionTarget({
                  ...resignationActionTarget,
                  otpNotice: { type: "error", text: 'Please type "APPROVE" to confirm.' },
                });
                return;
              }
              if (!resignationActionTarget.otpCode.trim()) {
                setResignationActionTarget({
                  ...resignationActionTarget,
                  otpNotice: { type: "error", text: "Please enter the 6-digit approval OTP." },
                });
                return;
              }
            }
            setSavingResignationAction(true);
            setResignationNotice(null);
            try {
              const res = await fetch("/api/resignations", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  resignationId: resignationActionTarget.req.id,
                  action: resignationActionTarget.action,
                  discussionCallAt: resignationActionTarget.discussionCallAt,
                  discussionNote: resignationActionTarget.discussionNote,
                  adminNote: resignationActionTarget.adminNote,
                  exEmployeeEffectiveDate: resignationActionTarget.exEmployeeEffectiveDate,
                  lastWorkingDate: resignationActionTarget.lastWorkingDate,
                  confirmText: resignationActionTarget.confirmText.trim(),
                  otpCode: resignationActionTarget.otpCode.trim(),
                }),
              });
              const data = (await res.json().catch(() => ({}))) as {
                error?: string;
                emailSent?: boolean;
                emailError?: string;
                message?: string;
              };
              if (!res.ok) {
                if (resignationActionTarget.action === "approved") {
                  setResignationActionTarget((prev) =>
                    prev
                      ? {
                          ...prev,
                          otpNotice: {
                            type: "error",
                            text: data.error || "Verification or approval failed.",
                          },
                        }
                      : null
                  );
                } else {
                  setResignationNotice({
                    type: "error",
                    text: data.error || "Failed to update resignation status.",
                  });
                }
                return;
              }
              setResignationNotice({
                type: "success",
                text: `${data.message || "Resignation updated."} ${
                  data.emailSent
                    ? "Notification email sent to employee."
                    : data.emailError
                    ? `(Email note: ${data.emailError})`
                    : ""
                }`.trim(),
              });
              setResignationActionTarget(null);
              await Promise.all([fetchResignations(), fetchEmployees()]);
            } catch {
              setResignationNotice({
                type: "error",
                text: "Network error updating resignation status.",
              });
            } finally {
              setSavingResignationAction(false);
            }
          };

          return (
            <div className="space-y-6 animate-enter">
              {resignationNotice && (
                <div
                  className={`flex items-center gap-3 rounded-xl px-5 py-3.5 border ${
                    resignationNotice.type === "success"
                      ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                      : "bg-rose-50 border-rose-200 text-rose-800"
                  }`}
                >
                  <span className="font-bold text-base">
                    {resignationNotice.type === "success" ? "✓" : "!"}
                  </span>
                  <p className="flex-1 text-sm font-medium">{resignationNotice.text}</p>
                  <button
                    onClick={() => setResignationNotice(null)}
                    className="text-xs font-bold opacity-60 hover:opacity-100"
                  >
                    ✕
                  </button>
                </div>
              )}

              {/* KPI Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                {[
                  { id: "pending" as const, label: "Pending Review", count: counts.pending, tone: "border-amber-400 bg-amber-50/70", text: "text-amber-600" },
                  { id: "discussion" as const, label: "Discussion / Call", count: counts.discussion, tone: "border-blue-400 bg-blue-50/70", text: "text-blue-600" },
                  { id: "approved" as const, label: "Approved", count: counts.approved, tone: "border-emerald-400 bg-emerald-50/60", text: "text-emerald-700" },
                  { id: "rejected" as const, label: "Rejected", count: counts.rejected, tone: "border-slate-400 bg-slate-50", text: "text-slate-700" },
                ].map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setResignationStatusFilter(c.id)}
                    className={`hris-card text-left p-4 transition-all border-2 ${
                      resignationStatusFilter === c.id ? c.tone : "border-transparent hover:border-slate-200"
                    }`}
                  >
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      {c.label}
                    </div>
                    <div className={`text-2xl font-extrabold mt-1 ${c.text}`}>{c.count}</div>
                  </button>
                ))}
              </div>

              {/* Header + Filters */}
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold text-[#121214]">Resignation Requests</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Schedule a retention/exit discussion call, approve (moves to Ex-Employees automatically after next month), or reject. Employees receive email alerts on every step.
                  </p>
                </div>
                <div className="flex items-center gap-2.5 flex-wrap">
                  <input
                    type="text"
                    value={resignationSearch}
                    onChange={(e) => setResignationSearch(e.target.value)}
                    placeholder="Search employee or reason..."
                    className="px-3 py-1.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800] w-56"
                  />
                  <div className="flex flex-wrap gap-1 bg-gray-100 rounded-xl p-1">
                    {(["all", "pending", "discussion", "approved", "rejected", "withdrawn"] as const).map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setResignationStatusFilter(st)}
                        className={`px-2.5 py-1 rounded-lg text-xs font-semibold capitalize transition-colors ${
                          resignationStatusFilter === st
                            ? "bg-white shadow text-[#121214]"
                            : "text-gray-500 hover:text-gray-800"
                        }`}
                      >
                        {st} ({counts[st]})
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {loadingResignations ? (
                <div className="hris-card p-8 text-center text-sm text-gray-400">Loading resignations...</div>
              ) : filteredResignations.length === 0 ? (
                <div className="hris-card p-8 text-center text-sm text-gray-400">
                  No resignation requests match the selected filter.
                </div>
              ) : (
                <div className="space-y-4">
                  {filteredResignations.map((req) => {
                    const empObj = employees.find((e) => e.id === req.userId);
                    const empName = empObj?.name || req.userName || "Employee";
                    const canAct = req.status === "pending" || req.status === "discussion";
                    return (
                      <div key={req.id} className="hris-card p-5 space-y-3">
                        <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
                          <div className="space-y-1.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-base font-bold text-[#121214]">{empName}</span>
                              <span className="text-xs font-mono text-slate-400">
                                ({empObj?.employeeCode || empObj?.empCode || req.employeeCode || "—"})
                              </span>
                              <span
                                className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase ${
                                  req.status === "approved"
                                    ? "bg-emerald-100 text-emerald-700"
                                    : req.status === "discussion"
                                    ? "bg-blue-100 text-blue-700"
                                    : req.status === "rejected"
                                    ? "bg-rose-100 text-rose-700"
                                    : req.status === "withdrawn"
                                    ? "bg-slate-100 text-slate-600"
                                    : "bg-amber-100 text-amber-700"
                                }`}
                              >
                                {req.status === "discussion" ? "Discussion / Call" : req.status}
                              </span>
                              {req.autoMovedToExEmployee && (
                                <span className="px-2 py-0.5 rounded-full bg-slate-800 text-white text-[10px] font-bold">
                                  Moved to Ex-Employees
                                </span>
                              )}
                            </div>

                            <div className="text-xs text-slate-500">
                              Submitted: <strong>{formatResignationDateDisplay(req.submittedOn)}</strong>
                              {req.requestedLastWorkingDate
                                ? ` • Employee Preferred Last Day: ${formatResignationDateDisplay(req.requestedLastWorkingDate)}`
                                : ""}
                            </div>

                            <div className="text-sm font-bold text-[#121214]">
                              Subject: {req.subject || `Formal Resignation — ${empName}`}
                            </div>
                            <div className="text-xs font-semibold text-rose-800">
                              Reason: {req.reason}
                            </div>
                            {req.details && (
                              <div className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 whitespace-pre-line">
                                {req.details}
                              </div>
                            )}
                            {req.adminEmailSent && (
                              <div className="text-[11px] text-emerald-700 font-semibold">
                                ✓ Formal Email Sent Successfully to Admin{req.employeeCopySent ? " & Copy Delivered to Employee" : ""}
                              </div>
                            )}

                            {req.discussionNote && (
                              <div className="text-xs text-blue-900 bg-blue-50 border border-blue-100 rounded-xl px-3 py-2">
                                <strong>Discussion / Call:</strong>{" "}
                                {req.discussionCallAt ? `[${req.discussionCallAt}] ` : ""}
                                {req.discussionNote}
                              </div>
                            )}

                            {req.status === "approved" && (
                              <div className="text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2">
                                <strong>Approved Schedule:</strong> Last Working Date:{" "}
                                <strong>{formatResignationDateDisplay(req.lastWorkingDate)}</strong> • Auto Ex-Employee Move:{" "}
                                <strong>{formatResignationDateDisplay(req.exEmployeeEffectiveDate)}</strong>
                                {req.adminNote ? ` • Note: ${req.adminNote}` : ""}
                              </div>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            {canAct && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openResignationAction(req, "discussion")}
                                  className="px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-600 text-blue-700 hover:text-white border border-blue-200 text-xs font-bold transition-colors"
                                >
                                  Discussion / Call
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openResignationAction(req, "approved")}
                                  className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors"
                                >
                                  Approve
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openResignationAction(req, "rejected")}
                                  className="px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-600 text-rose-700 hover:text-white border border-rose-200 text-xs font-bold transition-colors"
                                >
                                  Reject
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Resignation Action Modal */}
              {resignationActionTarget && (
                <div
                  className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
                  onClick={() => !savingResignationAction && setResignationActionTarget(null)}
                >
                  <div
                    className="bg-white rounded-3xl shadow-2xl w-full max-w-lg overflow-hidden animate-modal"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="bg-[#121214] px-6 py-4 flex items-center justify-between text-white">
                      <div>
                        <h3 className="font-bold text-base">
                          {resignationActionTarget.action === "discussion"
                            ? "Schedule Discussion / Call"
                            : resignationActionTarget.action === "approved"
                            ? "Approve Resignation"
                            : "Reject / Retain Employee"}
                        </h3>
                        <p className="text-xs text-slate-300">
                          {resignationActionTarget.req.userName || "Employee"} • {resignationActionTarget.req.reason}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => !savingResignationAction && setResignationActionTarget(null)}
                        className="text-white/70 hover:text-white"
                      >
                        ✕
                      </button>
                    </div>

                    <div className="p-6 space-y-4">
                      {resignationActionTarget.action === "discussion" && (
                        <>
                          <div>
                            <label className="block text-xs font-bold text-gray-700 mb-1">
                              Call / Meeting Date &amp; Time (optional)
                            </label>
                            <input
                              type="text"
                              placeholder="e.g. Tomorrow at 4:00 PM IST / Google Meet"
                              value={resignationActionTarget.discussionCallAt}
                              onChange={(e) =>
                                setResignationActionTarget({
                                  ...resignationActionTarget,
                                  discussionCallAt: e.target.value,
                                })
                              }
                              className="w-full px-3.5 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-gray-700 mb-1">
                              Discussion Message to Employee
                            </label>
                            <textarea
                              rows={3}
                              placeholder="Let's connect for a retention/exit discussion call..."
                              value={resignationActionTarget.discussionNote}
                              onChange={(e) =>
                                setResignationActionTarget({
                                  ...resignationActionTarget,
                                  discussionNote: e.target.value,
                                })
                              }
                              className="w-full px-3.5 py-2 border border-gray-200 rounded-xl text-sm resize-none focus:outline-none focus:ring-2 focus:ring-blue-500"
                            />
                          </div>
                        </>
                      )}

                      {resignationActionTarget.action === "approved" && (
                        <>
                          <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3 text-xs text-emerald-900">
                            Employee stays <strong>Active</strong> through their Last Working Date, then moves automatically to <strong>Ex-Employees</strong> on the transition date below (and receives an email update).
                          </div>

                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                const d = computeDefaultResignationTransition(new Date(), "after_next_month");
                                setResignationActionTarget({
                                  ...resignationActionTarget,
                                  lastWorkingDate: d.lastWorkingDate,
                                  exEmployeeEffectiveDate: d.exEmployeeEffectiveDate,
                                });
                              }}
                              className="px-3 py-1 rounded-lg bg-[#FFF4EE] border border-[#FFAC80] text-[#B83D00] text-xs font-bold"
                            >
                              After Next Month (Default)
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const d = computeDefaultResignationTransition(new Date(), "next_month");
                                setResignationActionTarget({
                                  ...resignationActionTarget,
                                  lastWorkingDate: d.lastWorkingDate,
                                  exEmployeeEffectiveDate: d.exEmployeeEffectiveDate,
                                });
                              }}
                              className="px-3 py-1 rounded-lg bg-slate-100 border border-slate-200 text-slate-700 text-xs font-semibold"
                            >
                              Start of Next Month
                            </button>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                              <label className="block text-xs font-bold text-gray-700 mb-1">
                                Last Working Date
                              </label>
                              <input
                                type="date"
                                value={resignationActionTarget.lastWorkingDate}
                                onChange={(e) =>
                                  setResignationActionTarget({
                                    ...resignationActionTarget,
                                    lastWorkingDate: e.target.value,
                                  })
                                }
                                className="w-full px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                              />
                            </div>
                            <div>
                              <label className="block text-xs font-bold text-gray-700 mb-1">
                                Auto Ex-Employee Date
                              </label>
                              <input
                                type="date"
                                value={resignationActionTarget.exEmployeeEffectiveDate}
                                onChange={(e) => {
                                  const nextEff = e.target.value;
                                  setResignationActionTarget({
                                    ...resignationActionTarget,
                                    exEmployeeEffectiveDate: nextEff,
                                    lastWorkingDate: nextEff ? previousDayYmd(nextEff) : resignationActionTarget.lastWorkingDate,
                                  });
                                }}
                                className="w-full px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                              />
                            </div>
                          </div>

                          <div>
                            <label className="block text-xs font-bold text-gray-700 mb-1">
                              Approval Remarks (optional)
                            </label>
                            <textarea
                              rows={2}
                              value={resignationActionTarget.adminNote}
                              onChange={(e) =>
                                setResignationActionTarget({
                                  ...resignationActionTarget,
                                  adminNote: e.target.value,
                                })
                              }
                              placeholder="Handover instructions / appreciation note..."
                              className="w-full px-3.5 py-2 border border-gray-200 rounded-xl text-sm resize-none focus:outline-none focus:ring-2 focus:ring-emerald-500"
                            />
                          </div>

                          {/* Danger Zone OTP Guard for Resignation Acceptance */}
                          <div className="rounded-2xl border-2 border-rose-200 bg-rose-50/70 p-4 space-y-3">
                            <div className="text-xs text-rose-900">
                              <strong className="text-rose-700 uppercase tracking-wider">⚠ Danger Zone Verification</strong>
                              <p className="mt-0.5 text-rose-800/90">
                                Approving schedules automatic Ex-Employee offboarding. Type{" "}
                                <span className="font-mono bg-rose-100 px-1.5 py-0.5 rounded font-bold">APPROVE</span>{" "}
                                and verify with your 6-digit email OTP.
                              </p>
                            </div>
                            <input
                              type="text"
                              disabled={resignationActionTarget.otpStep === "verify"}
                              placeholder="APPROVE"
                              value={resignationActionTarget.confirmText}
                              onChange={(e) =>
                                setResignationActionTarget({
                                  ...resignationActionTarget,
                                  confirmText: e.target.value,
                                })
                              }
                              className="w-full px-3.5 py-2 border border-rose-200 bg-white rounded-xl text-sm font-mono uppercase disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-rose-500"
                            />
                            {resignationActionTarget.otpNotice && (
                              <div
                                className={`rounded-xl px-3 py-2 text-xs font-medium ${
                                  resignationActionTarget.otpNotice.type === "success"
                                    ? "bg-emerald-50 border border-emerald-200 text-emerald-800"
                                    : "bg-rose-100 border border-rose-300 text-rose-800"
                                }`}
                              >
                                {resignationActionTarget.otpNotice.text}
                              </div>
                            )}
                            {resignationActionTarget.otpStep === "verify" && (
                              <div className="space-y-2">
                                <label className="block text-xs font-bold text-rose-800">
                                  Enter 6-Digit Approval OTP
                                </label>
                                <div className="flex items-center gap-2">
                                  <input
                                    type="text"
                                    maxLength={6}
                                    placeholder="6-digit OTP"
                                    value={resignationActionTarget.otpCode}
                                    onChange={(e) =>
                                      setResignationActionTarget({
                                        ...resignationActionTarget,
                                        otpCode: e.target.value,
                                      })
                                    }
                                    className="flex-1 px-3.5 py-2 border border-rose-300 bg-white rounded-xl text-sm font-mono tracking-widest focus:outline-none focus:ring-2 focus:ring-rose-500"
                                  />
                                  <button
                                    type="button"
                                    disabled={savingResignationAction}
                                    onClick={sendResignationApprovalOtp}
                                    className="px-3 py-2 rounded-xl bg-white border border-rose-200 hover:bg-rose-50 text-xs font-semibold text-rose-700"
                                  >
                                    Resend
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        </>
                      )}

                      {resignationActionTarget.action === "rejected" && (
                        <div>
                          <label className="block text-xs font-bold text-gray-700 mb-1">
                            Rejection / Retention Remarks
                          </label>
                          <textarea
                            rows={3}
                            value={resignationActionTarget.adminNote}
                            onChange={(e) =>
                              setResignationActionTarget({
                                ...resignationActionTarget,
                                adminNote: e.target.value,
                              })
                            }
                            placeholder="Explain why resignation was declined or retention summary..."
                            className="w-full px-3.5 py-2 border border-gray-200 rounded-xl text-sm resize-none focus:outline-none focus:ring-2 focus:ring-rose-500"
                          />
                        </div>
                      )}

                      <div className="flex gap-3 pt-2">
                        <button
                          type="button"
                          disabled={savingResignationAction}
                          onClick={() => setResignationActionTarget(null)}
                          className="flex-1 px-4 py-2.5 rounded-xl border border-gray-200 text-gray-700 text-sm font-bold hover:bg-gray-50"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={
                            savingResignationAction ||
                            (resignationActionTarget.action === "approved" &&
                              (resignationActionTarget.confirmText.trim().toUpperCase() !== "APPROVE" ||
                                (resignationActionTarget.otpStep === "verify" &&
                                  !resignationActionTarget.otpCode.trim())))
                          }
                          onClick={submitResignationAction}
                          className={`flex-1 px-4 py-2.5 rounded-xl text-white text-sm font-bold transition-colors disabled:opacity-50 ${
                            resignationActionTarget.action === "approved"
                              ? "bg-rose-600 hover:bg-rose-700"
                              : resignationActionTarget.action === "rejected"
                              ? "bg-rose-600 hover:bg-rose-700"
                              : "bg-blue-600 hover:bg-blue-700"
                          }`}
                        >
                          {savingResignationAction
                            ? resignationActionTarget.action === "approved" && resignationActionTarget.otpStep === "form"
                              ? "Sending OTP..."
                              : "Verifying & Saving..."
                            : resignationActionTarget.action === "discussion"
                            ? "Send Discussion Update"
                            : resignationActionTarget.action === "approved"
                            ? resignationActionTarget.otpStep === "form"
                              ? "Send Approval OTP"
                              : "Verify OTP & Approve"
                            : "Reject Resignation"}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })()}

        {/* ── Policies Tab ──────────────────────────────────────────────────── */}
        {activeTab === "policies" && (
          <div>
            <h2 className="text-2xl sm:text-3xl lg:text-4xl font-bold text-gray-800 mb-6 sm:mb-8 lg:mb-10">
              Company Holidays & Policies
            </h2>

            {loadingPolicies ? (
              <p className="text-gray-400 text-sm sm:text-base">Loading policies...</p>
            ) : policies ? (
              <div className="space-y-6">
                {/* ── Leave limits ─────────────────────────────────────── */}
                <div className="bg-white rounded-xl border border-gray-200 p-6">
                  <h3 className="text-base font-semibold text-gray-800 mb-1">Leave Limits</h3>
                  <p className="text-xs text-gray-500 mb-4">
                    Configure annual and per-type leave limits. These are enforced when employees apply for leave.
                  </p>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-gray-600 mb-1">Annual</label>
                      <input
                        type="number"
                        min={0}
                        value={annualLeavesDraft}
                        onChange={(e) => setAnnualLeavesDraft(Number(e.target.value))}
                        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-gray-600 mb-1">SL</label>
                      <input
                        type="number"
                        min={0}
                        value={sickLeavesDraft}
                        onChange={(e) => setSickLeavesDraft(Number(e.target.value))}
                        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-gray-600 mb-1">CL</label>
                      <input
                        type="number"
                        min={0}
                        value={casualLeavesDraft}
                        onChange={(e) => setCasualLeavesDraft(Number(e.target.value))}
                        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-gray-600 mb-1">PL</label>
                      <input
                        type="number"
                        min={0}
                        value={paidLeavesDraft}
                        onChange={(e) => setPaidLeavesDraft(Number(e.target.value))}
                        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>
                  </div>
                  <div className="mt-4 flex items-center gap-3">
                    <button
                      disabled={savingLeaveLimits}
                      onClick={async () => {
                        setSavingLeaveLimits(true);
                        await savePolicies({
                          ...policies,
                          annualLeaves: annualLeavesDraft,
                          sickLeaves: sickLeavesDraft,
                          casualLeaves: casualLeavesDraft,
                          paidLeaves: paidLeavesDraft,
                        });
                        setSavingLeaveLimits(false);
                      }}
                      className="px-4 py-2 bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-60 text-white text-sm font-semibold rounded-lg transition-colors"
                    >
                      {savingLeaveLimits ? "Saving..." : "Save"}
                    </button>
                    {typeof policies.annualLeaves === "number" && (
                      <span className="text-xs text-gray-400">Current annual: <strong className="text-gray-600">{policies.annualLeaves}</strong></span>
                    )}
                  </div>
                </div>

                {/* ── Payroll Rates Configuration ─────────────────────────── */}
                <div className="bg-white rounded-2xl border border-gray-200 p-6 shadow-sm">
                  <h3 className="text-base font-semibold text-gray-800 mb-1">Payroll Rates (%)</h3>
                  <p className="text-xs text-gray-500 mb-4">
                    Configure default payroll percentages stored in organization policies.
                  </p>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-gray-600 mb-1">HRA (%)</label>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step={0.5}
                        value={hraRateDraft}
                        onChange={(e) => setHraRateDraft(Number(e.target.value))}
                        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-gray-600 mb-1">DA (%)</label>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step={0.5}
                        value={daRateDraft}
                        onChange={(e) => setDaRateDraft(Number(e.target.value))}
                        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-gray-600 mb-1">Allowance (%)</label>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step={0.5}
                        value={allowanceRateDraft}
                        onChange={(e) => setAllowanceRateDraft(Number(e.target.value))}
                        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-gray-600 mb-1">PF (%)</label>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step={0.5}
                        value={pfRateDraft}
                        onChange={(e) => setPfRateDraft(Number(e.target.value))}
                        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-gray-600 mb-1">Tax (%)</label>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step={0.5}
                        value={taxRateDraft}
                        onChange={(e) => setTaxRateDraft(Number(e.target.value))}
                        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>
                  </div>
                  <div className="mt-4">
                    <button
                      disabled={savingPayrollConfig}
                      onClick={async () => {
                        setSavingPayrollConfig(true);
                        await savePolicies({
                          ...policies,
                          hraRate: clampPercent(hraRateDraft) / 100,
                          daRate: clampPercent(daRateDraft) / 100,
                          allowanceRate: clampPercent(allowanceRateDraft) / 100,
                          pfRate: clampPercent(pfRateDraft) / 100,
                          taxRate: clampPercent(taxRateDraft) / 100,
                        });
                        setSavingPayrollConfig(false);
                      }}
                      className="px-4 py-2 bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-60 text-white text-sm font-semibold rounded-lg transition-colors"
                    >
                      {savingPayrollConfig ? "Saving..." : "Save Payroll Rates"}
                    </button>
                  </div>
                </div>

                {/* ── Holiday calendar ──────────────────────────────────────── */}
                {holidayStatusMsg && (
                  <div
                    className={`rounded-xl px-4 py-3 text-sm font-medium border ${
                      holidayStatusMsg.type === "success"
                        ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                        : "bg-rose-50 border-rose-200 text-rose-700"
                    }`}
                  >
                    {holidayStatusMsg.text}
                  </div>
                )}

                <HolidayCalendar
                  bankHolidays={policies.bankHolidays || []}
                  companyHolidays={policies.companyHolidays || []}
                  companyHolidayTitles={policies.companyHolidayTitles || {}}
                  isAdmin={true}
                  onRequestToggleCompanyHoliday={(dateStr, currentlyHoliday) => {
                    setHolidayStatusMsg(null);
                    setHolidayConfirmTarget({
                      dateStr,
                      action: currentlyHoliday ? "canceled" : "declared",
                      title: currentlyHoliday
                        ? ""
                        : policies.companyHolidayTitles?.[dateStr] || "",
                    });
                  }}
                />

                {/* Daily Tomorrow-Holiday Reminder Automation Card */}
                <div className="bg-white rounded-2xl border border-gray-200 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-lg">🎉</span>
                      <h3 className="text-sm font-bold text-gray-800">
                        Automatic &ldquo;Tomorrow is Holiday&rdquo; Reminder Emails
                      </h3>
                    </div>
                    <p className="text-xs text-gray-500 mt-1">
                      Automatically checks every day at <strong>5:00 PM IST</strong> (`0 17 * * *`) — if tomorrow is a Company or Bank Holiday, everybody receives a festive holiday reminder email.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={testingTomorrowReminder}
                    onClick={async () => {
                      setTestingTomorrowReminder(true);
                      setHolidayStatusMsg(null);
                      try {
                        const res = await fetch("/api/cron/holiday-reminder", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ force: true }),
                        });
                        const data = await res.json().catch(() => ({}));
                        setHolidayStatusMsg({
                          type: res.ok ? "success" : "error",
                          text: data.message || data.error || "Holiday reminder check complete.",
                        });
                      } catch {
                        setHolidayStatusMsg({
                          type: "error",
                          text: "Failed to run tomorrow holiday reminder check.",
                        });
                      } finally {
                        setTestingTomorrowReminder(false);
                      }
                    }}
                    className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-bold whitespace-nowrap transition-colors"
                  >
                    {testingTomorrowReminder
                      ? "Checking..."
                      : "Check & Send Tomorrow Reminder"}
                  </button>
                </div>

                {savingPolicies && (
                  <div className="p-4 bg-blue-50 border border-blue-200 rounded-lg">
                    <p className="text-sm text-blue-700">Saving policies...</p>
                  </div>
                )}
              </div>
            ) : (
              <p className="text-gray-400 text-sm">Failed to load policies.</p>
            )}
          </div>
        )}

        {/* ── Logs Tab ────────────────────────────────────────────────────── */}
        {activeTab === "logs" && (() => {
          const effectiveLogsQuery = logsSearch.trim() || globalSearch.trim();
          const filteredLogs = sortAndFilterBySearch(
            attendanceLogs,
            effectiveLogsQuery,
            (log) => log.employeeName ?? "",
            (log) => [log.employeeCode, log.editorName, log.monthLabel, log.date]
          );

          // Grouping logs by exact timestamp + editor + employee
          const groupedLogs: Array<{
            groupId: string;
            createdAt: string;
            editorName: string;
            employeeName: string;
            employeeCode: string;
            monthLabel: string;
            items: AttendanceLog[];
          }> = [];

          filteredLogs.forEach((log) => {
            const gid = `${log.createdAt}-${log.editorName}-${log.employeeCode}-${log.monthLabel}`;
            const existing = groupedLogs.find((g) => g.groupId === gid);
            if (existing) {
              existing.items.push(log);
            } else {
              groupedLogs.push({
                groupId: gid,
                createdAt: log.createdAt,
                editorName: log.editorName,
                employeeName: log.employeeName,
                employeeCode: log.employeeCode,
                monthLabel: log.monthLabel,
                items: [log],
              });
            }
          });

          const totalPages = Math.max(1, Math.ceil(groupedLogs.length / LOGS_PER_PAGE));
          const paginatedGroups = groupedLogs.slice(
            (logsPage - 1) * LOGS_PER_PAGE,
            logsPage * LOGS_PER_PAGE
          );

          const toggleGroup = (gid: string) => {
            setExpandedLogGroups((prev) => {
              const next = new Set(prev);
              if (next.has(gid)) next.delete(gid);
              else next.add(gid);
              return next;
            });
          };

          return (
            <div>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5">
                <div className="flex items-center gap-4">
                  <h2 className="text-xl font-semibold text-gray-800">Audit Logs</h2>
                  <span className="text-xs font-medium text-gray-400 bg-gray-100 px-2 py-1 rounded-full">
                    Total {groupedLogs.length} events
                  </span>
                </div>
                <input
                  type="text"
                  value={logsSearch}
                  onChange={(e) => setLogsSearch(e.target.value)}
                  placeholder="Search employee, editor, or date"
                  className="w-full sm:w-64 px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                />
              </div>

              <div className="bg-white border border-gray-200 rounded-2xl overflow-hidden shadow-sm">
                <div className="overflow-x-auto">
                  <table className="min-w-[900px] w-full text-xs sm:text-sm">
                    <thead className="bg-gray-50 text-gray-500 border-b border-gray-200">
                      <tr>
                        <th className="px-4 py-3 text-left w-12"></th>
                        <th className="px-4 py-3 text-left">Timestamp</th>
                        <th className="px-4 py-3 text-left">Edited By</th>
                        <th className="px-4 py-3 text-left">Employee</th>
                        <th className="px-4 py-3 text-left">Month</th>
                        <th className="px-4 py-3 text-left">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {loadingAttendanceLogs ? (
                        <tr>
                          <td colSpan={6} className="px-4 py-12 text-center text-gray-400">
                            <div className="flex flex-col items-center gap-2">
                              <svg className="w-8 h-8 animate-spin text-[#FF5800]" fill="none" viewBox="0 0 24 24">
                                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                              </svg>
                              <span>Loading logs...</span>
                            </div>
                          </td>
                        </tr>
                      ) : paginatedGroups.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-4 py-12 text-center text-gray-400">
                            <div className="flex flex-col items-center gap-2">
                              <svg className="w-12 h-12 opacity-20" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                              </svg>
                              <span>No logs found matching your search.</span>
                            </div>
                          </td>
                        </tr>
                      ) : (
                        paginatedGroups.map((group) => {
                          const isExpanded = expandedLogGroups.has(group.groupId);
                          return (
                            <React.Fragment key={group.groupId}>
                              <tr className={`hover:bg-gray-50 transition-colors ${isExpanded ? "bg-[#FFF4EE]/60" : ""}`}>
                                <td className="px-4 py-3">
                                  <button
                                    onClick={() => toggleGroup(group.groupId)}
                                    className="p-1 hover:bg-gray-200 rounded transition-colors text-gray-400 hover:text-[#FF5800]"
                                  >
                                    <svg className={`w-5 h-5 transition-transform ${isExpanded ? "rotate-90" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                                    </svg>
                                  </button>
                                </td>
                                <td className="px-4 py-3 text-gray-700 whitespace-nowrap">{new Date(group.createdAt).toLocaleString("en-IN")}</td>
                                <td className="px-4 py-3 text-gray-700">{group.editorName}</td>
                                <td className="px-4 py-3 text-gray-800 font-medium whitespace-nowrap">
                                  {group.employeeName} ({group.employeeCode})
                                </td>
                                <td className="px-4 py-3 text-gray-700 whitespace-nowrap">{group.monthLabel}</td>
                                <td className="px-4 py-3">
                                  {group.items.length > 1 ? (
                                    <button 
                                      onClick={() => toggleGroup(group.groupId)}
                                      className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-[#FFF4EE] text-[#FF5800] text-[10px] font-bold uppercase tracking-wider hover:bg-[#FFE5D6] transition-colors"
                                    >
                                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 12h.01M12 12h.01M19 12h.01M6 12a1 1 0 11-2 0 1 1 0 012 0zm7 0a1 1 0 11-2 0 1 1 0 012 0zm7 0a1 1 0 11-2 0 1 1 0 012 0z" />
                                      </svg>
                                      {group.items.length} Changes
                                    </button>
                                  ) : (
                                    <div className="flex flex-col gap-0.5">
                                      <span className="text-[10px] font-bold text-gray-400 uppercase tracking-tighter">{group.items[0].field}</span>
                                      <span className="text-xs text-gray-600">{group.items[0].fromState} → {group.items[0].toState}</span>
                                    </div>
                                  )}
                                </td>
                              </tr>
                              {isExpanded && (
                                <tr>
                                  <td colSpan={6} className="px-4 py-0 bg-gray-50/50">
                                    <div className="py-4 pl-12 pr-4 space-y-3 animate-in slide-in-from-top-1 duration-200">
                                      <div className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-2 flex items-center gap-2">
                                        <div className="h-px flex-1 bg-gray-200"></div>
                                        Detailed Change List
                                        <div className="h-px flex-1 bg-gray-200"></div>
                                      </div>
                                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                                        {group.items.map((item, idx) => (
                                          <div key={idx} className="bg-white border border-gray-100 rounded-xl p-3 shadow-sm flex flex-col gap-1">
                                            <div className="flex items-center justify-between">
                                              <span className="text-[10px] font-extrabold text-[#FF5800] uppercase">{item.field}</span>
                                              <span className="text-[9px] text-gray-300 font-mono">{item.date}</span>
                                            </div>
                                            <div className="flex items-center gap-2 mt-1">
                                              <div className="flex-1 px-2 py-1 rounded bg-rose-50 text-rose-600 text-xs font-medium truncate" title={item.fromState}>{item.fromState}</div>
                                              <svg className="w-3 h-3 text-gray-300 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14 5l7 7-7 7" /></svg>
                                              <div className="flex-1 px-2 py-1 rounded bg-emerald-50 text-emerald-600 text-xs font-medium truncate" title={item.toState}>{item.toState}</div>
                                            </div>
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  </td>
                                </tr>
                              )}
                            </React.Fragment>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Pagination Controls */}
                <div className="px-4 py-4 bg-gray-50 border-t border-gray-200 flex items-center justify-between sm:px-6">
                  <div className="flex-1 flex justify-between sm:hidden">
                    <button
                      onClick={() => setLogsPage(prev => Math.max(prev - 1, 1))}
                      disabled={logsPage === 1}
                      className="relative inline-flex items-center px-4 py-2 border border-gray-300 text-sm font-medium rounded-md text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-50"
                    >
                      Previous
                    </button>
                    <button
                      onClick={() => setLogsPage(prev => Math.min(prev + 1, totalPages))}
                      disabled={logsPage === totalPages}
                      className="ml-3 relative inline-flex items-center px-4 py-2 border border-gray-300 text-sm font-medium rounded-md text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-50"
                    >
                      Next
                    </button>
                  </div>
                  <div className="hidden sm:flex-1 sm:flex sm:items-center sm:justify-between">
                    <div>
                      <p className="text-sm text-gray-700">
                        Showing <span className="font-medium">{(logsPage - 1) * LOGS_PER_PAGE + 1}</span> to <span className="font-medium">{Math.min(logsPage * LOGS_PER_PAGE, groupedLogs.length)}</span> of{' '}
                        <span className="font-medium">{groupedLogs.length}</span> events
                      </p>
                    </div>
                    <div>
                      <nav className="relative z-0 inline-flex rounded-md shadow-sm -space-x-px" aria-label="Pagination">
                        <button
                          onClick={() => setLogsPage(prev => Math.max(prev - 1, 1))}
                          disabled={logsPage === 1}
                          className="relative inline-flex items-center px-2 py-2 rounded-l-md border border-gray-300 bg-white text-sm font-medium text-gray-500 hover:bg-gray-50 disabled:opacity-50"
                        >
                          <span className="sr-only">Previous</span>
                          <svg className="h-5 w-5" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                            <path fillRule="evenodd" d="M12.707 5.293a1 1 0 010 1.414L9.414 10l3.293 3.293a1 1 0 01-1.414 1.414l-4-4a1 1 0 010-1.414l4-4a1 1 0 011.414 0z" clipRule="evenodd" />
                          </svg>
                        </button>
                        
                        {/* Simple page numbers */}
                        {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
                          let pageNum = logsPage;
                          if (totalPages <= 5) pageNum = i + 1;
                          else {
                            if (logsPage <= 3) pageNum = i + 1;
                            else if (logsPage >= totalPages - 2) pageNum = totalPages - 4 + i;
                            else pageNum = logsPage - 2 + i;
                          }
                          
                          return (
                            <button
                              key={pageNum}
                              onClick={() => setLogsPage(pageNum)}
                              className={`relative inline-flex items-center px-4 py-2 border text-sm font-medium ${
                                logsPage === pageNum
                                  ? "z-10 bg-[#FFF4EE] border-[#FF5800] text-[#FF5800]"
                                  : "bg-white border-gray-300 text-gray-500 hover:bg-gray-50"
                              }`}
                            >
                              {pageNum}
                            </button>
                          );
                        })}

                        <button
                          onClick={() => setLogsPage(prev => Math.min(prev + 1, totalPages))}
                          disabled={logsPage === totalPages}
                          className="relative inline-flex items-center px-2 py-2 rounded-r-md border border-gray-300 bg-white text-sm font-medium text-gray-500 hover:bg-gray-50 disabled:opacity-50"
                        >
                          <span className="sr-only">Next</span>
                          <svg className="h-5 w-5" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                            <path fillRule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clipRule="evenodd" />
                          </svg>
                        </button>
                      </nav>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          );
        })()}
        {/* ── History Tab ──────────────────────────────────────────────────── */}
        {activeTab === "history" && (() => {
          const leavesAllowed: number | null =
            typeof policies?.annualLeaves === "number" ? policies.annualLeaves : null;

          const availableHistoryYears = yearHistory
            .map((y) => y.year)
            .sort((a, b) => b - a);

          const selectedYearData =
            historyYearFilter !== null
              ? yearHistory.find((y) => y.year === historyYearFilter) ?? null
              : null;

          type HistoryRow = {
            empCode: string;
            empName: string;
            registered: boolean;
            user: Omit<User, "password"> | null;
            present: number;
            taken: number;
            absent: number;
          };

          let historyRows: HistoryRow[] = [];
          if (selectedYearData) {
            const monthsToUse = historyMonthFilter
              ? selectedYearData.months.filter((m) => m.monthLabel === historyMonthFilter)
              : selectedYearData.months;
            const aggMap = new Map<string, { empCode: string; empName: string; user: Omit<User, "password"> | null; present: number; taken: number; absent: number }>();
            for (const month of monthsToUse) {
              for (const rec of resolveAttendanceRecordsWithUsers(month.records as AttRec[], employees, month.monthLabel)) {
                const matchedUser = matchAttendanceRecordToUser(
                  { employeeCode: rec.employeeCode, employeeName: rec.employeeName },
                  employees
                );
                const displayName = matchedUser?.name || rec.employeeName;
                const displayCode =
                  (matchedUser && ((matchedUser as any).employeeCode || (matchedUser as any).empCode)) ||
                  (rec.employeeCode && rec.employeeCode !== "—" ? rec.employeeCode : "") ||
                  resolveFallbackEmployeeCode(displayName) ||
                  "—";
                const key = matchedUser?.id ? `uid:${matchedUser.id}` : normalizeName(displayName);
                const safeLv = safeLeaves(rec as any, month.monthLabel);
                const ex = aggMap.get(key);
                if (ex) {
                  ex.present += rec.present;
                  ex.taken   += safeLv;
                  ex.absent  += rec.absent;
                  if ((!ex.empCode || ex.empCode === "—") && displayCode && displayCode !== "—") {
                    ex.empCode = displayCode;
                  }
                } else {
                  aggMap.set(key, {
                    empCode: displayCode,
                    empName: displayName,
                    user: matchedUser,
                    present: rec.present,
                    taken:   safeLv,
                    absent:  rec.absent,
                  });
                }
              }
            }
            historyRows = Array.from(aggMap.values())
              .sort((a, b) => compareEmployeeCodes(a.empCode, b.empCode))
              .map((agg) => {
                const matchedUser =
                  agg.user ??
                  matchAttendanceRecordToUser(
                    { employeeCode: agg.empCode, employeeName: agg.empName },
                    employees
                  ) ??
                  null;
                return {
                  empCode: agg.empCode,
                  empName: matchedUser?.name || agg.empName,
                  registered: !!matchedUser,
                  user: matchedUser,
                  present: agg.present,
                  taken: agg.taken,
                  absent: agg.absent,
                };
              });
            const effectiveHistoryQuery = historySearch.trim() || globalSearch.trim();
            if (effectiveHistoryQuery) {
              historyRows = sortAndFilterBySearch(
                historyRows,
                effectiveHistoryQuery,
                (r) => r.empName ?? "",
                (r) => [r.empCode]
              );
            }
          }

          return (
            <div>
              {/* Header */}
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 mb-6 sm:mb-8">
                <div>
                  <h2 className="text-2xl sm:text-3xl lg:text-4xl font-bold text-gray-800">Attendance History</h2>
                  <p className="text-sm text-gray-500 mt-1">
                    Previous years’ attendance data. Archived automatically each 1 Jan.
                  </p>
                </div>
                {selectedYearData && (
                  <input
                    type="text"
                    placeholder="Search employee..."
                    value={historySearch}
                    onChange={(e) => setHistorySearch(e.target.value)}
                    className="w-full sm:w-56 px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                  />
                )}
              </div>

              {yearHistory.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-24 text-center text-gray-400">
                  <svg className="w-12 h-12 mb-3 opacity-30" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                  </svg>
                  <p className="text-sm font-medium">No historical data yet.</p>
                  <p className="text-xs mt-1 max-w-xs">
                    Attendance data from the current year will be automatically archived here on 1 January of the following year.
                    {new Date().getFullYear() === 2026 && " (Data of 2025 is not available since no 2025 files were uploaded.)"}
                  </p>
                </div>
              ) : (
                <>
                  {/* Year pills */}
                  <div className="flex items-center gap-2 flex-wrap mb-4">
                    <span className="text-sm font-medium text-gray-500">Year:</span>
                    {availableHistoryYears.map((y) => (
                      <button
                        key={y}
                        onClick={() => {
                          setHistoryYearFilter(y);
                          setHistoryMonthFilter(null);
                          setHistorySearch("");
                        }}
                        className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${
                          historyYearFilter === y
                            ? "bg-[#FF5800] text-white border-[#FF5800] shadow-sm"
                            : "bg-white text-gray-600 border-gray-300 hover:border-[#FF5800] hover:text-[#FF5800]"
                        }`}
                      >
                        {y}
                      </button>
                    ))}
                  </div>

                  {/* Month pills for selected year */}
                  {selectedYearData && selectedYearData.months.length > 0 && (
                    <div className="flex items-center gap-2 flex-wrap mb-5">
                      <span className="text-sm font-medium text-gray-500">Month:</span>
                      <button
                        onClick={() => setHistoryMonthFilter(null)}
                        className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${
                          !historyMonthFilter
                            ? "bg-[#FF5800] text-white border-[#FF5800] shadow-sm"
                            : "bg-white text-gray-600 border-gray-300 hover:border-[#FF5800] hover:text-[#FF5800]"
                        }`}
                      >
                        All
                      </button>
                      {selectedYearData.months.map((m) => (
                        <button
                          key={m.monthLabel}
                          onClick={() => setHistoryMonthFilter(m.monthLabel)}
                          className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${
                            historyMonthFilter === m.monthLabel
                              ? "bg-[#FF5800] text-white border-[#FF5800] shadow-sm"
                              : "bg-white text-gray-600 border-gray-300 hover:border-[#FF5800] hover:text-[#FF5800]"
                          }`}
                        >
                          {m.monthLabel}
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Leaves banner */}
                  {leavesAllowed !== null && (
                    <div className="mb-5 inline-flex items-center gap-2 bg-[#FFF4EE] border border-[#FFAC80]/60 rounded-lg px-4 py-2 text-sm">
                      <span className="text-[#B83D00] font-medium">Annual leave limit:</span>
                      <span className="text-[#FF5800] font-bold text-base">{leavesAllowed}</span>
                    </div>
                  )}

                  {/* Table */}
                  {selectedYearData && (
                    <div className="overflow-x-auto rounded-xl sm:rounded-2xl border border-gray-200 bg-white shadow-sm">
                      <table className="w-full text-xs sm:text-sm">
                        <thead>
                          <tr className="bg-gray-50 text-left text-gray-500 uppercase text-xs tracking-wider border-b border-gray-200">
                            <th className="px-3 sm:px-5 py-3 sm:py-4 whitespace-nowrap">Code</th>
                            <th className="px-3 sm:px-5 py-3 sm:py-4">Name</th>
                            <th className="px-3 sm:px-5 py-3 sm:py-4">Email</th>
                            <th className="hidden sm:table-cell px-3 sm:px-5 py-3 sm:py-4">Role</th>
                            {/* Salary column removed per requirements */}
                            <th className="px-3 sm:px-5 py-3 sm:py-4 whitespace-nowrap" title="Remaining leaves (Total Limit - Taken)">Remaining</th>
                            <th className="px-3 sm:px-5 py-3 sm:py-4 whitespace-nowrap">Present</th>
                            <th className="px-3 sm:px-5 py-3 sm:py-4">Taken</th>
                            <th className="px-3 sm:px-5 py-3 sm:py-4">Absent</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {historyRows.length === 0 ? (
                            <tr>
                              <td colSpan={9} className="px-4 py-10 text-center text-gray-400 text-sm">
                                No records found{historyMonthFilter ? ` for ${historyMonthFilter}` : ""}.
                              </td>
                            </tr>
                          ) : (
                            historyRows.map((row, idx) => {
                              const emp = row.user;
                              return (
                                <tr key={idx} className={`hover:bg-gray-50 transition-colors ${!row.registered ? "opacity-75" : ""}` }>
                                  <td className="px-3 sm:px-5 py-3 sm:py-4 font-mono text-gray-400 text-xs">{row.empCode}</td>
                                  <td className="px-3 sm:px-5 py-3 sm:py-4 font-semibold text-gray-900 whitespace-nowrap">{row.empName}</td>
                                  <td className="px-3 sm:px-5 py-3 sm:py-4 text-xs">
                                    {row.registered && emp
                                      ? <span className="text-gray-600">{emp.email}</span>
                                      : <span className="italic text-gray-400">Not registered yet</span>}
                                  </td>
                                  <td className="hidden sm:table-cell px-3 sm:px-5 py-3 sm:py-4">
                                    {row.registered && emp ? (
                                      <span className={`inline-block px-2.5 py-1 rounded-full text-xs font-medium ${
                                        emp.role === "admin" ? "bg-purple-100 text-purple-700" : "bg-blue-100 text-blue-700"
                                      }`}>{emp.role}</span>
                                    ) : <span className="text-gray-300 text-xs">—</span>}
                                  </td>
                                  {/* Salary column hidden per admin requirements */}
                                  <td className="px-3 sm:px-5 py-3 sm:py-4 text-center">
                                    {(() => {
                                       const limit = getLeaveLimit(emp, policies?.annualLeaves);
                                       const remaining = limit - row.taken;
                                       return (
                                         <span className={`inline-block px-2.5 py-1 rounded-full text-xs font-semibold ${remaining > 0 ? "bg-green-50 text-green-700" : "bg-red-50 text-red-700"}`}>
                                           {remaining}
                                         </span>
                                       );
                                     })()}
                                  </td>
                                  <td className="px-3 sm:px-5 py-3 sm:py-4 text-center">
                                    <span className="inline-block px-2 py-0.5 rounded-full bg-green-100 text-green-700 font-semibold text-xs">{row.present}</span>
                                  </td>
                                  <td className="px-3 sm:px-5 py-3 sm:py-4 text-center text-gray-700 font-medium">{row.taken}</td>
                                  <td className="px-3 sm:px-5 py-3 sm:py-4 text-center">
                                    <span className={`font-semibold ${
                                      row.absent > 0 ? "text-red-600" : "text-gray-700"
                                    }`}>{row.absent}</span>
                                  </td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </div>
          );
        })()}

        {/* ── Add Employee Tab ─────────────────────────────────────────────── */}
        {activeTab === "add-employee" && (() => {
          const isIntern = newEmpForm.role === "employee" && newEmpForm.employmentType === "intern";
          const grossSalary = isIntern
            ? (Number(newEmpForm.stipend) || 0)
            : (Number(newEmpForm.basicSalary) || 0) + (Number(newEmpForm.hra) || 0) + (Number(newEmpForm.otherAllowances) || 0);
          const autoSuggestedCode = generateNextEmployeeCode({
            existingCodes: collectAllEmployeeCodes({ users: employees, monthlyAttendance }),
            employmentType: newEmpForm.role === "admin" ? "employee" : newEmpForm.employmentType,
            role: newEmpForm.role,
          });

          return (
            <div className="max-w-4xl mx-auto space-y-6">
              {/* Header Card */}
              <div className="bg-white rounded-xl sm:rounded-2xl border border-gray-200 p-6 sm:p-8 shadow-sm">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-[#FFF4EE] text-[#FF5800] flex items-center justify-center font-bold text-xl">
                    +
                  </div>
                  <div>
                    <h2 className="text-xl sm:text-2xl font-bold text-gray-800">Add New Employee</h2>
                    <p className="text-xs sm:text-sm text-gray-500 mt-0.5">
                      Register a new employee with their required salary structure, bank account, KYC documents, and auto Offer Letter.
                    </p>
                  </div>
                </div>
              </div>

              {/* Rejoining Ex-Employee Notice */}
              {rejoiningFromExEmp && (
                <div className="bg-orange-50 border border-[#FFAC80] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-sm">
                  <div className="text-xs sm:text-sm text-[#121214]">
                    <span className="font-bold text-[#B83D00]">
                      Rejoining Ex-Employee: {rejoiningFromExEmp.name}
                    </span>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Their previous Login ID (<span className="line-through">{rejoiningFromExEmp.email}</span>) remains disabled. Enter a <strong>brand new Email (Login ID)</strong> and <strong>new Password</strong> below.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setRejoiningFromExEmp(null)}
                    className="text-xs font-semibold text-[#B83D00] hover:underline shrink-0"
                  >
                    Dismiss
                  </button>
                </div>
              )}

              {/* Unregistered Attendance Employees Section - Compact Dropdown */}
              {unconfiguredEmployees.length > 0 && (
                <div className="bg-amber-50 border border-amber-300 rounded-xl p-3.5 shadow-sm">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="text-base flex-shrink-0">⚠️</span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs sm:text-sm font-bold text-amber-900">
                            New Attendance Employee:
                          </span>
                          <span className="px-2 py-0.5 bg-amber-200/90 text-amber-900 rounded-full text-[11px] font-bold">
                            {unconfiguredEmployees.length} Pending
                          </span>
                        </div>
                        <p className="text-[11px] sm:text-xs text-amber-700 truncate">
                          Select a new employee uploaded via attendance to auto-populate their details and configure salary.
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <select
                        value={selectedPendingEmp?.name || ""}
                        onChange={(e) => {
                          const found = unconfiguredEmployees.find((p) => p.name === e.target.value);
                          if (found) {
                            handleSelectPendingEmployee(found);
                          } else {
                            setSelectedPendingEmp(null);
                          }
                        }}
                        className="bg-white border border-amber-300 rounded-lg px-3 py-1.5 text-xs sm:text-sm font-medium text-gray-800 focus:outline-none focus:ring-2 focus:ring-amber-500 shadow-sm cursor-pointer max-w-xs"
                      >
                        <option value="">— Select Pending Employee ({unconfiguredEmployees.length}) —</option>
                        {unconfiguredEmployees.map((pending, idx) => (
                          <option key={idx} value={pending.name}>
                            {pending.name} (Code: {pending.employeeCode || "—"}) • {pending.months.join(", ")}
                          </option>
                        ))}
                      </select>
                      {selectedPendingEmp && (
                        <button
                          type="button"
                          onClick={() => setSelectedPendingEmp(null)}
                          className="px-2.5 py-1 text-xs text-amber-800 hover:text-amber-950 bg-amber-100 hover:bg-amber-200 rounded-lg font-medium transition-colors"
                          title="Clear Selection"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>

                  {selectedPendingEmp && (
                    <div className="mt-2.5 pt-2 border-t border-amber-200/80 flex items-center justify-between text-xs text-amber-900">
                      <span>
                        ✏️ Auto-populating form for <strong>{selectedPendingEmp.name}</strong> (Code: <strong>{selectedPendingEmp.employeeCode || "—"}</strong>). Complete their email, password &amp; salary details below.
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* Disclaimer */}
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex items-start gap-3">
                <svg className="w-5 h-5 text-amber-500 mt-0.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4.5c-.77-.833-2.694-.833-3.464 0L3.34 16.5c-.77.833.192 2.5 1.732 2.5z" />
                </svg>
                <div>
                  <p className="text-sm font-semibold text-amber-800">Important: Employee Name Must Match Excel Attendance Sheet Exactly</p>
                  <p className="text-xs text-amber-700 mt-0.5">
                    The name entered here must exactly match the name in the uploaded Excel attendance file — including spelling, spacing, and capitalisation. Any mismatch will prevent attendance from being linked to this employee&apos;s records and payslips.
                  </p>
                </div>
              </div>

              {/* Success Banner */}
              {addEmpSuccess && (
                <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-6 shadow-sm">
                  <div className="flex items-start gap-4">
                    <div className="w-10 h-10 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center shrink-0">
                      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                      </svg>
                    </div>
                    <div className="flex-1">
                      <h3 className="text-lg font-bold text-emerald-800">Employee Added Successfully!</h3>
                      <p className="text-sm text-emerald-700 mt-1">
                        <strong>{addEmpSuccess.name}</strong> has been saved to the database with Employee Code{" "}
                        <strong>{addEmpSuccess.employeeCode || "—"}</strong>.
                        Their salary breakdown and bank details are connected and ready for automated payslip generation.
                      </p>
                      {addEmpSuccess.docsUploadedCount > 0 && (
                        <p className="text-xs font-semibold text-emerald-700 mt-2">
                          ✓ {addEmpSuccess.docsUploadedCount} KYC document(s) stored in portal.
                        </p>
                      )}
                      {addEmpSuccess.docsError && (
                        <p className="text-xs font-semibold text-amber-700 mt-1">
                          Document note: {addEmpSuccess.docsError}
                        </p>
                      )}
                      <div className="mt-4 flex flex-wrap gap-3">
                        <button
                          onClick={() => setActiveTab("employees")}
                          className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-semibold rounded-xl shadow-sm transition-colors"
                        >
                          View in Employees Tab
                        </button>
                        <button
                          onClick={() => setActiveTab("payslip")}
                          className="px-4 py-2 bg-white border border-emerald-300 text-emerald-700 hover:bg-emerald-50 text-xs sm:text-sm font-semibold rounded-xl transition-colors"
                        >
                          View in Payslip Tab
                        </button>
                        <button
                          onClick={() => {
                            setAddEmpSuccess(null);
                            setNewEmpDocsList([]);
                            setNewEmpDocTitle("");
                            setAutoGenerateCode(true);
                            setNewEmpForm({
                              name: "",
                              employeeCode: "",
                              email: "",
                              password: "",
                              role: "employee",
                              employmentType: "employee",
                              designation: "",
                              department: "Nexgen",
                              officeLocation: "Malad West, Mumbai",
                              address: "",
                              dateOfJoining: new Date().toISOString().split("T")[0],
                              basicSalary: 0,
                              hra: 0,
                              otherAllowances: 0,
                              stipend: 0,
                              bankAccount: "",
                              ifscCode: "",
                              totalLeaves: policies?.annualLeaves ?? 22,
                            });
                          }}
                          className="px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs sm:text-sm font-semibold rounded-xl transition-colors"
                        >
                          Add Another Employee
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Error Banner */}
              {addEmpError && (
                <div className="bg-rose-50 border border-rose-200 text-rose-700 rounded-xl p-4 text-sm flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <svg className="w-5 h-5 text-rose-500 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    <span>{addEmpError}</span>
                  </div>
                  <button onClick={() => setAddEmpError("")} className="text-rose-500 hover:text-rose-700 text-sm font-bold">✕</button>
                </div>
              )}

              {/* Main Form */}
              <form onSubmit={handleCreateEmployee} className="space-y-6">
                {/* 1. Personal & Account Credentials */}
                <div className="bg-white rounded-xl sm:rounded-2xl border border-gray-200 p-6 sm:p-8 shadow-sm space-y-5">
                  <h3 className="text-base sm:text-lg font-bold text-gray-900 border-b border-gray-100 pb-3 flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-[#FF5800]"></span>
                    1. Account & Identity
                  </h3>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                        Employee Full Name <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="e.g. Rahul Sharma"
                        value={newEmpForm.name}
                        onChange={(e) => setNewEmpForm({ ...newEmpForm, name: e.target.value })}
                        className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <label className="block text-xs font-semibold text-gray-700">
                          Employee Code <span className="text-red-500">*</span>
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            if (autoGenerateCode) {
                              setAutoGenerateCode(false);
                              setNewEmpForm((prev) => ({
                                ...prev,
                                employeeCode: prev.employeeCode || autoSuggestedCode,
                              }));
                            } else {
                              setAutoGenerateCode(true);
                              setNewEmpForm((prev) => ({ ...prev, employeeCode: "" }));
                            }
                          }}
                          className={`px-2 py-0.5 rounded-md text-[10px] font-bold transition-colors ${
                            autoGenerateCode
                              ? "bg-emerald-100 text-emerald-800 hover:bg-emerald-200"
                              : "bg-gray-100 text-gray-700 hover:bg-gray-200"
                          }`}
                        >
                          {autoGenerateCode ? "Auto (Edit)" : "Use Auto"}
                        </button>
                      </div>
                      {autoGenerateCode ? (
                        <div className="w-full px-3.5 py-2.5 border border-emerald-200 bg-emerald-50/70 rounded-xl text-sm font-mono font-bold text-emerald-900 flex items-center justify-between gap-2">
                          <span>{autoSuggestedCode}</span>
                          <span className="text-[10px] font-sans font-semibold text-emerald-700">Auto-assigned</span>
                        </div>
                      ) : (
                        <input
                          type="text"
                          required
                          placeholder={`e.g. ${autoSuggestedCode}`}
                          value={newEmpForm.employeeCode}
                          onChange={(e) => setNewEmpForm({ ...newEmpForm, employeeCode: e.target.value })}
                          className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                        />
                      )}
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                        Portal Role <span className="text-red-500">*</span>
                      </label>
                      <select
                        value={newEmpForm.role}
                        onChange={(e) => {
                          const nextRole = e.target.value as "employee" | "admin";
                          setNewEmpForm({
                            ...newEmpForm,
                            role: nextRole,
                            employmentType: nextRole === "admin" ? "employee" : newEmpForm.employmentType,
                          });
                        }}
                        className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      >
                        <option value="employee">Employee</option>
                        <option value="admin">Admin</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                        Employment Type <span className="text-red-500">*</span>
                      </label>
                      <select
                        disabled={newEmpForm.role === "admin"}
                        value={newEmpForm.role === "admin" ? "employee" : newEmpForm.employmentType}
                        onChange={(e) =>
                          setNewEmpForm({ ...newEmpForm, employmentType: e.target.value as EmploymentType })
                        }
                        className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm bg-white disabled:bg-gray-100 disabled:text-gray-500 focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      >
                        <option value="employee">Full-Time Employee</option>
                        <option value="intern">Intern (Monthly Stipend)</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                        Email Address <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="email"
                        required
                        placeholder="e.g. employee@company.com"
                        value={newEmpForm.email}
                        onChange={(e) => setNewEmpForm({ ...newEmpForm, email: e.target.value })}
                        className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                        Password <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="Set account password"
                        value={newEmpForm.password}
                        onChange={(e) => setNewEmpForm({ ...newEmpForm, password: e.target.value })}
                        className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>
                  </div>
                </div>

                {/* 2. Job & Position Details */}
                <div className="bg-white rounded-xl sm:rounded-2xl border border-gray-200 p-6 sm:p-8 shadow-sm space-y-5">
                  <h3 className="text-base sm:text-lg font-bold text-gray-900 border-b border-gray-100 pb-3 flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-blue-600"></span>
                    2. Employment & Job Details
                  </h3>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                        Designation <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="e.g. Sr Manager Sales"
                        value={newEmpForm.designation}
                        onChange={(e) => setNewEmpForm({ ...newEmpForm, designation: e.target.value })}
                        className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                        Department <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="e.g. Nexgen"
                        value={newEmpForm.department}
                        onChange={(e) => setNewEmpForm({ ...newEmpForm, department: e.target.value })}
                        className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                        Date of Joining (DOJ) <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="date"
                        required
                        value={newEmpForm.dateOfJoining}
                        onChange={(e) => setNewEmpForm({ ...newEmpForm, dateOfJoining: e.target.value })}
                        className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                        Annual Leave Limit
                      </label>
                      <input
                        type="number"
                        min="0"
                        value={newEmpForm.totalLeaves}
                        onChange={(e) => setNewEmpForm({ ...newEmpForm, totalLeaves: Number(e.target.value) })}
                        className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                        Office Location (for Offer Letter)
                      </label>
                      <input
                        type="text"
                        placeholder="e.g. Malad West, Mumbai"
                        value={newEmpForm.officeLocation}
                        onChange={(e) => setNewEmpForm({ ...newEmpForm, officeLocation: e.target.value })}
                        className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>

                    <div className="sm:col-span-2 lg:col-span-3">
                      <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                        Candidate Residential Address (for Offer Letter)
                      </label>
                      <input
                        type="text"
                        placeholder="e.g. Flat 402, Sai Krupa Residency, Mumbai 400064"
                        value={newEmpForm.address}
                        onChange={(e) => setNewEmpForm({ ...newEmpForm, address: e.target.value })}
                        className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>
                  </div>
                </div>

                {/* 3. Salary Structure / Intern Stipend */}
                <div className="bg-white rounded-xl sm:rounded-2xl border border-gray-200 p-6 sm:p-8 shadow-sm space-y-5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-gray-100 pb-3">
                    <h3 className="text-base sm:text-lg font-bold text-gray-900 flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full bg-emerald-600"></span>
                      {isIntern
                        ? "3. Monthly Stipend (Internship Compensation)"
                        : "3. Salary Breakdown (Master Configuration)"}
                    </h3>
                    {!isIntern ? (
                      <div className="flex items-center gap-2 text-xs">
                        <span className="text-gray-500 font-medium">Quick Split:</span>
                        <button
                          type="button"
                          onClick={() => applySplit(0.5, 0.4, 0.1)}
                          className="px-2.5 py-1 bg-gray-100 hover:bg-[#FFF4EE] hover:text-[#FF5800] rounded-lg font-medium transition-colors"
                        >
                          50% / 40% / 10%
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const basic = Number(newEmpForm.basicSalary) || 0;
                            setNewEmpForm({
                              ...newEmpForm,
                              hra: Math.round(basic * 0.8),
                              otherAllowances: Math.round(basic * 0.2),
                            });
                          }}
                          className="px-2.5 py-1 bg-gray-100 hover:bg-[#FFF4EE] hover:text-[#FF5800] rounded-lg font-medium transition-colors"
                        >
                          Auto HRA (80%)
                        </button>
                      </div>
                    ) : (
                      <span className="px-2.5 py-1 rounded-full bg-teal-50 border border-teal-200 text-teal-800 text-xs font-bold">
                        Intern · Flat Stipend (No PT)
                      </span>
                    )}
                  </div>

                  {isIntern ? (
                    <div className="space-y-4">
                      <div className="max-w-sm">
                        <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                          Monthly Stipend (₹) <span className="text-red-500">*</span>
                        </label>
                        <input
                          type="number"
                          min="0"
                          required
                          placeholder="e.g. 12000"
                          value={newEmpForm.stipend || ""}
                          onChange={(e) => setNewEmpForm({ ...newEmpForm, stipend: Number(e.target.value) })}
                          className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm font-semibold text-gray-800 focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                        />
                      </div>
                      <div className="bg-gradient-to-r from-teal-50 to-[#F4F5F7] border border-teal-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div>
                          <span className="text-xs font-semibold text-teal-800 uppercase tracking-wider">Total Monthly Internship Stipend</span>
                          <p className="text-xs text-teal-700 mt-0.5">Fixed monthly stipend without Basic/HRA split or Professional Tax deduction (pro-rated by attendance)</p>
                        </div>
                        <div className="text-2xl font-black text-teal-900">
                          ₹{grossSalary.toLocaleString("en-IN")}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <div>
                          <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                            Basic Salary (₹) <span className="text-red-500">*</span>
                          </label>
                          <input
                            type="number"
                            min="0"
                            required
                            placeholder="e.g. 42600"
                            value={newEmpForm.basicSalary || ""}
                            onChange={(e) => setNewEmpForm({ ...newEmpForm, basicSalary: Number(e.target.value) })}
                            className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm font-semibold text-gray-800 focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                          />
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                            House Rent Allowance / HRA (₹)
                          </label>
                          <input
                            type="number"
                            min="0"
                            placeholder="e.g. 21300"
                            value={newEmpForm.hra || ""}
                            onChange={(e) => setNewEmpForm({ ...newEmpForm, hra: Number(e.target.value) })}
                            className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm font-semibold text-gray-800 focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                          />
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                            Other Allowances (₹)
                          </label>
                          <input
                            type="number"
                            min="0"
                            placeholder="e.g. 21100"
                            value={newEmpForm.otherAllowances || ""}
                            onChange={(e) => setNewEmpForm({ ...newEmpForm, otherAllowances: Number(e.target.value) })}
                            className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm font-semibold text-gray-800 focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                          />
                        </div>
                      </div>

                      {/* Live Gross Salary Display */}
                      <div className="bg-gradient-to-r from-[#FFF4EE] to-[#F4F5F7] border border-[#FFAC80]/40 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div>
                          <span className="text-xs font-semibold text-[#B83D00] uppercase tracking-wider">Total Gross Monthly Salary</span>
                          <p className="text-xs text-[#FF5800] mt-0.5">Sum of Basic + HRA + Other Allowances</p>
                        </div>
                        <div className="text-2xl font-black text-[#B83D00]">
                          ₹{grossSalary.toLocaleString("en-IN")}
                        </div>
                      </div>
                    </>
                  )}
                </div>

                {/* 4. Bank & Payment Details */}
                <div className="bg-white rounded-xl sm:rounded-2xl border border-gray-200 p-6 sm:p-8 shadow-sm space-y-5">
                  <h3 className="text-base sm:text-lg font-bold text-gray-900 border-b border-gray-100 pb-3 flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-amber-500"></span>
                    4. Bank &amp; Statutory Information
                  </h3>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                        Bank Account Number {!isIntern ? <span className="text-red-500">*</span> : <span className="text-gray-400 font-normal">(optional for intern)</span>}
                      </label>
                      <input
                        type="text"
                        required={!isIntern}
                        placeholder="e.g. 50100040054868"
                        value={newEmpForm.bankAccount}
                        onChange={(e) => setNewEmpForm({ ...newEmpForm, bankAccount: e.target.value })}
                        className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                        IFSC Code {!isIntern ? <span className="text-red-500">*</span> : <span className="text-gray-400 font-normal">(optional for intern)</span>}
                      </label>
                      <input
                        type="text"
                        required={!isIntern}
                        placeholder="e.g. HDFC0000411"
                        value={newEmpForm.ifscCode}
                        onChange={(e) => setNewEmpForm({ ...newEmpForm, ifscCode: e.target.value.toUpperCase() })}
                        className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm font-mono uppercase focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>
                  </div>
                </div>

                {/* 5. KYC Documents (Up to 5 Documents) & Offer Letter Dispatch */}
                <div className="bg-white rounded-xl sm:rounded-2xl border border-gray-200 p-6 sm:p-8 shadow-sm space-y-5">
                  <div className="flex items-center justify-between gap-2 border-b border-gray-100 pb-3 flex-wrap">
                    <h3 className="text-base sm:text-lg font-bold text-gray-900 flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full bg-purple-600"></span>
                      5. KYC Documents &amp; Auto Offer Letter
                    </h3>
                    <span
                      className={`px-2.5 py-1 rounded-full text-xs font-bold ${
                        newEmpDocsList.length >= MAX_DOCUMENTS_PER_EMPLOYEE
                          ? "bg-amber-100 text-amber-800"
                          : "bg-purple-50 text-purple-700"
                      }`}
                    >
                      {newEmpDocsList.length} / {MAX_DOCUMENTS_PER_EMPLOYEE} Documents Added
                    </span>
                  </div>

                  {/* Multi-document picker row */}
                  <div className="rounded-xl border border-gray-200 bg-gray-50/70 p-3.5 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-center">
                      <select
                        value={newEmpDocType}
                        disabled={newEmpDocsList.length >= MAX_DOCUMENTS_PER_EMPLOYEE}
                        onChange={(e) => setNewEmpDocType(e.target.value as EmployeeDocumentType)}
                        className="sm:col-span-4 px-3 py-2 border border-gray-300 rounded-xl bg-white text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-[#FF5800] disabled:opacity-50"
                      >
                        <option value="aadhaar">Aadhaar Card</option>
                        <option value="pan">PAN Card</option>
                        <option value="bankCopy">Bank Details Copy / Cancelled Cheque</option>
                        <option value="other">Other KYC Document</option>
                      </select>
                      <input
                        type="text"
                        disabled={newEmpDocsList.length >= MAX_DOCUMENTS_PER_EMPLOYEE}
                        value={newEmpDocTitle}
                        onChange={(e) => setNewEmpDocTitle(e.target.value)}
                        placeholder={`Label (default: ${DOCUMENT_TYPE_LABELS[newEmpDocType]})`}
                        className="sm:col-span-5 px-3 py-2 border border-gray-300 rounded-xl bg-white text-xs focus:outline-none focus:ring-2 focus:ring-[#FF5800] disabled:opacity-50"
                      />
                      <label
                        className={`sm:col-span-3 px-3 py-2 rounded-xl text-xs font-bold text-center transition-colors ${
                          newEmpDocsList.length >= MAX_DOCUMENTS_PER_EMPLOYEE
                            ? "bg-gray-200 text-gray-500 cursor-not-allowed"
                            : "bg-[#121214] hover:bg-[#FF5800] text-white cursor-pointer"
                        }`}
                      >
                        <span>
                          {newEmpDocsList.length >= MAX_DOCUMENTS_PER_EMPLOYEE
                            ? "5 / 5 Limit Reached"
                            : "+ Add Document"}
                        </span>
                        {newEmpDocsList.length < MAX_DOCUMENTS_PER_EMPLOYEE && (
                          <input
                            type="file"
                            accept=".pdf,image/png,image/jpeg,image/webp"
                            className="hidden"
                            onChange={async (e) => {
                              const f = e.target.files?.[0];
                              e.target.value = "";
                              if (!f) return;
                              if (newEmpDocsList.length >= MAX_DOCUMENTS_PER_EMPLOYEE) return;
                              try {
                                const prepared = await prepareDocumentForUpload(f);
                                setNewEmpDocsList((prev) => [
                                  ...prev,
                                  {
                                    uid: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                                    docType: newEmpDocType,
                                    title: newEmpDocTitle.trim() || DOCUMENT_TYPE_LABELS[newEmpDocType],
                                    ...prepared,
                                  },
                                ]);
                                setNewEmpDocTitle("");
                              } catch (err) {
                                setAddEmpError(
                                  err instanceof Error ? err.message : "Invalid document file."
                                );
                              }
                            }}
                          />
                        )}
                      </label>
                    </div>

                    {newEmpDocsList.length > 0 && (
                      <div className="space-y-1.5 pt-1">
                        {newEmpDocsList.map((docItem, idx) => (
                          <div
                            key={docItem.uid}
                            className="flex items-center justify-between gap-2 bg-white border border-gray-200 rounded-xl px-3 py-2 text-xs"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-[10px] font-bold text-gray-400">#{idx + 1}</span>
                              <span className="px-2 py-0.5 rounded-full bg-[#FFF4EE] text-[#B83D00] text-[10px] font-bold shrink-0">
                                {DOCUMENT_TYPE_LABELS[docItem.docType]}
                              </span>
                              <span className="font-bold text-gray-800 truncate">{docItem.title}</span>
                              <span className="text-gray-500 truncate">
                                ({docItem.fileName}, {Math.max(1, Math.round(docItem.fileSize / 1024))} KB)
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                setNewEmpDocsList((prev) =>
                                  prev.filter((d) => d.uid !== docItem.uid)
                                )
                              }
                              className="text-rose-600 hover:underline font-bold shrink-0"
                            >
                              Remove
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Submit Action */}
                <div className="flex items-center justify-end gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setAddEmpError("");
                      setAddEmpSuccess(null);
                      setNewEmpDocsList([]);
                      setNewEmpDocTitle("");
                      setAutoGenerateCode(true);
                      setNewEmpForm({
                        name: "",
                        employeeCode: "",
                        email: "",
                        password: "",
                        role: "employee",
                        employmentType: "employee",
                        designation: "",
                        department: "Nexgen",
                        officeLocation: "Malad West, Mumbai",
                        address: "",
                        dateOfJoining: new Date().toISOString().split("T")[0],
                        basicSalary: 0,
                        hra: 0,
                        otherAllowances: 0,
                        stipend: 0,
                        bankAccount: "",
                        ifscCode: "",
                        totalLeaves: policies?.annualLeaves ?? 22,
                      });
                    }}
                    className="px-5 py-3 border border-gray-300 hover:bg-gray-50 text-gray-700 font-semibold text-sm rounded-xl transition-colors"
                  >
                    Reset Form
                  </button>

                  <button
                    type="submit"
                    disabled={isSubmittingNewEmp}
                    className="px-8 py-3 bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-60 text-white font-bold text-sm rounded-xl shadow-lg shadow-[#FF5800]/15 transition-all active:scale-95 flex items-center gap-2"
                  >
                    {isSubmittingNewEmp ? (
                      <>
                        <svg className="animate-spin w-4 h-4 text-white" fill="none" viewBox="0 0 24 24">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"></path>
                        </svg>
                        <span>Saving to Database...</span>
                      </>
                    ) : (
                      <span>Add Employee</span>
                    )}
                  </button>
                </div>
              </form>
            </div>
          );
        })()}

        {/* ── Separate Offer Letters Feature Tab (Krunal Only) ───────────────────────── */}
        {activeTab === "offers" && isKrunalOfferAdmin(currentUser) && (
          <OfferLettersManagementPanel onChanged={fetchEmployees} />
        )}

        {/* ── Separate Monthly Salary Sheet Feature Tab (Krunal Only) ────────────────── */}
        {activeTab === "salary-sheet" && isKrunalOfferAdmin(currentUser) && (
          <SalarySheetPanel />
        )}

        {/* ── Admin Profile Settings Tab ──────────────────────────────────── */}
        {activeTab === "profile" && (
          <div className="space-y-6 animate-enter">
            <div>
              <h2 className="text-xl sm:text-2xl font-bold text-[#121214]">Admin Profile &amp; App Settings</h2>
              <p className="text-xs sm:text-sm text-slate-500 mt-1">
                Manage your administrator profile photo, contact details (with OTP verification), or install HRIS Portal as a native app on Phone / PC.
              </p>
            </div>

            {adminProfileMsg && (
              <div
                className={`rounded-xl px-4 py-3 text-xs sm:text-sm font-medium border ${
                  adminProfileMsg.type === "success"
                    ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                    : "bg-rose-50 border-rose-200 text-rose-700"
                }`}
              >
                {adminProfileMsg.text}
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Left 5 cols: Profile Photo + Install Web App */}
              <div className="lg:col-span-5 space-y-6">
                <div className="hris-card p-6 flex flex-col items-center text-center">
                  {adminProfileForm.photoUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={adminProfileForm.photoUrl}
                      alt={adminProfileForm.name || currentUser.name}
                      className="w-28 h-28 rounded-full object-cover border-4 border-[#FFAC80] shadow-lg"
                    />
                  ) : (
                    <div className="w-28 h-28 rounded-full bg-gradient-to-br from-[#FF5800] to-[#1B1319] text-white font-extrabold text-3xl flex items-center justify-center shadow-lg">
                      {(adminProfileForm.name || currentUser.name)?.[0]?.toUpperCase() || "A"}
                    </div>
                  )}

                  <h3 className="mt-4 text-lg font-bold text-[#121214]">
                    {adminProfileForm.name || currentUser.name}
                  </h3>
                  <p className="text-xs text-[#FF5800] font-semibold mt-0.5">
                    {currentUser.designation || "HR Administrator"}
                  </p>
                  <p className="text-xs text-slate-500 mt-1">{currentUser.email}</p>

                  <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                    <label className="cursor-pointer px-4 py-2 rounded-xl bg-[#FFF4EE] hover:bg-[#FFE5D6] text-[#B83D00] text-xs font-bold transition-colors">
                      <span>Upload Photo</span>
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) handleAdminProfilePhotoPick(file);
                          e.target.value = "";
                        }}
                      />
                    </label>
                    {adminProfileForm.photoUrl && (
                      <button
                        type="button"
                        onClick={() => setAdminProfileForm((prev) => ({ ...prev, photoUrl: "" }))}
                        className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 text-xs font-semibold transition-colors"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>

                {/* Download & Install App (PWA) Card */}
                <div className="hris-card p-5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="font-bold text-xs text-[#121214]">Download HRIS App</h4>
                    <span className="px-2 py-0.5 rounded-full bg-[#FFF4EE] text-[#FF5800] text-[10px] font-bold uppercase">
                      Phone / PC
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    Download &amp; install HRIS Portal directly on your phone or PC for 1-tap standalone access.
                  </p>
                  <InstallAppButton compact />
                </div>
              </div>

              {/* Right 7 cols: Admin Info Form + OTP Save + Change Password */}
              <div className="lg:col-span-7 space-y-6">
                <form onSubmit={handleVerifyAndSaveAdminProfile} className="hris-card p-6 sm:p-7 space-y-5">
                  <div>
                    <h3 className="text-base sm:text-lg font-bold text-[#121214]">
                      Administrator Details
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Profile updates require a 6-digit verification OTP sent to your registered admin email.
                    </p>
                  </div>

                  <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <label className="text-xs font-bold text-slate-700">
                        Registered Email / Login ID
                      </label>
                      <span className="px-2 py-0.5 rounded-full bg-slate-200 text-slate-700 text-[10px] font-bold uppercase">
                        Admin Account
                      </span>
                    </div>
                    <input
                      type="email"
                      value={currentUser.email}
                      disabled
                      readOnly
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white/70 text-sm text-slate-500 font-medium cursor-not-allowed"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1.5">
                      Full Name
                    </label>
                    <input
                      type="text"
                      required
                      value={adminProfileForm.name}
                      onChange={(e) =>
                        setAdminProfileForm((prev) => ({ ...prev, name: e.target.value }))
                      }
                      placeholder="Enter your full name"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1.5">
                      Phone Number
                    </label>
                    <input
                      type="tel"
                      value={adminProfileForm.phone}
                      onChange={(e) =>
                        setAdminProfileForm((prev) => ({ ...prev, phone: e.target.value }))
                      }
                      placeholder="e.g. +91 98765 43210"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                    />
                  </div>

                  {adminProfileOtpStep === "edit" ? (
                    <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t border-slate-100">
                      <span className="text-[11px] text-slate-500">
                        OTP will be sent to <strong className="text-slate-700">{currentUser.email}</strong>
                      </span>
                      <button
                        type="button"
                        onClick={handleSendAdminProfileOtp}
                        disabled={adminProfileSaving}
                        className="px-5 py-2.5 rounded-xl bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-60 text-white text-xs sm:text-sm font-bold shadow-lg shadow-[#FF5800]/20 transition-all active:scale-95"
                      >
                        {adminProfileSaving ? "Sending OTP..." : "Send Verification OTP to Save"}
                      </button>
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-[#FFAC80] bg-[#FFF4EE]/70 p-4 space-y-3">
                      <div>
                        <label className="block text-xs font-bold text-[#B83D00] mb-1">
                          Enter 6-Digit OTP Sent to {currentUser.email}
                        </label>
                        <input
                          type="text"
                          required
                          maxLength={6}
                          value={adminProfileOtpCode}
                          onChange={(e) => setAdminProfileOtpCode(e.target.value)}
                          placeholder="Enter 6-digit OTP"
                          className="w-full px-3.5 py-2.5 rounded-xl border border-[#FFAC80] bg-white text-sm font-mono tracking-widest focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="submit"
                          disabled={adminProfileSaving || !adminProfileOtpCode.trim()}
                          className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs sm:text-sm font-bold transition-colors"
                        >
                          {adminProfileSaving ? "Verifying & Saving..." : "Verify OTP & Save Profile"}
                        </button>
                        <button
                          type="button"
                          onClick={handleSendAdminProfileOtp}
                          disabled={adminProfileSaving}
                          className="px-3.5 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 transition-colors"
                        >
                          Resend OTP
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setAdminProfileOtpStep("edit");
                            setAdminProfileOtpCode("");
                          }}
                          className="px-3 py-2 text-xs font-semibold text-slate-500 hover:text-slate-700"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </form>

                <ChangePasswordCard
                  expectedUserId={currentUser.id}
                  preferredRole="admin"
                />

                <AdminSignatureCard defaultName={currentUser.name} />
              </div>
            </div>
          </div>
        )}

        {/* ── Action Selection Modal (Deduction vs Increment) ────────────────── */}
        {actionSelectionEmp && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in duration-200">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden animate-in zoom-in-95 duration-200">
              <div className="bg-[#FF5800] px-6 py-4 flex items-center justify-between">
                <h3 className="text-white font-bold text-lg">Select Action</h3>
                <button
                  onClick={() => setActionSelectionEmp(null)}
                  className="text-[#FFE5D6] hover:text-white transition-colors"
                >
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
              <div className="p-8 space-y-4">
                <button
                  onClick={() => {
                    setSalaryIncreaseEmp(actionSelectionEmp);
                    setActionSelectionEmp(null);
                  }}
                  className="w-full flex items-center gap-4 p-4 rounded-xl border-2 border-[#FFF4EE] hover:border-[#FFAC80]/40 hover:bg-[#FFF4EE] transition-all group"
                >
                  <div className="w-12 h-12 bg-[#FFE5D6] rounded-lg flex items-center justify-center text-[#FF5800] group-hover:scale-110 transition-transform">
                    <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
                    </svg>
                  </div>
                  <div className="text-left">
                    <div className="font-bold text-gray-900">Increment Salary</div>
                    <div className="text-xs text-gray-500">Apply percentage or fixed ₹ increase</div>
                  </div>
                </button>

                <button
                  onClick={() => {
                    setDeductionEmp(actionSelectionEmp);
                    setActionSelectionEmp(null);
                  }}
                  className="w-full flex items-center gap-4 p-4 rounded-xl border-2 border-rose-50 hover:border-rose-100 hover:bg-rose-50 transition-all group"
                >
                  <div className="w-12 h-12 bg-rose-100 rounded-lg flex items-center justify-center text-rose-600 group-hover:scale-110 transition-transform">
                    <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 17h8m0 0v-8m0 8l-8-8-4 4-6-6" />
                    </svg>
                  </div>
                  <div className="text-left">
                    <div className="font-bold text-gray-900">Make Deductions</div>
                    <div className="text-xs text-gray-500">Apply penalty or other deduction</div>
                  </div>
                </button>

                <button
                  onClick={() => {
                    setReimbursementEmp(actionSelectionEmp);
                    setActionSelectionEmp(null);
                  }}
                  className="w-full flex items-center gap-4 p-4 rounded-xl border-2 border-emerald-50 hover:border-emerald-100 hover:bg-emerald-50 transition-all group"
                >
                  <div className="w-12 h-12 bg-emerald-100 rounded-lg flex items-center justify-center text-emerald-600 group-hover:scale-110 transition-transform">
                    <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v12m6-6H6" />
                    </svg>
                  </div>
                  <div className="text-left">
                    <div className="font-bold text-gray-900">Make Reimbursement</div>
                    <div className="text-xs text-gray-500">Add incentive/telephone/allowance</div>
                  </div>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ── Reimbursement Modal ───────────────────────────────────────────── */}
        {reimbursementEmp && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in duration-200">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden animate-in zoom-in-95 duration-200">
              <div className="bg-emerald-600 px-6 py-4 flex items-center justify-between">
                <h3 className="text-white font-bold text-lg">Add Reimbursement</h3>
                <button
                  onClick={() => setReimbursementEmp(null)}
                  className="text-emerald-100 hover:text-white transition-colors"
                >
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
              <div className="p-6">
                <div className="flex items-center gap-4 mb-6 p-4 bg-gray-50 rounded-xl">
                  <div className="w-12 h-12 bg-emerald-100 rounded-full flex items-center justify-center text-emerald-700 font-bold text-xl">
                    {reimbursementEmp.employeeName?.[0]}
                  </div>
                  <div>
                    <div className="font-bold text-gray-900">{reimbursementEmp.employeeName}</div>
                    <div className="text-sm text-gray-500">{reimbursementEmp.monthLabel}</div>
                  </div>
                </div>

                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-2 bg-gray-100 p-1 rounded-xl">
                    <button
                      type="button"
                      onClick={() => setReimbursementMode("amount")}
                      className={`py-2 rounded-lg text-xs font-bold transition-colors ${
                        reimbursementMode === "amount"
                          ? "bg-white text-emerald-700 shadow-sm"
                          : "text-gray-600 hover:text-gray-900"
                      }`}
                    >
                      Fixed Amount (₹)
                    </button>
                    <button
                      type="button"
                      onClick={() => setReimbursementMode("percent")}
                      className={`py-2 rounded-lg text-xs font-bold transition-colors ${
                        reimbursementMode === "percent"
                          ? "bg-white text-emerald-700 shadow-sm"
                          : "text-gray-600 hover:text-gray-900"
                      }`}
                    >
                      Percentage (%)
                    </button>
                  </div>

                  <div>
                    <label className="block text-sm font-semibold text-gray-700 mb-1.5">
                      {reimbursementMode === "percent"
                        ? "Percentage of Gross Salary to Add (%)"
                        : "Amount to Add (₹)"}
                    </label>
                    <input
                      type="number"
                      autoFocus
                      min={0}
                      step="any"
                      value={reimbursementAmount || ""}
                      onChange={(e) => setReimbursementAmount(Number(e.target.value))}
                      placeholder={reimbursementMode === "percent" ? "e.g. 5" : "e.g. 1000"}
                      className="w-full px-4 py-3 border border-gray-200 rounded-xl text-gray-900 font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-transparent transition-all"
                    />
                    {reimbursementMode === "percent" && reimbursementAmount > 0 && (() => {
                      const baseRef = reimbursementEmp.master?.total ?? reimbursementEmp.earnings?.grossSalary ?? reimbursementEmp.basicSalary ?? 0;
                      const previewRs = computePercentageOrFixedAmount({
                        baseAmount: baseRef,
                        mode: "percent",
                        value: reimbursementAmount,
                      });
                      return (
                        <div className="mt-1.5 text-xs text-emerald-700 font-semibold">
                          Calculated addition: +₹{previewRs.toLocaleString("en-IN")} ({reimbursementAmount}% of ₹{baseRef.toLocaleString("en-IN")})
                        </div>
                      );
                    })()}
                  </div>
                  <div>
                    <label className="block text-sm font-semibold text-gray-700 mb-1.5">Reason for Addition</label>
                    <input
                      type="text"
                      value={reimbursementReason}
                      onChange={(e) => setReimbursementReason(e.target.value)}
                      placeholder='e.g. Incentive / Telephone / Bonus'
                      className="w-full px-4 py-3 border border-gray-200 rounded-xl text-gray-900 font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-transparent transition-all"
                    />
                  </div>

                  <div className="flex gap-3 pt-2">
                    <button
                      onClick={() => setReimbursementEmp(null)}
                      className="flex-1 px-4 py-3 border border-gray-200 rounded-xl text-gray-600 font-bold hover:bg-gray-50 transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      disabled={isUpdatingReimbursement || !reimbursementAmount || reimbursementAmount <= 0 || !reimbursementReason}
                      onClick={async () => {
                        if (!reimbursementEmp) return;
                        const baseRef = reimbursementEmp.master?.total ?? reimbursementEmp.earnings?.grossSalary ?? reimbursementEmp.basicSalary ?? 0;
                        const finalAmount = computePercentageOrFixedAmount({
                          baseAmount: baseRef,
                          mode: reimbursementMode,
                          value: reimbursementAmount,
                        });
                        if (finalAmount <= 0) return;
                        const finalReason =
                          reimbursementMode === "percent"
                            ? `${reimbursementReason.trim()} (${reimbursementAmount}%)`
                            : reimbursementReason.trim();
                        setIsUpdatingReimbursement(true);
                        try {
                          const base = buildPayslipOverrideBase(reimbursementEmp);
                          const updatedOverrides = {
                            ...base,
                            reimbursements: [...(base.reimbursements ?? []), { amount: finalAmount, reason: finalReason }],
                          };

                          const res = await fetch("/api/payslip-overrides", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              recordId: reimbursementEmp.id,
                              employeeName: reimbursementEmp.employeeName,
                              monthLabel: reimbursementEmp.monthLabel,
                              overrides: updatedOverrides,
                            }),
                          });

                          const data = await res.json().catch(() => ({}));
                          if (res.ok) {
                            const empNameLabel = reimbursementEmp.employeeName;
                            setReimbursementEmp(null);
                            setReimbursementAmount(0);
                            setReimbursementReason("");
                            await fetchPayslipGroups();
                            setPayslipEmailMsg({
                              type: data.emailSent ? "success" : "error",
                              text: data.emailSent
                                ? `Reimbursement applied for ${empNameLabel} and notification email sent to ${data.emailRecipient || "employee"}.`
                                : `Reimbursement applied for ${empNameLabel}, but email failed: ${data.emailError || "SMTP not sent"}.`,
                            });
                          } else {
                            alert(data.error || "Failed to save reimbursement");
                          }
                        } catch {
                          alert("An error occurred while saving reimbursement");
                        } finally {
                          setIsUpdatingReimbursement(false);
                        }
                      }}
                      className="flex-1 px-4 py-3 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold rounded-xl shadow-lg shadow-emerald-200 transition-all active:scale-95"
                    >
                      {isUpdatingReimbursement ? "Saving..." : "Apply Reimbursement"}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ── Deduction Modal ──────────────────────────────────────────────── */}
        {deductionEmp && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in duration-200">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden animate-in zoom-in-95 duration-200">
              <div className="bg-rose-600 px-6 py-4 flex items-center justify-between">
                <h3 className="text-white font-bold text-lg">Apply Deduction</h3>
                <button
                  onClick={() => setDeductionEmp(null)}
                  className="text-rose-100 hover:text-white transition-colors"
                >
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
              <div className="p-6">
                <div className="flex items-center gap-4 mb-6 p-4 bg-gray-50 rounded-xl">
                  <div className="w-12 h-12 bg-rose-100 rounded-full flex items-center justify-center text-rose-600 font-bold text-xl">
                    {deductionEmp.employeeName?.[0]}
                  </div>
                  <div>
                    <div className="font-bold text-gray-900">{deductionEmp.employeeName}</div>
                    <div className="text-sm text-gray-500">{deductionEmp.monthLabel}</div>
                  </div>
                </div>

                <div className="space-y-4">
                  {(() => {
                    const matchedUser = employees.find(
                      (e) => normalizeName(e.name ?? "") === normalizeName(deductionEmp.employeeName)
                    );
                    const existingList = matchedUser?.deductions ?? [];
                    if (existingList.length === 0) return null;
                    return (
                      <div className="bg-gray-50 border border-gray-200 rounded-xl p-3 space-y-2">
                        <div className="text-xs font-bold text-gray-600 uppercase tracking-wider">Active Deductions</div>
                        {existingList.map((d, idx) => (
                          <div key={idx} className="flex items-center justify-between text-xs bg-white px-3 py-2 rounded-lg border border-gray-100">
                            <div>
                              <span className="font-bold text-rose-600">₹{Number(d.amount || 0).toLocaleString("en-IN")}</span>
                              <span className="text-gray-600 ml-2">{d.reason}</span>
                            </div>
                            <button
                              type="button"
                              disabled={isUpdatingDeductions}
                              onClick={async () => {
                                if (!matchedUser) return;
                                setIsUpdatingDeductions(true);
                                try {
                                  const nextDeductions = existingList.filter((_, i) => i !== idx);
                                  const res = await fetch("/api/users", {
                                    method: "PATCH",
                                    headers: { "Content-Type": "application/json" },
                                    body: JSON.stringify({
                                      userId: matchedUser.id,
                                      deductions: nextDeductions,
                                    }),
                                  });
                                  const data = await res.json().catch(() => ({}));
                                  if (res.ok) {
                                    await fetchEmployees();
                                    await fetchPayslipGroups();
                                    setPayslipEmailMsg({
                                      type: data.emailSent ? "success" : "error",
                                      text: data.emailSent
                                        ? `Deduction removed for ${matchedUser.name} and notification email sent to ${data.emailRecipient || matchedUser.email}.`
                                        : `Deduction removed for ${matchedUser.name}, but email failed: ${data.emailError || "SMTP not sent"}.`,
                                    });
                                  }
                                } finally {
                                  setIsUpdatingDeductions(false);
                                }
                              }}
                              className="text-rose-500 hover:text-rose-700 font-semibold"
                            >
                              Remove
                            </button>
                          </div>
                        ))}
                      </div>
                    );
                  })()}
                  <div className="grid grid-cols-2 gap-2 bg-gray-100 p-1 rounded-xl">
                    <button
                      type="button"
                      onClick={() => setDeductionMode("amount")}
                      className={`py-2 rounded-lg text-xs font-bold transition-colors ${
                        deductionMode === "amount"
                          ? "bg-white text-rose-700 shadow-sm"
                          : "text-gray-600 hover:text-gray-900"
                      }`}
                    >
                      Fixed Amount (₹)
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeductionMode("percent")}
                      className={`py-2 rounded-lg text-xs font-bold transition-colors ${
                        deductionMode === "percent"
                          ? "bg-white text-rose-700 shadow-sm"
                          : "text-gray-600 hover:text-gray-900"
                      }`}
                    >
                      Percentage (%)
                    </button>
                  </div>

                  <div>
                    <label className="block text-sm font-semibold text-gray-700 mb-1.5">
                      {deductionMode === "percent"
                        ? "Percentage of Package to Deduct (%)"
                        : "Amount to Deduct (₹)"}
                    </label>
                    <input
                      type="number"
                      autoFocus
                      min={0}
                      step="any"
                      value={deductionAmount || ""}
                      onChange={(e) => setDeductionAmount(Number(e.target.value))}
                      placeholder={deductionMode === "percent" ? "e.g. 5" : "e.g. 500"}
                      className="w-full px-4 py-3 border border-gray-200 rounded-xl text-gray-900 font-medium focus:outline-none focus:ring-2 focus:ring-rose-500 focus:border-transparent transition-all"
                    />
                    {deductionMode === "percent" && deductionAmount > 0 && (() => {
                      const baseRef = deductionEmp.master?.total ?? deductionEmp.earnings?.grossSalary ?? deductionEmp.basicSalary ?? 0;
                      const previewRs = computePercentageOrFixedAmount({
                        baseAmount: baseRef,
                        mode: "percent",
                        value: deductionAmount,
                      });
                      return (
                        <div className="mt-1.5 text-xs text-rose-700 font-semibold">
                          Calculated deduction: -₹{previewRs.toLocaleString("en-IN")} ({deductionAmount}% of ₹{baseRef.toLocaleString("en-IN")})
                        </div>
                      );
                    })()}
                  </div>
                  <div>
                    <label className="block text-sm font-semibold text-gray-700 mb-1.5">Reason for Deduction</label>
                    <input
                      type="text"
                      value={deductionReason}
                      onChange={(e) => setDeductionReason(e.target.value)}
                      placeholder="e.g. Penalty for late arrival"
                      className="w-full px-4 py-3 border border-gray-200 rounded-xl text-gray-900 font-medium focus:outline-none focus:ring-2 focus:ring-rose-500 focus:border-transparent transition-all"
                    />
                  </div>

                  <div className="flex gap-3 pt-2">
                    <button
                      onClick={() => setDeductionEmp(null)}
                      className="flex-1 px-4 py-3 border border-gray-200 rounded-xl text-gray-600 font-bold hover:bg-gray-50 transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      disabled={isUpdatingDeductions || !deductionAmount || deductionAmount <= 0 || !deductionReason}
                      onClick={async () => {
                        const matchedUser = employees.find(e =>
                          normalizeName(e.name ?? "") === normalizeName(deductionEmp.employeeName)
                        );
                        if (!matchedUser) {
                          alert("Could not find registered user for this employee.");
                          return;
                        }

                        const baseRef = deductionEmp.master?.total ?? deductionEmp.earnings?.grossSalary ?? deductionEmp.basicSalary ?? 0;
                        const finalAmount = computePercentageOrFixedAmount({
                          baseAmount: baseRef,
                          mode: deductionMode,
                          value: deductionAmount,
                        });
                        if (finalAmount <= 0) return;
                        const finalReason =
                          deductionMode === "percent"
                            ? `${deductionReason.trim()} (${deductionAmount}%)`
                            : deductionReason.trim();

                        setIsUpdatingDeductions(true);
                        try {
                          const currentDeductions = matchedUser.deductions ?? [];
                          const newDeductions = [...currentDeductions, { amount: finalAmount, reason: finalReason }];
                          
                          const res = await fetch("/api/users", {
                            method: "PATCH",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              userId: matchedUser.id,
                              deductions: newDeductions,
                            }),
                          });

                          const data = await res.json().catch(() => ({}));
                          if (res.ok) {
                            setDeductionEmp(null);
                            setDeductionAmount(0);
                            setDeductionReason("");
                            await fetchEmployees();
                            await fetchPayslipGroups();
                            setPayslipEmailMsg({
                              type: data.emailSent ? "success" : "error",
                              text: data.emailSent
                                ? `Deduction applied for ${matchedUser.name} and notification email sent to ${data.emailRecipient || matchedUser.email}.`
                                : `Deduction applied for ${matchedUser.name}, but email failed: ${data.emailError || "SMTP not sent"}.`,
                            });
                          } else {
                            alert(data.error || "Failed to apply deduction");
                          }
                        } catch (err) {
                          alert("An error occurred while applying deduction");
                        } finally {
                          setIsUpdatingDeductions(false);
                        }
                      }}
                      className="flex-1 px-4 py-3 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-bold rounded-xl shadow-lg shadow-rose-200 transition-all active:scale-95"
                    >
                      {isUpdatingDeductions ? "Saving..." : "Apply Deduction"}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ── Edit Payslip Modal ────────────────────────────────────────── */}
        {editingPayslip && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in duration-200">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl overflow-hidden animate-in zoom-in-95 duration-200">
              <div className="bg-amber-600 px-6 py-4 flex items-center justify-between">
                <div>
                  <h3 className="text-white font-bold text-lg">Edit Payslip Details</h3>
                  <p className="text-amber-100 text-xs">{editingPayslip.employeeName} • {editingPayslip.monthLabel}</p>
                </div>
                <button
                  onClick={() => setEditingPayslip(null)}
                  className="text-amber-100 hover:text-white transition-colors"
                >
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
              
              <div className="p-6 grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* Earnings */}
                <div className="space-y-4">
                  <h4 className="text-sm font-bold text-gray-900 border-b pb-2 flex items-center gap-2">
                    <div className="w-2 h-2 bg-green-500 rounded-full"></div>
                    Earnings (Actual)
                  </h4>
                  <div className="grid grid-cols-1 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-gray-500 mb-1">Basic Salary</label>
                      <input
                        type="number"
                        value={payslipEditForm.basic}
                        onChange={(e) => setPayslipEditForm({ ...payslipEditForm, basic: Number(e.target.value) })}
                        className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-gray-500 mb-1">HRA</label>
                      <input
                        type="number"
                        value={payslipEditForm.hra}
                        onChange={(e) => setPayslipEditForm({ ...payslipEditForm, hra: Number(e.target.value) })}
                        className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-gray-500 mb-1">Other Allowances</label>
                      <input
                        type="number"
                        value={payslipEditForm.other}
                        onChange={(e) => setPayslipEditForm({ ...payslipEditForm, other: Number(e.target.value) })}
                        className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 focus:outline-none"
                      />
                    </div>
                  </div>
                </div>

                {/* Deductions */}
                <div className="space-y-4">
                  <h4 className="text-sm font-bold text-gray-900 border-b pb-2 flex items-center gap-2">
                    <div className="w-2 h-2 bg-rose-500 rounded-full"></div>
                    Deductions
                  </h4>
                  <div className="grid grid-cols-1 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-gray-500 mb-1">Professional Tax (PT)</label>
                      <input
                        type="number"
                        value={payslipEditForm.pt}
                        onChange={(e) => setPayslipEditForm({ ...payslipEditForm, pt: Number(e.target.value) })}
                        className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-gray-500 mb-1">Absent Deduction (LOP)</label>
                      <input
                        type="number"
                        value={payslipEditForm.absentDeduction}
                        onChange={(e) => setPayslipEditForm({ ...payslipEditForm, absentDeduction: Number(e.target.value) })}
                        className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-gray-500 mb-1">Other Deductions / Penalties</label>
                      <input
                        type="number"
                        value={payslipEditForm.otherDeductions}
                        onChange={(e) => setPayslipEditForm({ ...payslipEditForm, otherDeductions: Number(e.target.value) })}
                        className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-amber-500 focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Summary */}
              <div className="bg-gray-50 px-6 py-4 border-t flex items-center justify-between">
                <div>
                  <div className="text-xs text-gray-500 font-medium">NEW ESTIMATED NET SALARY</div>
                  <div className="text-xl font-bold text-[#FF5800]">
                    ₹{(
                      payslipEditForm.basic + 
                      payslipEditForm.hra + 
                      payslipEditForm.other - 
                      payslipEditForm.pt - 
                      payslipEditForm.absentDeduction - 
                      payslipEditForm.otherDeductions
                    ).toLocaleString("en-IN")}
                  </div>
                </div>
                <div className="flex gap-3">
                  <button
                    onClick={() => setEditingPayslip(null)}
                    className="px-4 py-2 text-sm font-bold text-gray-600 hover:text-gray-800 transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    disabled={isSavingPayslipEdit}
                    onClick={async () => {
                      setIsSavingPayslipEdit(true);
                      try {
                        const existingReimbursements = Array.isArray((editingPayslip as any)?.overrides?.reimbursements)
                          ? (editingPayslip as any).overrides.reimbursements
                          : [];
                        const res = await fetch("/api/payslip-overrides", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            recordId: editingPayslip.id,
                            employeeName: editingPayslip.employeeName,
                            monthLabel: editingPayslip.monthLabel,
                            overrides: {
                              ...payslipEditForm,
                              reimbursements: existingReimbursements,
                            },
                          }),
                        });

                        const data = await res.json().catch(() => ({}));
                        if (res.ok) {
                          const empLabel = editingPayslip.employeeName;
                          setEditingPayslip(null);
                          await fetchPayslipGroups();
                          if (data.emailRecipient || data.emailError) {
                            setPayslipEmailMsg({
                              type: data.emailSent ? "success" : "error",
                              text: data.emailSent
                                ? `Payslip updated for ${empLabel} and notification email sent to ${data.emailRecipient}.`
                                : `Payslip updated for ${empLabel}, but email failed: ${data.emailError}.`,
                            });
                          }
                        } else {
                          alert(data.error || "Failed to save override");
                        }
                      } catch (err) {
                        alert("An error occurred while saving");
                      } finally {
                        setIsSavingPayslipEdit(false);
                      }
                    }}
                    className="px-6 py-2 bg-amber-600 hover:bg-amber-700 text-white text-sm font-bold rounded-xl shadow-lg shadow-amber-200 transition-all active:scale-95 disabled:opacity-50"
                  >
                    {isSavingPayslipEdit ? "Saving..." : "Save Changes"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ── Salary Increase Modal ────────────────────────────────────────── */}
        {salaryIncreaseEmp && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in duration-200">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden animate-in zoom-in-95 duration-200">
              <div className="bg-[#FF5800] px-6 py-4 flex items-center justify-between">
                <h3 className="text-white font-bold text-lg">Update Salary Package</h3>
                <button
                  onClick={() => setSalaryIncreaseEmp(null)}
                  className="text-[#FFE5D6] hover:text-white transition-colors"
                >
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
              <div className="p-6">
                <div className="flex flex-col gap-4 mb-6 p-4 bg-gray-50 rounded-xl">
                  <div className="flex items-center gap-4">
                    <div className="w-12 h-12 bg-[#FFE5D6] rounded-full flex items-center justify-center text-[#FF5800] font-bold text-xl">
                      {salaryIncreaseEmp.employeeName?.[0]}
                    </div>
                    <div>
                      <div className="font-bold text-gray-900">{salaryIncreaseEmp.employeeName}</div>
                      <div className="text-sm text-gray-500">Current Total: ₹{(salaryIncreaseEmp.master?.total ?? salaryIncreaseEmp.basicSalary).toLocaleString()}</div>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-[10px] text-gray-500 uppercase font-bold tracking-wider">
                    <div className="bg-white p-2 rounded border border-gray-100">Basic: ₹{salaryIncreaseEmp.master?.basic.toLocaleString()}</div>
                    <div className="bg-white p-2 rounded border border-gray-100">HRA: ₹{salaryIncreaseEmp.master?.hra.toLocaleString()}</div>
                    <div className="bg-white p-2 rounded border border-gray-100">Other: ₹{salaryIncreaseEmp.master?.other.toLocaleString()}</div>
                  </div>
                </div>

                {(() => {
                  const baseBasic = salaryIncreaseEmp.master?.basic ?? salaryIncreaseEmp.basicSalary ?? 0;
                  const baseHra = salaryIncreaseEmp.master?.hra ?? 0;
                  const baseOther = salaryIncreaseEmp.master?.other ?? 0;
                  const currentTotal = salaryIncreaseEmp.master?.total ?? (baseBasic + baseHra + baseOther);
                  const adj = computeAdjustedSalaryPackage({
                    currentTotal,
                    direction: "increment",
                    mode: salaryAdjustMode,
                    value: salaryIncreasePercent,
                  });
                  const previewScaled = scaleSalaryComponents(
                    baseBasic,
                    baseHra,
                    baseOther,
                    adj.newTotal,
                    Boolean(salaryIncreaseEmp.isDirect)
                  );
                  const canApply = !isUpdatingSalary && salaryIncreasePercent > 0 && adj.newTotal > 0;

                  return (
                    <div className="space-y-4">
                      {/* Mode Toggle: Percentage (%) vs Fixed Amount (₹) */}
                      <div className="grid grid-cols-2 gap-2 bg-gray-100 p-1 rounded-xl">
                        <button
                          type="button"
                          onClick={() => setSalaryAdjustMode("percent")}
                          className={`py-2 rounded-lg text-xs font-bold transition-colors ${
                            salaryAdjustMode === "percent"
                              ? "bg-white text-[#B83D00] shadow-sm"
                              : "text-gray-600 hover:text-gray-900"
                          }`}
                        >
                          By Percentage (%)
                        </button>
                        <button
                          type="button"
                          onClick={() => setSalaryAdjustMode("amount")}
                          className={`py-2 rounded-lg text-xs font-bold transition-colors ${
                            salaryAdjustMode === "amount"
                              ? "bg-white text-[#B83D00] shadow-sm"
                              : "text-gray-600 hover:text-gray-900"
                          }`}
                        >
                          By Fixed Amount (₹)
                        </button>
                      </div>

                      <div>
                        <label className="block text-sm font-semibold text-gray-700 mb-1.5">
                          Increase salary package by{" "}
                          {salaryAdjustMode === "percent" ? "percentage (%)" : "amount (₹)"}
                        </label>
                        <div className="relative">
                          <input
                            type="number"
                            autoFocus
                            min={0}
                            step="any"
                            value={salaryIncreasePercent || ""}
                            onChange={(e) => setSalaryIncreasePercent(Number(e.target.value))}
                            placeholder={salaryAdjustMode === "percent" ? "e.g. 10" : "e.g. 5000"}
                            className="w-full pl-4 pr-12 py-3 border border-gray-200 rounded-xl text-gray-900 font-medium focus:outline-none focus:ring-2 focus:ring-[#FF5800] focus:border-transparent transition-all"
                          />
                          <div className="absolute right-4 top-1/2 -translate-y-1/2 text-gray-400 font-bold">
                            {salaryAdjustMode === "percent" ? "%" : "₹"}
                          </div>
                        </div>
                      </div>

                      {salaryIncreasePercent > 0 && (
                        <div className="bg-[#FFF4EE] border border-[#FFAC80]/40 rounded-xl p-4 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs sm:text-sm font-medium text-[#B83D00]">
                              New Total (+₹{adj.delta.toLocaleString("en-IN")} • +{adj.effectivePercent}%):
                            </span>
                            <span className="font-bold text-lg text-[#B83D00]">
                              ₹{adj.newTotal.toLocaleString("en-IN")}
                            </span>
                          </div>
                          <div className="grid grid-cols-3 gap-2 text-[10px] text-gray-700 font-semibold pt-1 border-t border-black/10">
                            <div>Basic: ₹{previewScaled.basic.toLocaleString("en-IN")}</div>
                            <div>HRA: ₹{previewScaled.hra.toLocaleString("en-IN")}</div>
                            <div>Other: ₹{previewScaled.other.toLocaleString("en-IN")}</div>
                          </div>
                        </div>
                      )}

                      <div className="flex gap-3 pt-2">
                        <button
                          onClick={() => setSalaryIncreaseEmp(null)}
                          className="flex-1 px-4 py-3 border border-gray-200 rounded-xl text-gray-600 font-bold hover:bg-gray-50 transition-colors"
                        >
                          Cancel
                        </button>
                        <button
                          disabled={!canApply}
                          onClick={async () => {
                            const matchedUser = employees.find(e =>
                              normalizeName(e.name ?? "") === normalizeName(salaryIncreaseEmp.employeeName)
                            );
                            if (!matchedUser) {
                              alert("Could not find registered user for this employee.");
                              return;
                            }

                            setIsUpdatingSalary(true);
                            try {
                              const res = await fetch("/api/users", {
                                method: "PATCH",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                  userId: matchedUser.id,
                                  basicSalary: previewScaled.basic,
                                  hra: previewScaled.hra,
                                  otherAllowances: previewScaled.other,
                                  salary: adj.newTotal,
                                  totalLeaves: matchedUser.totalLeaves,
                                }),
                              });

                              const data = await res.json().catch(() => ({}));
                              if (res.ok) {
                                setSalaryIncreaseEmp(null);
                                setSalaryIncreasePercent(0);
                                await fetchEmployees();
                                await fetchPayslipGroups();
                                setPayslipEmailMsg({
                                  type: data.emailSent ? "success" : "error",
                                  text: data.emailSent
                                    ? `Salary increment applied for ${matchedUser.name} and notification email sent to ${data.emailRecipient || matchedUser.email}.`
                                    : `Salary increment applied for ${matchedUser.name}, but email failed: ${data.emailError || "SMTP not sent"}.`,
                                });
                              } else {
                                alert(data.error || "Failed to update salary");
                              }
                            } catch {
                              alert("An error occurred while updating salary");
                            } finally {
                              setIsUpdatingSalary(false);
                            }
                          }}
                          className="flex-1 px-4 py-3 bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-50 text-white font-bold rounded-xl shadow-lg shadow-[#FF5800]/20 transition-all active:scale-95"
                        >
                          {isUpdatingSalary ? "Updating..." : "Apply Increment"}
                        </button>
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>
          </div>
        )}

        {/* ── Context Menu ────────────────────────────────────────────────── */}
        {contextMenu && (
          <div
            className="fixed z-[100] bg-white border border-gray-200 rounded-lg shadow-xl py-1 w-48 animate-in fade-in zoom-in-95 duration-100"
            style={{ top: contextMenu.y, left: contextMenu.x }}
          >
            <button
              onClick={() => {
                setConfirmingRoleChange(contextMenu.user);
                setContextMenu(null);
              }}
              className="w-full text-left px-4 py-2 text-sm text-gray-700 hover:bg-[#FFF4EE] hover:text-[#FF5800] flex items-center gap-2"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
              </svg>
              {contextMenu.user.role === "admin" ? "Make Employee" : "Make Admin"}
            </button>
          </div>
        )}

        {/* ── Confirm Role Change Modal ─────────────────────────────────────────── */}
        {confirmingRoleChange && (
          <div className="fixed inset-0 z-[110] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in duration-200">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden animate-in zoom-in-95 duration-200">
              <div className="p-6 sm:p-8">
                <div className={`w-16 h-16 ${confirmingRoleChange.role === "admin" ? "bg-amber-100 text-amber-600" : "bg-[#FFE5D6] text-[#FF5800]"} rounded-full flex items-center justify-center mx-auto mb-4`}>
                  <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
                  </svg>
                </div>
                <h3 className="text-xl font-bold text-gray-900 text-center mb-2">
                  {confirmingRoleChange.role === "admin" ? "Demote to Employee?" : "Promote to Admin?"}
                </h3>
                <p className="text-sm text-gray-500 text-center mb-8">
                  {confirmingRoleChange.role === "admin" 
                    ? `Are you sure you want to demote ${confirmingRoleChange.name} to employee? Their admin access will be revoked.`
                    : `Are you sure you want to promote ${confirmingRoleChange.name} to admin? They will have full access to the HR portal.`}
                </p>
                <div className="flex gap-3">
                  <button
                    onClick={() => setConfirmingRoleChange(null)}
                    disabled={isUpdatingRole}
                    className="flex-1 px-4 py-2.5 border border-gray-200 rounded-xl text-gray-600 font-bold hover:bg-gray-50 transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => changeRole(confirmingRoleChange.id, confirmingRoleChange.role === "admin" ? "employee" : "admin")}
                    disabled={isUpdatingRole}
                    className={`flex-1 px-4 py-2.5 ${confirmingRoleChange.role === "admin" ? "bg-amber-600 hover:bg-amber-700 shadow-amber-200" : "bg-[#FF5800] hover:bg-[#E04D00] shadow-[#FF5800]/20"} disabled:opacity-50 text-white font-bold rounded-xl shadow-lg transition-all active:scale-95`}
                  >
                    {isUpdatingRole ? "Updating..." : "Confirm"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ── Edit Employee Salary & Leaves Modal ───────────────────────────── */}
        {editingUser && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">
              <div className="bg-[#FF5800] px-6 py-4 flex items-center justify-between">
                <div>
                  <h3 className="text-white font-bold text-lg">Edit Salary &amp; Leaves</h3>
                  <p className="text-[#FFE5D6] text-xs">{editingUser.name}</p>
                </div>
                <button
                  onClick={() => setEditingUser(null)}
                  className="text-[#FFE5D6] hover:text-white transition-colors"
                >
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
              <div className="p-6 space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-gray-600 mb-1">Basic Salary (₹)</label>
                  <input
                    type="number"
                    min={0}
                    value={editingUser.basicSalary}
                    onChange={(e) => {
                      const basicSalary = Math.max(0, Number(e.target.value) || 0);
                      setEditingUser({
                        ...editingUser,
                        basicSalary,
                        salary: basicSalary + editingUser.hra + editingUser.otherAllowances,
                      });
                    }}
                    className="w-full px-3.5 py-2.5 border border-gray-200 rounded-xl text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-gray-600 mb-1">HRA (₹)</label>
                    <input
                      type="number"
                      min={0}
                      value={editingUser.hra}
                      onChange={(e) => {
                        const hra = Math.max(0, Number(e.target.value) || 0);
                        setEditingUser({
                          ...editingUser,
                          hra,
                          salary: editingUser.basicSalary + hra + editingUser.otherAllowances,
                        });
                      }}
                      className="w-full px-3.5 py-2.5 border border-gray-200 rounded-xl text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-gray-600 mb-1">Other Allowances (₹)</label>
                    <input
                      type="number"
                      min={0}
                      value={editingUser.otherAllowances}
                      onChange={(e) => {
                        const otherAllowances = Math.max(0, Number(e.target.value) || 0);
                        setEditingUser({
                          ...editingUser,
                          otherAllowances,
                          salary: editingUser.basicSalary + editingUser.hra + otherAllowances,
                        });
                      }}
                      className="w-full px-3.5 py-2.5 border border-gray-200 rounded-xl text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                    />
                  </div>
                </div>
                <div className="bg-[#FFF4EE] border border-[#FFAC80]/40 rounded-xl px-4 py-2.5 flex items-center justify-between text-sm">
                  <span className="font-medium text-[#B83D00]">Total Monthly Gross</span>
                  <span className="font-bold text-[#121214]">
                    ₹{(editingUser.basicSalary + editingUser.hra + editingUser.otherAllowances).toLocaleString("en-IN")}
                  </span>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-600 mb-1">Annual Leave Limit</label>
                  <input
                    type="number"
                    min={0}
                    value={editingUser.totalLeaves}
                    onChange={(e) =>
                      setEditingUser({ ...editingUser, totalLeaves: Math.max(0, Number(e.target.value) || 0) })
                    }
                    className="w-full px-3.5 py-2.5 border border-gray-200 rounded-xl text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                  />
                </div>
                <div className="flex gap-3 pt-2">
                  <button
                    onClick={() => setEditingUser(null)}
                    disabled={savingUser}
                    className="flex-1 px-4 py-2.5 border border-gray-200 rounded-xl text-gray-600 font-bold hover:bg-gray-50 transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={saveUser}
                    disabled={savingUser}
                    className="flex-1 px-4 py-2.5 bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-50 text-white font-bold rounded-xl shadow-lg shadow-[#FF5800]/20 transition-all"
                  >
                    {savingUser ? "Saving..." : "Save Changes"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ── Employee Leave Details Pop-Up Modal ──────────────────────────── */}
        {selectedLeaveDetail && (() => {
          const emp = employees.find((e) => e.id === selectedLeaveDetail.userId);
          const clickedLeave = selectedLeaveDetail.leave;
          const targetYear = clickedLeave?.fromDate
            ? new Date(clickedLeave.fromDate + "T00:00:00").getFullYear()
            : new Date().getFullYear();
          const stats = emp
            ? calculateEmployeeLeaveStats({
                employeeName: emp.name,
                userId: emp.id,
                userTotalLeaves: emp.totalLeaves,
                policies,
                monthlyAttendance,
                leaveRequests: leaves,
                targetYear,
              })
            : null;
          const empLeavesList = leaves
            .filter((l) => !l.adminHidden && l.userId === selectedLeaveDetail.userId)
            .sort((a, b) => new Date(b.fromDate).getTime() - new Date(a.fromDate).getTime());
          const totalAbsentDays = emp
            ? monthlyAttendance
                .filter((m) => new Date("01 " + m.monthLabel).getFullYear() === targetYear)
                .reduce((sum, m) => {
                  const rec = (m.records || []).find(
                    (r) => normalizeName(r.employeeName) === normalizeName(emp.name)
                  );
                  return sum + (Number(rec?.absent) || 0);
                }, 0)
            : 0;
          const clickedWorkingDays = clickedLeave
            ? getLeaveDays(
                clickedLeave.fromDate,
                clickedLeave.toDate,
                policies?.bankHolidays ?? [],
                policies?.companyHolidays ?? []
              ).filter((d) => d.type === "normal").length
            : 0;

          return (
            <div
              className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#121214]/60 backdrop-blur-sm animate-fade"
              onClick={() => setSelectedLeaveDetail(null)}
            >
              <div
                className="bg-white rounded-3xl shadow-2xl w-full max-w-2xl overflow-hidden animate-modal max-h-[90vh] flex flex-col"
                onClick={(e) => e.stopPropagation()}
              >
                {/* Modal Header */}
                <div className="hris-banner px-6 py-5 text-white flex items-center justify-between shrink-0">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-12 h-12 rounded-2xl bg-[#FF5800] text-white font-extrabold text-lg flex items-center justify-center shadow-lg shrink-0">
                      {emp?.name?.[0]?.toUpperCase() || "E"}
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-lg sm:text-xl font-extrabold truncate">
                        {emp?.name || "Employee Details"}
                      </h3>
                      <p className="text-xs text-[#FFAC80] truncate mt-0.5">
                        {emp?.email || "—"} • Code: {(emp as any)?.employeeCode || "—"}
                        {emp?.designation ? ` • ${emp.designation}` : ""}
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={() => setSelectedLeaveDetail(null)}
                    className="w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center text-white transition-colors shrink-0"
                    aria-label="Close"
                  >
                    ✕
                  </button>
                </div>

                {/* Modal Body */}
                <div className="p-6 overflow-y-auto space-y-5">
                  {/* Employee Meta Pills */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div className="rounded-xl bg-[#F4F5F7] p-3">
                      <div className="text-slate-400 font-semibold uppercase text-[10px]">Department</div>
                      <div className="font-bold text-[#121214] mt-0.5 truncate">{emp?.department || "General"}</div>
                    </div>
                    <div className="rounded-xl bg-[#F4F5F7] p-3">
                      <div className="text-slate-400 font-semibold uppercase text-[10px]">Date of Joining</div>
                      <div className="font-bold text-[#121214] mt-0.5">{emp?.dateOfJoining || emp?.doj || "—"}</div>
                    </div>
                    <div className="rounded-xl bg-[#F4F5F7] p-3">
                      <div className="text-slate-400 font-semibold uppercase text-[10px]">Annual Taken ({targetYear})</div>
                      <div className="font-bold text-[#FF5800] mt-0.5">
                        {stats ? `${stats.annualTaken} / ${stats.annualLimit} d` : "—"}
                      </div>
                    </div>
                    <div className="rounded-xl bg-[#F4F5F7] p-3">
                      <div className="text-slate-400 font-semibold uppercase text-[10px]">Unpaid / LOP Days</div>
                      <div className={`font-bold mt-0.5 ${totalAbsentDays > 0 ? "text-rose-600" : "text-emerald-600"}`}>
                        {totalAbsentDays} day(s)
                      </div>
                    </div>
                  </div>

                  {/* Leave Balance Breakdown */}
                  {stats && (
                    <div>
                      <div className="flex items-center justify-between mb-2.5">
                        <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                          Remaining Leave Quotas ({targetYear})
                        </h4>
                        <span className="text-xs font-bold text-[#B83D00] bg-[#FFF4EE] px-2.5 py-0.5 rounded-full">
                          {stats.annualRemaining} / {stats.annualLimit} Annual Left
                        </span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        {[
                          { code: "PL", name: "Paid Leave", rem: stats.plRemaining, taken: stats.plTaken, limit: stats.plLimit },
                          { code: "SL", name: "Sick Leave", rem: stats.slRemaining, taken: stats.slTaken, limit: stats.slLimit },
                          { code: "CL", name: "Casual Leave", rem: stats.clRemaining, taken: stats.clTaken, limit: stats.clLimit },
                        ].map((q) => {
                          const empty = q.rem <= 0;
                          const pct = q.limit > 0 ? Math.min(100, Math.round((q.rem / q.limit) * 100)) : 0;
                          return (
                            <div
                              key={q.code}
                              className={`rounded-2xl border p-3.5 ${
                                empty ? "border-rose-200 bg-rose-50/50" : "border-slate-200 bg-white"
                              }`}
                            >
                              <div className="flex items-center justify-between">
                                <span className="text-[11px] font-bold uppercase text-slate-500">
                                  {q.code} — {q.name}
                                </span>
                                {empty && (
                                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-700">
                                    Empty
                                  </span>
                                )}
                              </div>
                              <div className={`text-xl font-extrabold mt-1 ${empty ? "text-rose-600" : "text-[#121214]"}`}>
                                {q.rem} <span className="text-xs font-normal text-slate-400">/ {q.limit} left</span>
                              </div>
                              <div className="text-[11px] text-slate-500 mt-0.5">{q.taken} used</div>
                              <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden mt-2">
                                <div
                                  className={`h-full rounded-full ${empty ? "bg-rose-400" : "bg-[#FF5800]"}`}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Clicked Request Spotlight */}
                  {clickedLeave && (
                    <div className="rounded-2xl border border-[#FFAC80]/60 bg-[#FFF4EE]/60 p-4 space-y-2.5">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold uppercase tracking-wider text-[#B83D00]">
                            Selected Request
                          </span>
                          <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${
                            clickedLeave.leaveType === "SL" ? "bg-blue-100 text-blue-700" :
                            clickedLeave.leaveType === "PL" ? "bg-green-100 text-green-700" :
                            clickedLeave.leaveType === "UL" ? "bg-amber-100 text-amber-800" :
                            "bg-purple-100 text-purple-700"
                          }`}>
                            {clickedLeave.leaveType === "UL" ? "Unpaid (UL)" : clickedLeave.leaveType || "Leave"}
                          </span>
                          <span className="text-xs font-bold text-slate-700">
                            {clickedLeave.fromDate} → {clickedLeave.toDate} ({clickedWorkingDays} working days)
                          </span>
                        </div>
                        <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold capitalize ${
                          clickedLeave.status === "approved"
                            ? "bg-emerald-100 text-emerald-700"
                            : clickedLeave.status === "rejected"
                            ? "bg-rose-100 text-rose-600"
                            : "bg-amber-100 text-amber-800"
                        }`}>
                          {clickedLeave.deletionRequested ? "Deletion Requested" : clickedLeave.status}
                        </span>
                      </div>
                      <p className="text-xs sm:text-sm text-[#424242]">
                        <strong>Reason:</strong> {clickedLeave.reason}
                      </p>
                      {clickedLeave.status === "pending" && !clickedLeave.deletionRequested && (
                        <div className="flex items-center gap-2 pt-1">
                          <button
                            onClick={async () => {
                              await updateLeave(clickedLeave.id!, clickedLeave.userId, "approved");
                              setSelectedLeaveDetail(null);
                            }}
                            disabled={updatingLeave === clickedLeave.id}
                            className="px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-bold transition-colors"
                          >
                            {updatingLeave === clickedLeave.id ? "Updating..." : "Approve Request"}
                          </button>
                          <button
                            onClick={async () => {
                              await updateLeave(clickedLeave.id!, clickedLeave.userId, "rejected");
                              setSelectedLeaveDetail(null);
                            }}
                            disabled={updatingLeave === clickedLeave.id}
                            className="px-4 py-1.5 rounded-xl bg-rose-500 hover:bg-rose-600 disabled:opacity-60 text-white text-xs font-bold transition-colors"
                          >
                            Reject Request
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Employee Recent Leave History */}
                  <div>
                    <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
                      Recent Leave Requests ({empLeavesList.length})
                    </h4>
                    <div className="max-h-44 overflow-y-auto rounded-xl border border-slate-200 divide-y divide-slate-100">
                      {empLeavesList.length === 0 ? (
                        <div className="p-4 text-center text-xs text-slate-400">No leave requests recorded.</div>
                      ) : (
                        empLeavesList.slice(0, 12).map((item) => (
                          <div key={item.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                            <div className="min-w-0">
                              <div className="font-semibold text-slate-800">
                                {item.leaveType === "UL" ? "Unpaid (UL)" : item.leaveType || "Leave"} • {item.fromDate} → {item.toDate}
                              </div>
                              <div className="text-slate-500 truncate">{item.reason}</div>
                            </div>
                            <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold capitalize shrink-0 ${
                              item.deletionRequested
                                ? "bg-rose-100 text-rose-700"
                                : item.status === "approved"
                                ? "bg-emerald-100 text-emerald-700"
                                : item.status === "rejected"
                                ? "bg-rose-100 text-rose-600"
                                : "bg-amber-100 text-amber-800"
                            }`}>
                              {item.deletionRequested ? "Deletion Req." : item.status}
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          );
        })()}

        {/* ── Clickable Employee Details & PDF Report Modal ──────────────── */}
        {selectedEmpDetail && (() => {
          const emp =
            (selectedEmpDetail.userId
              ? employees.find((e) => e.id === selectedEmpDetail.userId)
              : undefined) ??
            employees.find(
              (e) => normalizeName(e.name ?? "") === normalizeName(selectedEmpDetail.empName)
            ) ??
            null;

          const nameNorm = normalizeName(emp?.name || selectedEmpDetail.empName);
          const empCode =
            (emp as any)?.employeeCode ||
            (emp as any)?.empCode ||
            selectedEmpDetail.empCode ||
            "—";
          const reportYear = empMonthFilter
            ? new Date("01 " + empMonthFilter).getFullYear()
            : new Date().getFullYear();
          const salarySummary = getEmployeeSalarySummary(
            emp ?? {
              id: empCode,
              name: selectedEmpDetail.empName,
              employeeCode: empCode,
            }
          );
          const leaveStats = calculateEmployeeLeaveStats({
            employeeName: emp?.name || selectedEmpDetail.empName,
            userId: emp?.id,
            userTotalLeaves: emp?.totalLeaves,
            policies,
            monthlyAttendance,
            leaveRequests: leaves,
            targetYear: reportYear,
          });

          const yearMonths = monthlyAttendance.filter(
            (m) => new Date("01 " + m.monthLabel).getFullYear() === reportYear
          );
          let totalPresent = 0;
          let totalAbsent = 0;
          let totalWfh = 0;
          for (const m of yearMonths) {
            const rec = mergeAttendanceRecords(m.records || []).find(
              (r) => normalizeName(r.employeeName) === nameNorm
            );
            if (rec) {
              totalPresent += Number(rec.present) || 0;
              totalAbsent += Number(rec.absent) || 0;
              if (Array.isArray(rec.daily)) {
                totalWfh += rec.daily.filter((d) => d.status === "wfh").length;
              }
            }
          }

          const empReportKey = emp?.id || selectedEmpDetail.empName;
          const isGeneratingPdf = downloadingEmpReportKey === empReportKey;
          const empInitials = (emp?.name || selectedEmpDetail.empName || "E")
            .split(/\s+/)
            .filter(Boolean)
            .slice(0, 2)
            .map((p) => p[0]?.toUpperCase() || "")
            .join("");

          return (
            <div
              className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#121214]/65 backdrop-blur-sm animate-fade"
              onClick={() => setSelectedEmpDetail(null)}
            >
              <div
                className="bg-white rounded-3xl shadow-2xl w-full max-w-3xl overflow-hidden animate-modal max-h-[92vh] flex flex-col"
                onClick={(e) => e.stopPropagation()}
              >
                {/* Droxcare Banner Header */}
                <div className="hris-banner px-6 py-5 text-white flex items-start justify-between gap-4 shrink-0">
                  <div className="flex items-center gap-4 min-w-0">
                    {/* Employee Avatar / Uploaded Photo */}
                    <div className="relative shrink-0">
                      {emp?.photoUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={emp.photoUrl}
                          alt={emp.name}
                          className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl object-cover border-2 border-[#FFAC80]/70 shadow-lg bg-white"
                        />
                      ) : (
                        <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl bg-gradient-to-br from-[#FF5800] to-[#1B1319] border-2 border-[#FFAC80]/50 text-white font-extrabold text-xl sm:text-2xl flex items-center justify-center shadow-lg">
                          {empInitials || "E"}
                        </div>
                      )}
                      {emp?.id && (
                        <label
                          title="Upload / change employee photo for profile & PDF report"
                          className="absolute -bottom-1.5 -right-1.5 px-2 py-0.5 rounded-full bg-white text-[#121214] hover:bg-[#FFF4EE] text-[10px] font-bold shadow cursor-pointer border border-slate-200"
                        >
                          {uploadingEmpPhoto ? "…" : "Photo"}
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            disabled={uploadingEmpPhoto}
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file && emp?.id) {
                                handleUploadEmployeePhoto(emp.id, file);
                              }
                              e.target.value = "";
                            }}
                          />
                        </label>
                      )}
                    </div>

                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-xl sm:text-2xl font-extrabold truncate">
                          {emp?.name || selectedEmpDetail.empName}
                        </h3>
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                            emp?.isExEmployee
                              ? "bg-rose-500/90 text-white"
                              : emp
                              ? "bg-emerald-500/90 text-white"
                              : "bg-amber-500/90 text-white"
                          }`}
                        >
                          {emp?.isExEmployee ? "Ex-Employee" : emp ? "Active" : "Attendance Only"}
                        </span>
                      </div>
                      <p className="text-xs sm:text-sm text-[#FFAC80] font-semibold mt-0.5 truncate">
                        {emp?.designation || "Employee"} • {emp?.department || "General"}
                      </p>
                      <p className="text-[11px] text-slate-300 mt-1 truncate">
                        Code: <span className="font-mono text-white">{empCode}</span>
                        {emp?.email ? ` • ${emp.email}` : ""}
                        {emp?.phone ? ` • ${emp.phone}` : ""}
                        {(emp?.dateOfJoining || emp?.doj) ? ` • DOJ: ${emp?.dateOfJoining || emp?.doj}` : ""}
                      </p>
                    </div>
                  </div>

                  <button
                    onClick={() => setSelectedEmpDetail(null)}
                    className="w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center text-white transition-colors shrink-0"
                    aria-label="Close"
                  >
                    ✕
                  </button>
                </div>

                {/* Body */}
                <div className="p-6 overflow-y-auto space-y-5">
                  {/* Top Summary Metrics */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="rounded-2xl bg-emerald-50/70 border border-emerald-100 p-3.5">
                      <div className="text-[10px] font-bold uppercase text-emerald-700">Present ({reportYear})</div>
                      <div className="text-xl font-extrabold text-emerald-950 mt-1">{totalPresent} d</div>
                    </div>
                    <div className="rounded-2xl bg-[#FFF4EE] border border-[#FFAC80]/50 p-3.5">
                      <div className="text-[10px] font-bold uppercase text-[#B83D00]">Leave Balance</div>
                      <div className="text-xl font-extrabold text-[#121214] mt-1">
                        {leaveStats.annualRemaining} <span className="text-xs font-normal text-slate-500">/ {leaveStats.annualLimit}</span>
                      </div>
                    </div>
                    <div className="rounded-2xl bg-rose-50/70 border border-rose-100 p-3.5">
                      <div className="text-[10px] font-bold uppercase text-rose-700">Absent / LOP</div>
                      <div className="text-xl font-extrabold text-rose-950 mt-1">{totalAbsent} d</div>
                    </div>
                    <div className="rounded-2xl bg-sky-50/70 border border-sky-100 p-3.5">
                      <div className="text-[10px] font-bold uppercase text-sky-700">WFH Days</div>
                      <div className="text-xl font-extrabold text-sky-950 mt-1">{totalWfh} d</div>
                    </div>
                  </div>

                  {/* Details Grid: Compensation & Bank + Leave Quotas */}
                  {(() => {
                    const modalInHand = resolveEmployeeInHandSalary({
                      user: emp,
                      empName: emp?.name || selectedEmpDetail.empName,
                      empCode: selectedEmpDetail.empCode,
                      payslipGroups,
                    });
                    return (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-2.5 text-xs">
                      <h4 className="font-bold uppercase tracking-wider text-slate-500 text-[11px]">
                        Salary &amp; Bank Details
                      </h4>
                      <div className="flex items-start justify-between gap-2 py-1.5 border-b border-slate-200/70">
                        <div>
                          <div className="text-slate-700 font-semibold">In-Hand Salary</div>
                          <div className="text-[10px] text-emerald-700">
                            Net amount Payable for the month (Subject to TDS, as applicable)
                          </div>
                        </div>
                        <span className="font-extrabold text-[#FF5800] text-sm shrink-0">
                          ₹{modalInHand.netPayable.toLocaleString("en-IN")}
                        </span>
                      </div>
                      <div className="flex justify-between py-1 border-b border-slate-200/70">
                        <span className="text-slate-500">Monthly Gross</span>
                        <span className="font-bold text-slate-800">
                          ₹{salarySummary.totalMonthlySalary.toLocaleString("en-IN")}
                        </span>
                      </div>
                      <div className="flex justify-between py-1 border-b border-slate-200/70">
                        <span className="text-slate-500">Basic / HRA / Other</span>
                        <span className="font-bold text-slate-800">
                          ₹{salarySummary.basic.toLocaleString("en-IN")} / ₹{salarySummary.hra.toLocaleString("en-IN")} / ₹{salarySummary.otherAllowances.toLocaleString("en-IN")}
                        </span>
                      </div>
                      <div className="flex justify-between py-1 border-b border-slate-200/70">
                        <span className="text-slate-500">Phone Number</span>
                        <span className="font-semibold text-slate-800">{emp?.phone || "Not set"}</span>
                      </div>
                      <div className="flex justify-between py-1 border-b border-slate-200/70">
                        <span className="text-slate-500">Date of Joining</span>
                        <span className="font-semibold text-slate-800">{emp?.dateOfJoining || emp?.doj || "—"}</span>
                      </div>
                      <div className="flex justify-between py-1">
                        <span className="text-slate-500">Bank A/C &amp; IFSC</span>
                        <span className="font-mono font-semibold text-slate-800">
                          {emp?.bankAccount || "—"} {emp?.ifscCode ? `(${emp.ifscCode})` : ""}
                        </span>
                      </div>
                    </div>

                    <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
                      <h4 className="font-bold uppercase tracking-wider text-slate-500 text-[11px]">
                        Leave Entitlement ({reportYear})
                      </h4>
                      {[
                        { label: "Paid Leave (PL)", rem: leaveStats.plRemaining, limit: leaveStats.plLimit, bar: "bg-emerald-500" },
                        { label: "Sick Leave (SL)", rem: leaveStats.slRemaining, limit: leaveStats.slLimit, bar: "bg-sky-500" },
                        { label: "Casual Leave (CL)", rem: leaveStats.clRemaining, limit: leaveStats.clLimit, bar: "bg-[#FF5800]" },
                      ].map((q) => {
                        const pct = q.limit > 0 ? Math.min(100, Math.round((q.rem / q.limit) * 100)) : 0;
                        return (
                          <div key={q.label} className="space-y-1">
                            <div className="flex justify-between text-xs">
                              <span className="font-semibold text-slate-700">{q.label}</span>
                              <span className={`font-bold ${q.rem <= 0 ? "text-rose-600" : "text-slate-800"}`}>
                                {q.rem} / {q.limit} left
                              </span>
                            </div>
                            <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                              <div className={`h-full rounded-full ${q.bar}`} style={{ width: `${pct}%` }} />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                    );
                  })()}

                  {/* Action Buttons Bar */}
                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <button
                      onClick={() =>
                        handleDownloadEmployeeReport(
                          {
                            empCode,
                            empName: emp?.name || selectedEmpDetail.empName,
                            user: emp,
                          },
                          "view"
                        )
                      }
                      disabled={isGeneratingPdf}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#121214] hover:bg-[#1B1319] disabled:opacity-60 text-white text-xs sm:text-sm font-bold shadow-md transition-all active:scale-95"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                      </svg>
                      <span>{isGeneratingPdf ? "Opening PDF..." : "View Report PDF"}</span>
                    </button>

                    <button
                      onClick={() =>
                        handleDownloadEmployeeReport(
                          {
                            empCode,
                            empName: emp?.name || selectedEmpDetail.empName,
                            user: emp,
                          },
                          "download"
                        )
                      }
                      disabled={isGeneratingPdf}
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-60 text-white text-xs sm:text-sm font-bold shadow-lg shadow-[#FF5800]/25 transition-all active:scale-95"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                      </svg>
                      <span>{isGeneratingPdf ? "Generating Report PDF..." : "Download Full Report PDF"}</span>
                    </button>

                    <button
                      onClick={() => {
                        setSelectedEmpDetail(null);
                        setCalendarModalEmp({
                          name: emp?.name || selectedEmpDetail.empName,
                          code: empCode,
                          userId: emp?.id,
                        });
                      }}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-sky-50 hover:bg-sky-100 text-sky-700 text-xs sm:text-sm font-semibold transition-colors"
                    >
                      <span>Attendance Calendar</span>
                    </button>

                    {emp && (
                      <button
                        onClick={() => {
                          setSelectedEmpDetail(null);
                          setEditingUser({
                            id: emp.id,
                            name: emp.name,
                            basicSalary: salarySummary.basic,
                            hra: salarySummary.hra,
                            otherAllowances: salarySummary.otherAllowances,
                            salary: salarySummary.totalMonthlySalary,
                            totalLeaves: emp.totalLeaves ?? (policies?.annualLeaves ?? 22),
                          });
                        }}
                        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs sm:text-sm font-semibold transition-colors"
                      >
                        <span>Edit Salary &amp; Leaves</span>
                      </button>
                    )}
                  </div>

                  {/* Admin-Only Change Registered Email (OTP sent to New Email ID) */}
                  {emp && !emp.isExEmployee && (
                    <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div>
                          <div className="text-xs font-bold text-[#121214]">
                            Registered Email / Login ID
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Current: <span className="font-mono text-slate-700">{emp.email}</span> • Changing email sends a verification OTP to the new email ID.
                          </div>
                        </div>
                        {(!adminEmailChange || adminEmailChange.userId !== emp.id) && (
                          <button
                            type="button"
                            onClick={() =>
                              setAdminEmailChange({
                                userId: emp.id,
                                newEmail: "",
                                otpCode: "",
                                step: "input",
                                loading: false,
                                error: "",
                                success: "",
                              })
                            }
                            className="px-3 py-1.5 rounded-xl bg-white border border-slate-300 hover:border-[#FF5800] text-xs font-bold text-[#121214] hover:text-[#FF5800] transition-colors"
                          >
                            Change Email ID
                          </button>
                        )}
                      </div>

                      {adminEmailChange && adminEmailChange.userId === emp.id && (
                        <div className="pt-2 border-t border-slate-200 space-y-2.5">
                          {adminEmailChange.error && (
                            <p className="text-xs font-semibold text-rose-600">{adminEmailChange.error}</p>
                          )}
                          {adminEmailChange.success && (
                            <p className="text-xs font-semibold text-emerald-700">{adminEmailChange.success}</p>
                          )}

                          <div className="flex flex-col sm:flex-row gap-2">
                            <input
                              type="email"
                              placeholder="Enter new email ID..."
                              value={adminEmailChange.newEmail}
                              disabled={adminEmailChange.loading || adminEmailChange.step === "verify"}
                              onChange={(e) =>
                                setAdminEmailChange({
                                  ...adminEmailChange,
                                  newEmail: e.target.value,
                                  error: "",
                                })
                              }
                              className="flex-1 px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                            />
                            {adminEmailChange.step === "input" ? (
                              <button
                                type="button"
                                onClick={handleSendAdminEmailOtp}
                                disabled={adminEmailChange.loading || !adminEmailChange.newEmail.trim()}
                                className="px-4 py-2 rounded-xl bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-50 text-white text-xs font-bold transition-colors whitespace-nowrap"
                              >
                                {adminEmailChange.loading ? "Sending OTP..." : "Send OTP to New Email"}
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  setAdminEmailChange({
                                    ...adminEmailChange,
                                    step: "input",
                                    otpCode: "",
                                    error: "",
                                    success: "",
                                  })
                                }
                                className="px-3 py-2 rounded-xl bg-white border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-100"
                              >
                                Change Email
                              </button>
                            )}
                          </div>

                          {adminEmailChange.step === "verify" && (
                            <div className="flex flex-col sm:flex-row gap-2">
                              <input
                                type="text"
                                placeholder="Enter 6-digit OTP sent to new email"
                                value={adminEmailChange.otpCode}
                                maxLength={6}
                                onChange={(e) =>
                                  setAdminEmailChange({
                                    ...adminEmailChange,
                                    otpCode: e.target.value,
                                    error: "",
                                  })
                                }
                                className="flex-1 px-3 py-2 rounded-xl border border-[#FFAC80] bg-white text-xs sm:text-sm font-mono tracking-widest focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                              />
                              <button
                                type="button"
                                onClick={handleVerifyAdminEmailOtp}
                                disabled={adminEmailChange.loading || !adminEmailChange.otpCode.trim()}
                                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold transition-colors whitespace-nowrap"
                              >
                                {adminEmailChange.loading ? "Verifying..." : "Verify & Update Email"}
                              </button>
                            </div>
                          )}

                          <div className="text-right">
                            <button
                              type="button"
                              onClick={() => setAdminEmailChange(null)}
                              className="text-[11px] font-semibold text-slate-400 hover:text-slate-600"
                            >
                              Close
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Stored KYC Documents (Aadhaar, PAN, Bank Copy), Offer Letter & Warning Letters */}
                  <EmployeeDocumentsAndLettersPanel
                    mode="admin"
                    userId={emp?.id}
                    employeeName={emp?.name || selectedEmpDetail.empName}
                    employeeEmail={emp?.email}
                    employeeCode={empCode}
                  />

                  {/* Guarded Danger Zone for Offboarding */}
                  {emp && !emp.isExEmployee && emp.id !== currentUser?.id && (
                    <div className="rounded-2xl border border-rose-200 bg-rose-50/60 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="text-xs text-rose-900">
                        <div className="font-bold">Offboarding / Danger Zone</div>
                        <p className="text-rose-700 mt-0.5">
                          Move this employee to Ex-Employees and permanently disable their current Login ID &amp; password.
                        </p>
                      </div>
                      <button
                        onClick={() =>
                          setExEmployeeTarget({
                            user: emp,
                            date: new Date().toISOString().slice(0, 10),
                            reason: "",
                            confirmText: "",
                          })
                        }
                        className="shrink-0 px-3.5 py-2 rounded-xl border border-rose-300 bg-white hover:bg-rose-600 text-rose-700 hover:text-white text-xs font-bold transition-colors"
                      >
                        Mark as Ex-Employee…
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })()}

        {/* ── Mark as Ex-Employee Confirmation Modal (Guarded with Typed Confirm) ── */}
        {exEmployeeTarget && (
          <div
            className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-[#121214]/70 backdrop-blur-sm animate-fade"
            onClick={() => !markingExEmployee && setExEmployeeTarget(null)}
          >
            <div
              className="bg-white rounded-3xl shadow-2xl w-full max-w-md overflow-hidden animate-modal border border-rose-200"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="bg-[#121214] px-6 py-4 flex items-center justify-between text-white">
                <div>
                  <h3 className="font-bold text-base sm:text-lg text-rose-300">Confirm Offboarding</h3>
                  <p className="text-xs text-slate-300 truncate">{exEmployeeTarget.user.name} ({exEmployeeTarget.user.email})</p>
                </div>
                <button
                  onClick={() => !markingExEmployee && setExEmployeeTarget(null)}
                  className="text-white/70 hover:text-white transition-colors"
                >
                  ✕
                </button>
              </div>
              <div className="p-6 space-y-4">
                <div className="rounded-xl bg-rose-50 border border-rose-200 p-3.5 text-xs text-rose-900 leading-relaxed">
                  <strong>High-Risk Action:</strong> This permanently disables their Login ID (<span className="font-mono">{exEmployeeTarget.user.email}</span>), password, and password recovery, and moves all their requests into the <strong>Ex-Employees</strong> section. Rejoining later requires creating a brand-new Login ID &amp; password.
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-600 mb-1">Exit / Last Working Date</label>
                  <input
                    type="date"
                    value={exEmployeeTarget.date}
                    onChange={(e) =>
                      setExEmployeeTarget({ ...exEmployeeTarget, date: e.target.value })
                    }
                    className="w-full px-3.5 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-600 mb-1">Exit Reason (optional)</label>
                  <input
                    type="text"
                    placeholder="e.g. Resigned, Relieved, Contract ended"
                    value={exEmployeeTarget.reason}
                    onChange={(e) =>
                      setExEmployeeTarget({ ...exEmployeeTarget, reason: e.target.value })
                    }
                    className="w-full px-3.5 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-rose-700 mb-1">
                    Type <span className="font-mono bg-rose-100 px-1.5 py-0.5 rounded">CONFIRM</span> to proceed
                  </label>
                  <input
                    type="text"
                    placeholder="CONFIRM"
                    value={exEmployeeTarget.confirmText}
                    onChange={(e) =>
                      setExEmployeeTarget({ ...exEmployeeTarget, confirmText: e.target.value })
                    }
                    className="w-full px-3.5 py-2 border border-rose-200 rounded-xl text-sm font-mono uppercase focus:outline-none focus:ring-2 focus:ring-rose-500"
                  />
                </div>
                <div className="flex gap-3 pt-1">
                  <button
                    onClick={() => setExEmployeeTarget(null)}
                    disabled={markingExEmployee}
                    className="flex-1 px-4 py-2.5 border border-gray-200 rounded-xl text-gray-600 font-bold hover:bg-gray-50 transition-colors text-sm"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleConfirmExEmployee}
                    disabled={
                      markingExEmployee ||
                      exEmployeeTarget.confirmText.trim().toUpperCase() !== "CONFIRM"
                    }
                    className="flex-1 px-4 py-2.5 bg-rose-600 hover:bg-rose-700 disabled:opacity-40 text-white font-bold rounded-xl shadow-lg transition-all text-sm"
                  >
                    {markingExEmployee ? "Moving..." : "Mark as Ex-Employee"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ── Personalized Employee Calendar Modal ──────────────────────────── */}
        {calendarModalEmp && (
          <EmployeeCalendarModal
            employeeName={calendarModalEmp.name}
            employeeCode={calendarModalEmp.code}
            userId={calendarModalEmp.userId}
            monthlyAttendance={monthlyAttendance}
            leaves={leaves}
            wfhRequests={wfhRequests}
            bankHolidays={policies?.bankHolidays || []}
            companyHolidays={policies?.companyHolidays || []}
            onClose={() => setCalendarModalEmp(null)}
          />
        )}

        {/* ── Company Holiday Confirmation Modal (Declare / Cancel) ─────────── */}
        {holidayConfirmTarget && (
          <div className="fixed inset-0 z-[105] bg-black/55 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="bg-white rounded-3xl max-w-md w-full shadow-2xl border border-gray-200 overflow-hidden animate-enter">
              <div
                className={`px-6 py-5 text-white flex items-center justify-between ${
                  holidayConfirmTarget.action === "declared"
                    ? "bg-gradient-to-r from-[#121214] via-[#1B1319] to-[#FF5800]"
                    : "bg-gradient-to-r from-[#121214] to-rose-700"
                }`}
              >
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-2xl bg-white/15 flex items-center justify-center text-2xl">
                    {holidayConfirmTarget.action === "declared" ? "🎉" : "🗓️"}
                  </div>
                  <div>
                    <h3 className="text-base sm:text-lg font-extrabold">
                      {holidayConfirmTarget.action === "declared"
                        ? "Confirm Company Holiday?"
                        : "Cancel Company Holiday?"}
                    </h3>
                    <p className="text-xs text-white/80">
                      {formatHolidayDateDisplay(holidayConfirmTarget.dateStr)}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={holidaySubmitting}
                  onClick={() => setHolidayConfirmTarget(null)}
                  className="text-white/70 hover:text-white text-lg font-bold px-2"
                >
                  ✕
                </button>
              </div>

              <div className="p-6 space-y-4">
                <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                  {holidayConfirmTarget.action === "declared" ? (
                    <>
                      Selecting <strong>Yes</strong> will mark{" "}
                      <strong>{formatHolidayDateDisplay(holidayConfirmTarget.dateStr)}</strong> as a{" "}
                      <strong>Company Holiday</strong>, celebrate with a party pop, and automatically
                      send a festive holiday announcement email to all active employees (plus an
                      evening-before reminder email).
                    </>
                  ) : (
                    <>
                      Selecting <strong>Yes</strong> will remove{" "}
                      <strong>{formatHolidayDateDisplay(holidayConfirmTarget.dateStr)}</strong> from
                      Company Holidays and notify all active employees via email that it is a regular
                      working day.
                    </>
                  )}
                </p>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    {holidayConfirmTarget.action === "declared"
                      ? "Occasion / Holiday Title (optional)"
                      : "Cancellation Reason / Note (optional)"}
                  </label>
                  <input
                    type="text"
                    value={holidayConfirmTarget.title}
                    onChange={(e) =>
                      setHolidayConfirmTarget({
                        ...holidayConfirmTarget,
                        title: e.target.value,
                      })
                    }
                    placeholder={
                      holidayConfirmTarget.action === "declared"
                        ? "e.g., Foundation Day Celebration, Diwali Holiday..."
                        : "e.g., Rescheduled due to client milestone..."
                    }
                    className="w-full px-3.5 py-2.5 rounded-xl border border-gray-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                  />
                </div>

                <div className="flex items-center justify-end gap-2.5 pt-2">
                  <button
                    type="button"
                    disabled={holidaySubmitting}
                    onClick={() => setHolidayConfirmTarget(null)}
                    className="px-4 py-2 rounded-xl border border-gray-300 text-slate-700 hover:bg-gray-50 text-xs sm:text-sm font-semibold"
                  >
                    {holidayConfirmTarget.action === "declared" ? "No, Cancel" : "Keep Holiday"}
                  </button>
                  <button
                    type="button"
                    disabled={holidaySubmitting}
                    onClick={handleConfirmHolidayChange}
                    className={`px-5 py-2 rounded-xl text-white text-xs sm:text-sm font-bold shadow-lg transition-all active:scale-95 disabled:opacity-60 ${
                      holidayConfirmTarget.action === "declared"
                        ? "bg-[#FF5800] hover:bg-[#E04D00] shadow-[#FF5800]/25"
                        : "bg-rose-600 hover:bg-rose-700 shadow-rose-600/25"
                    }`}
                  >
                    {holidaySubmitting
                      ? "Sending Emails..."
                      : holidayConfirmTarget.action === "declared"
                      ? "🎉 Yes, Declare Holiday & Email All"
                      : "Yes, Cancel Holiday & Email All"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        <PartyPopperOverlay
          visible={partyPopperState.visible}
          title={partyPopperState.title}
          subtitle={partyPopperState.subtitle}
          onDone={() => setPartyPopperState((prev) => ({ ...prev, visible: false }))}
        />
      </main>
      </div>
    </div>
  );
}

// ─── Helper: expand a leave date range into per-day entries ─────────────────
function getLeaveDays(
  fromDate: string,
  toDate: string,
  bankHolidays: string[],
  companyHolidays: string[]
): Array<{ date: string; label: string; type: "bank" | "company" | "normal" }> {
  const result: Array<{ date: string; label: string; type: "bank" | "company" | "normal" }> = [];
  // Gracefully handle inverted dates (e.g. user accidentally swapped them)
  const [safeFrom, safeTo] = fromDate <= toDate ? [fromDate, toDate] : [toDate, fromDate];
  const end = new Date(safeTo);
  const current = new Date(safeFrom);
  while (current <= end) {
    const yyyy = current.getFullYear();
    const mm = String(current.getMonth() + 1).padStart(2, "0");
    const dd = String(current.getDate()).padStart(2, "0");
    const dateStr = `${yyyy}-${mm}-${dd}`;
    const label = current.toLocaleDateString("en-US", { weekday: "short" }).slice(0, 3);
    const type: "bank" | "company" | "normal" = bankHolidays.includes(dateStr) || isPredefinedBankHoliday(dateStr)
      ? "bank"
      : companyHolidays.includes(dateStr)
      ? "company"
      : "normal";
    result.push({ date: dateStr, label, type });
    current.setDate(current.getDate() + 1);
  }
  return result;
}

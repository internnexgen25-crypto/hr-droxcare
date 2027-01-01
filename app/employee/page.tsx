"use client";

import React, { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { User, Attendance, LeaveRequest, Policies, WfhRequest, ResignationRequest } from "@/lib/types";
import { createPayslipPdfBytes } from "@/lib/payslipGenerator";
import type { PayslipMonthGroup, PayslipRecord } from "@/lib/payroll";
import { mapPayslipRecordToPdfInput } from "@/lib/payslipMapping";
import { isPredefinedBankHoliday } from "@/lib/bankHolidays";
import { fuzzySalaryNameMatch, getEmployeeSalarySummary, normalizeSalaryName } from "@/lib/salaryBreakdown";
import HolidayCalendar from "@/app/components/HolidayCalendar";
import AttendanceDonutChart from "@/app/components/AttendanceDonutChart";
import AttendanceStatusBar from "@/app/components/AttendanceStatusBar";
import EmployeePersonalCalendar, { type EmployeeMonthRecordInput } from "@/app/components/EmployeePersonalCalendar";
import SalaryCalculationBreakdown from "@/app/components/SalaryCalculationBreakdown";
import DroxcareLogo from "@/app/components/DroxcareLogo";
import DroxcareLoader from "@/app/components/DroxcareLoader";
import TriangularAmbientBg from "@/app/components/TriangularAmbientBg";
import { InstallAppButton } from "@/app/components/PwaInstallControl";
import { ChangePasswordCard } from "@/app/components/ChangePasswordCard";
import { EmployeeDocumentsAndLettersPanel } from "@/app/components/EmployeeDocumentsAndLettersPanel";
import EmployeeBiometricLogCard from "@/app/components/EmployeeBiometricLogCard";
import { AttendanceDayEntry, MonthlyAttendanceData } from "@/types/attendance";
import { calculateEmployeeLeaveStats, computeYearAwareLeaveAllocation, getDateYear } from "@/lib/leaveCalculation";
import { mergeNormalizedAttendanceRecords, safeLeavesCount } from "@/lib/attendanceCount";
import { createEmployeeReportPdfBytes } from "@/lib/employeeReportPdf";
import { createEmployeeMonthlyAttendancePdfBytes, fetchPublicAssetBytes } from "@/lib/attendanceReportPdf";
import { computeAttendanceFlagSummary, formatMinutesLate } from "@/lib/attendanceFlags";
import { formatResignationDateDisplay } from "@/lib/resignationUtils";

type Tab = "dashboard" | "payslip" | "leave" | "wfh" | "documents" | "resignation" | "policies" | "profile";

// ─── Month range helpers ──────────────────────────────────────────────────────
type EmpAttRec = {
  employeeCode: string; employeeName: string;
  present: number; absent: number; leaves: number;
  daily?: AttendanceDayEntry[];
};

function normalizeName(value: string): string {
  const norm = (value || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (norm === "vishal shau") return "vishal sahu";
  if (norm === "dharam" || norm === "dharam mehera") return "dharam mehra";
  return norm;
}

function mergeEmpRecords(records: EmpAttRec[]): EmpAttRec[] {
  return mergeNormalizedAttendanceRecords(records);
}

function getEmpEffectiveRecord(monthLabel: string, uploaded: { monthLabel: string; records: EmpAttRec[] }[], userName: string): EmpAttRec | null {
  const real = uploaded.find((m) => m.monthLabel === monthLabel);
  if (real) return mergeEmpRecords(real.records).find((r) => normalizeName(r.employeeName) === userName) ?? null;
  const parseLabel = (label: string) => new Date("01 " + label).getTime();
  const targetTime = parseLabel(monthLabel);
  const prev = [...uploaded]
    .filter((m) => parseLabel(m.monthLabel) < targetTime)
    .sort((a, b) => parseLabel(b.monthLabel) - parseLabel(a.monthLabel))[0];
  if (!prev) return null;
  const prevRec = mergeEmpRecords(prev.records).find((r) => normalizeName(r.employeeName) === userName);
  if (!prevRec) return null;
  return { ...prevRec, present: 0, absent: 0, leaves: 0 };
}

function formatMonthLabel(date: Date): string {
  return date.toLocaleString("en-US", { month: "short" }) + " " + date.getFullYear();
}

function getPayslipWindowInfo(now: Date = new Date()): {
  isWindowOpen: boolean;
  payslipMonthLabel: string;
} {
  const isWindowOpen = now.getDate() >= 1 && now.getDate() <= 7;
  const previousMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return {
    isWindowOpen,
    payslipMonthLabel: formatMonthLabel(previousMonth),
  };
}

export default function EmployeePage() {
  const router = useRouter();
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>("dashboard");
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);

  // Legacy punch-in/out attendance (unused now but kept for API compat)
  const [attendance, setAttendance] = useState<Attendance[]>([]);
  const [loadingAttendance, setLoadingAttendance] = useState(false);

  // Monthly Excel attendance
  const [monthlyAttendance, setMonthlyAttendance] = useState<MonthlyAttendanceData[]>([]);

  // Payslip groups
  const [payslipGroups, setPayslipGroups] = useState<PayslipMonthGroup[]>([]);
  const [calcMonthLabel, setCalcMonthLabel] = useState<string>("");
  const [expandedCalcMonthId, setExpandedCalcMonthId] = useState<string | null>(null);

  // Leaves
  const [myLeaves, setMyLeaves] = useState<LeaveRequest[]>([]);
  const [loadingLeaves, setLoadingLeaves] = useState(false);
  const [leaveForm, setLeaveForm] = useState({
    fromDate: "",
    toDate: "",
    reason: "",
    leaveType: "PL" as "SL" | "PL" | "CL" | "UL",
  });
  const [leaveMsg, setLeaveMsg] = useState("");
  const [submittingLeave, setSubmittingLeave] = useState(false);

  // Modify leave request (resubmits as new request)
  const [editingLeave, setEditingLeave] = useState<LeaveRequest | null>(null);
  const [editLeaveForm, setEditLeaveForm] = useState({
    fromDate: "",
    toDate: "",
    leaveType: "SL" as "SL" | "PL" | "CL",
  });
  const [editLeaveMsg, setEditLeaveMsg] = useState("");
  const [submittingEditLeave, setSubmittingEditLeave] = useState(false);

  // Delete leave request
  const [deletingLeaveId, setDeletingLeaveId] = useState<string | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [submittingDelete, setSubmittingDelete] = useState(false);
  const [leaveFilter, setLeaveFilter] = useState<"all" | "pending" | "approved" | "rejected" | "deleted">("all");
  const [leaveQuotaYearView, setLeaveQuotaYearView] = useState<number | null>(null);
  const [leaveBulkDeleting, setLeaveBulkDeleting] = useState(false);
  const [showLeaveBulkDeleteConfirm, setShowLeaveBulkDeleteConfirm] = useState(false);

  // Work From Home
  const [myWfh, setMyWfh] = useState<WfhRequest[]>([]);
  const [loadingWfh, setLoadingWfh] = useState(false);
  const [wfhForm, setWfhForm] = useState({
    fromDate: "",
    toDate: "",
    reason: "",
  });
  const [wfhMsg, setWfhMsg] = useState("");
  const [submittingWfh, setSubmittingWfh] = useState(false);
  const [wfhHolidayNote, setWfhHolidayNote] = useState("");

  // Delete WFH request
  const [deletingWfhId, setDeletingWfhId] = useState<string | null>(null);
  const [wfhDeleteReason, setWfhDeleteReason] = useState("");
  const [submittingWfhDelete, setSubmittingWfhDelete] = useState(false);
  const [wfhFilter, setWfhFilter] = useState<"all" | "approved" | "rejected" | "deleted">("all");
  const [wfhBulkDeleting, setWfhBulkDeleting] = useState(false);
  const [showWfhBulkDeleteConfirm, setShowWfhBulkDeleteConfirm] = useState(false);

  // Modify WFH request
  const [editingWfh, setEditingWfh] = useState<WfhRequest | null>(null);
  const [editWfhForm, setEditWfhForm] = useState({
    fromDate: "",
    toDate: "",
  });
  const [editWfhMsg, setEditWfhMsg] = useState("");
  const [submittingEditWfh, setSubmittingEditWfh] = useState(false);

  // Policies
  const [policies, setPolicies] = useState<Policies | null>(null);
  const [loadingPolicies, setLoadingPolicies] = useState(false);

  // Profile Settings (OTP sent to registered email; email locked to Admin-only change)
  const [profileForm, setProfileForm] = useState({
    name: "",
    phone: "",
    photoUrl: "",
  });
  const [profileOtpStep, setProfileOtpStep] = useState<"edit" | "verify">("edit");
  const [profileOtpCode, setProfileOtpCode] = useState("");
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileMsg, setProfileMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [generatingReport, setGeneratingReport] = useState(false);

  // Resignation requests
  const [myResignations, setMyResignations] = useState<ResignationRequest[]>([]);
  const [loadingResignations, setLoadingResignations] = useState(false);
  const [resignationForm, setResignationForm] = useState({
    subject: "",
    reason: "",
    requestedLastWorkingDate: "",
    details: "",
  });
  const [submittingResignation, setSubmittingResignation] = useState(false);
  const [resignationOtpStep, setResignationOtpStep] = useState<"form" | "verify">("form");
  const [resignationOtpCode, setResignationOtpCode] = useState("");
  const [resignationConfirmText, setResignationConfirmText] = useState("");
  const [withdrawingResignationId, setWithdrawingResignationId] = useState<string | null>(null);
  const [resignationMsg, setResignationMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // ─── Auth check + refresh user from DB ────────────────────────────────────
  useEffect(() => {
    let active = true;
    async function loadSession() {
      try {
        const res = await fetch("/api/auth/session?role=employee", { cache: "no-store" });
        if (!res.ok) {
          if (active) router.push("/login");
          return;
        }
        const data = (await res.json()) as { user?: User };
        if (!data.user || data.user.role !== "employee") {
          if (active) router.push("/login");
          return;
        }
        if (active) {
          setCurrentUser(data.user);
          setProfileForm({
            name: data.user.name || "",
            phone: data.user.phone || "",
            photoUrl: data.user.photoUrl || "",
          });
        }
      } catch {
        if (active) router.push("/login");
      }
    }
    loadSession();
    return () => {
      active = false;
    };
  }, [router]);

  // ─── Fetch attendance ────────────────────────────────────────────────────────
  const fetchAttendance = useCallback(async (userId: string) => {
    setLoadingAttendance(true);
    try {
      const res = await fetch(`/api/attendance?userId=${userId}`);
      if (!res.ok) return;
      const data = await res.json();
      setAttendance(data.records || []);
    } catch {
      // Ignore transient network errors
    } finally {
      setLoadingAttendance(false);
    }
  }, []);

  // ─── Fetch monthly Excel attendance ─────────────────────────────────────────
  const fetchMonthlyAttendance = useCallback(async () => {
    try {
      const res = await fetch("/api/monthly-attendance?fresh=1", { cache: "no-store" });
      const data = await res.json();
      const months: MonthlyAttendanceData[] = (data.months ?? []).map(
        (m: MonthlyAttendanceData & { id: string }) => ({
          monthLabel: m.monthLabel,
          rawRange: m.rawRange ?? "",
          fileName: m.fileName ?? "",
          records: m.records ?? [],
        })
      );
      setMonthlyAttendance(months);
    } catch {
      // silently ignore
    }
  }, []);

  // ─── Fetch payslip groups ────────────────────────────────────────────────
  const fetchPayslipGroups = useCallback(async () => {
    try {
      const res = await fetch("/api/payslips");
      const data = await res.json();
      setPayslipGroups(data.payslips ?? []);
    } catch {
      setPayslipGroups([]);
    }
  }, []);

  // ─── Fetch leaves ───────────────────────────────────────────────────────────
  const fetchLeaves = useCallback(async (userId: string) => {
    setLoadingLeaves(true);
    try {
      const res = await fetch(`/api/leaves?userId=${userId}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      setMyLeaves(data.leaves || []);
    } catch {
      // Ignore transient network errors
    } finally {
      setLoadingLeaves(false);
    }
  }, []);

  // ─── Fetch WFH ───────────────────────────────────────────────────────────
  const fetchWfh = useCallback(async (userId: string) => {
    setLoadingWfh(true);
    try {
      const res = await fetch(`/api/work-from-home?userId=${userId}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      setMyWfh(data.wfh || []);
    } catch {
      // Ignore transient network errors
    } finally {
      setLoadingWfh(false);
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

  // ─── Fetch resignations ─────────────────────────────────────────────────────
  const fetchResignations = useCallback(async () => {
    setLoadingResignations(true);
    try {
      const res = await fetch("/api/resignations?scope=employee", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      setMyResignations(data.resignations || []);
    } catch {
      // Ignore transient network errors
    } finally {
      setLoadingResignations(false);
    }
  }, []);

  useEffect(() => {
    if (!currentUser) return;
    fetchMonthlyAttendance();
    if (activeTab === "dashboard" || activeTab === "leave") fetchLeaves(currentUser.id);
    if (activeTab === "dashboard" || activeTab === "leave" || activeTab === "wfh") fetchWfh(currentUser.id);
    if (activeTab === "dashboard" || activeTab === "resignation") fetchResignations();
    if (activeTab === "dashboard" || activeTab === "policies" || activeTab === "wfh" || activeTab === "leave") fetchPolicies();
    if (activeTab === "dashboard" || activeTab === "payslip") fetchPayslipGroups();
  }, [activeTab, currentUser, fetchLeaves, fetchPayslipGroups, fetchPolicies, fetchMonthlyAttendance, fetchWfh, fetchResignations]);

  useEffect(() => {
    if (!wfhForm.fromDate || !wfhForm.toDate || !policies) {
      setWfhHolidayNote("");
      return;
    }

    const [safeFrom, safeTo] = wfhForm.fromDate <= wfhForm.toDate
      ? [wfhForm.fromDate, wfhForm.toDate]
      : [wfhForm.toDate, wfhForm.fromDate];
    const end = new Date(safeTo + "T00:00:00");
    const current = new Date(safeFrom + "T00:00:00");
    const notes: string[] = [];

    while (current <= end) {
      const yyyy = current.getFullYear();
      const mm = String(current.getMonth() + 1).padStart(2, "0");
      const dd = String(current.getDate()).padStart(2, "0");
      const dateStr = `${yyyy}-${mm}-${dd}`;
      const label = current.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "2-digit", year: "numeric" });
      const isBank = (policies.bankHolidays || []).includes(dateStr) || isPredefinedBankHoliday(dateStr);
      const isCompany = (policies.companyHolidays || []).includes(dateStr);

      if (isBank) notes.push(`${label} is a bank holiday`);
      else if (isCompany) notes.push(`${label} is a company holiday`);

      current.setDate(current.getDate() + 1);
    }

    if (notes.length > 0) {
      setWfhHolidayNote(`${notes.join(", ")}. These days will not count as present.`);
    } else {
      setWfhHolidayNote("");
    }
  }, [wfhForm.fromDate, wfhForm.toDate, policies]);

  // ─── Submit leave ───────────────────────────────────────────────────────────
  async function handleLeaveSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!currentUser) return;
    setLeaveMsg("");
    setSubmittingLeave(true);

    if (leaveForm.toDate < leaveForm.fromDate) {
      setLeaveMsg("'To Date' cannot be before 'From Date'.");
      setSubmittingLeave(false);
      return;
    }

    const requestedDays = countLeaveWorkingDays(
      leaveForm.fromDate,
      leaveForm.toDate,
      policies?.bankHolidays ?? [],
      policies?.companyHolidays ?? []
    );

    if (requestedDays <= 0) {
      setLeaveMsg("Selected dates only include holidays. Please choose working days.");
      setSubmittingLeave(false);
      return;
    }

    const allocation = computeYearAwareLeaveAllocation({
      employeeName: currentUser.name ?? "",
      employeeCode: currentUser.employeeCode || currentUser.empCode,
      userId: currentUser.id,
      userTotalLeaves: currentUser.totalLeaves,
      policies,
      monthlyAttendance,
      leaveRequests: myLeaves,
      fromDate: leaveForm.fromDate,
      toDate: leaveForm.toDate,
      leaveType: leaveForm.leaveType,
    });

    if (allocation.errorMessage) {
      setLeaveMsg(allocation.errorMessage);
      setSubmittingLeave(false);
      return;
    }

    const annualExceedWarning = allocation.warningMessage || "";

    if (annualExceedWarning) {
      const proceed = window.confirm(`${annualExceedWarning}\nDo you want to continue?`);
      if (!proceed) {
        setLeaveMsg(annualExceedWarning);
        setSubmittingLeave(false);
        return;
      }
    }

    const wfhOverlaps = myWfh.filter((r) => {
      if (r.deletionRequested) return false;
      return rangesOverlap(leaveForm.fromDate, leaveForm.toDate, r.fromDate, r.toDate);
    });

    const wfhPending = wfhOverlaps.filter((r) => r.status === "pending");
    const wfhApproved = wfhOverlaps.filter((r) => r.status === "approved");
    const wfhRejected = wfhOverlaps.filter((r) => r.status === "rejected");

    if (wfhPending.length > 0) {
      const ranges = wfhPending
        .map((r) => overlapRange(leaveForm.fromDate, leaveForm.toDate, r.fromDate, r.toDate))
        .filter(Boolean)
        .map((o) => formatOverlapRange((o as [string, string])[0], (o as [string, string])[1]));
      setLeaveMsg(`Overlaps with pending WFH request(s) on ${ranges.join(", ")}. Please wait until they are resolved.`);
      setSubmittingLeave(false);
      return;
    }

    if (wfhApproved.length > 0) {
      const ranges = wfhApproved
        .map((r) => overlapRange(leaveForm.fromDate, leaveForm.toDate, r.fromDate, r.toDate))
        .filter(Boolean)
        .map((o) => formatOverlapRange((o as [string, string])[0], (o as [string, string])[1]));
      const ok = window.confirm(
        `Overlaps with approved WFH on ${ranges.join(", ")}. If this leave is approved, the WFH will be reversed. Continue?`
      );
      if (!ok) {
        setSubmittingLeave(false);
        return;
      }
    }

    if (wfhRejected.length > 0) {
      const ranges = wfhRejected
        .map((r) => overlapRange(leaveForm.fromDate, leaveForm.toDate, r.fromDate, r.toDate))
        .filter(Boolean)
        .map((o) => formatOverlapRange((o as [string, string])[0], (o as [string, string])[1]));
      const ok = window.confirm(
        `Overlaps with rejected WFH on ${ranges.join(", ")}. Do you want to continue?`
      );
      if (!ok) {
        setSubmittingLeave(false);
        return;
      }
    }

    const overlaps = myLeaves.filter((l) =>
      rangesOverlap(leaveForm.fromDate, leaveForm.toDate, l.fromDate, l.toDate)
    );

    const blocking = overlaps.filter((l) =>
      (l.status === "approved" || l.status === "pending") && !l.deletionRequested
    );

    const deletionPending = overlaps.filter((l) =>
      l.deletionRequested &&
      String(l.deletionStatus ?? "") !== "approved" &&
      !String(l.deletionStatus ?? "").startsWith("overlap_") &&
      (l.status === "approved" || l.status === "pending" || l.status === "rejected")
    );

    const rejectedOverlaps = overlaps.filter((l) => l.status === "rejected" && !l.deletionRequested);

    if (blocking.length > 0) {
      setLeaveMsg("This request overlaps with an existing pending/approved leave. Please adjust the dates.");
      setSubmittingLeave(false);
      return;
    }

    if (deletionPending.length > 0) {
      setLeaveMsg("This request overlaps with a leave that has a deletion request pending. Please adjust the dates.");
      setSubmittingLeave(false);
      return;
    }

    if (rejectedOverlaps.length > 0) {
      const ok = window.confirm(
        "A previous leave request for these dates was rejected. Do you want to submit a new request?"
      );
      if (!ok) {
        setSubmittingLeave(false);
        return;
      }
      setLeaveMsg("Previous overlapping request was rejected. Submitting a new request.");
    }

    try {
      const res = await fetch("/api/leaves", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...leaveForm, userId: currentUser.id }),
      });
      const data: { error?: string; warning?: string; emailSent?: boolean; emailError?: string } = await res.json();

      if (res.ok) {
        const warning = typeof data.warning === "string" ? data.warning : annualExceedWarning;
        const emailStatus = data.emailSent 
          ? "Admin notified via email." 
          : `Admin notification failed${data.emailError ? `: ${data.emailError}` : ""}.`;
          
        setLeaveMsg(
          `${warning ? warning + " " : ""}Leave request submitted successfully. ${emailStatus}`
        );
        setLeaveForm({ fromDate: "", toDate: "", reason: "", leaveType: "PL" });
        fetchLeaves(currentUser.id);
      } else {
        setLeaveMsg(data.error || "Failed to submit leave request.");
      }
    } finally {
      setSubmittingLeave(false);
    }
  }

  // ─── Submit WFH ───────────────────────────────────────────────────────────
  async function handleWfhSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!currentUser) return;
    setWfhMsg("");
    setSubmittingWfh(true);

    if (wfhForm.toDate < wfhForm.fromDate) {
      setWfhMsg("'To Date' cannot be before 'From Date'.");
      setSubmittingWfh(false);
      return;
    }

    const leaveOverlaps = myLeaves.filter((l) => {
      if (l.deletionRequested) return false;
      return rangesOverlap(wfhForm.fromDate, wfhForm.toDate, l.fromDate, l.toDate);
    });

    const leavePending = leaveOverlaps.filter((l) => l.status === "pending");
    const leaveApproved = leaveOverlaps.filter((l) => l.status === "approved");
    const leaveRejected = leaveOverlaps.filter((l) => l.status === "rejected");

    if (leavePending.length > 0) {
      const ranges = leavePending
        .map((l) => overlapRange(wfhForm.fromDate, wfhForm.toDate, l.fromDate, l.toDate))
        .filter(Boolean)
        .map((o) => formatOverlapRange((o as [string, string])[0], (o as [string, string])[1]));
      setWfhMsg(`Overlaps with pending leave request(s) on ${ranges.join(", ")}. Please wait until they are resolved.`);
      setSubmittingWfh(false);
      return;
    }

    if (leaveApproved.length > 0) {
      const ranges = leaveApproved
        .map((l) => overlapRange(wfhForm.fromDate, wfhForm.toDate, l.fromDate, l.toDate))
        .filter(Boolean)
        .map((o) => formatOverlapRange((o as [string, string])[0], (o as [string, string])[1]));
      const ok = window.confirm(
        `Overlaps with approved leave on ${ranges.join(", ")}. If this WFH is approved, the leave will be reversed. Continue?`
      );
      if (!ok) {
        setSubmittingWfh(false);
        return;
      }
    }

    if (leaveRejected.length > 0) {
      const ranges = leaveRejected
        .map((l) => overlapRange(wfhForm.fromDate, wfhForm.toDate, l.fromDate, l.toDate))
        .filter(Boolean)
        .map((o) => formatOverlapRange((o as [string, string])[0], (o as [string, string])[1]));
      const ok = window.confirm(
        `Overlaps with rejected leave on ${ranges.join(", ")}. Do you want to continue?`
      );
      if (!ok) {
        setSubmittingWfh(false);
        return;
      }
    }

    const overlaps = myWfh.filter((r) =>
      rangesOverlap(wfhForm.fromDate, wfhForm.toDate, r.fromDate, r.toDate)
    );

    const blocking = overlaps.filter((r) =>
      (r.status === "approved" || r.status === "pending") && !r.deletionRequested
    );

    const deletionPending = overlaps.filter((r) =>
      r.deletionRequested &&
      String(r.deletionStatus ?? "") !== "approved" &&
      !String(r.deletionStatus ?? "").startsWith("overlap_") &&
      (r.status === "approved" || r.status === "pending" || r.status === "rejected")
    );

    const rejectedOverlaps = overlaps.filter((r) => r.status === "rejected" && !r.deletionRequested);

    if (blocking.length > 0) {
      setWfhMsg("This request overlaps with an existing pending/approved WFH request. Please adjust the dates.");
      setSubmittingWfh(false);
      return;
    }

    if (deletionPending.length > 0) {
      setWfhMsg("This request overlaps with a WFH request that has a deletion request pending. Please adjust the dates.");
      setSubmittingWfh(false);
      return;
    }

    if (rejectedOverlaps.length > 0) {
      const ok = window.confirm(
        "A previous WFH request for these dates was rejected. Do you want to submit a new request?"
      );
      if (!ok) {
        setSubmittingWfh(false);
        return;
      }
      setWfhMsg("Previous overlapping request was rejected. Submitting a new request.");
    }

    try {
      const res = await fetch("/api/work-from-home", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...wfhForm, userId: currentUser.id }),
      });
      const data = await res.json();

      if (res.ok) {
        const emailStatus = data.emailSent 
          ? "Admin notified via email." 
          : `Admin notification failed${data.emailError ? `: ${data.emailError}` : ""}.`;
          
        setWfhMsg(`WFH request submitted successfully. ${emailStatus}`);
        setWfhForm({ fromDate: "", toDate: "", reason: "" });
        fetchWfh(currentUser.id);
      } else {
        setWfhMsg(data.error || "Failed to submit WFH request.");
      }
    } finally {
      setSubmittingWfh(false);
    }
  }

  // ─── Request leave deletion ────────────────────────────────────────────────
  async function handleRequestDeletion(e: React.FormEvent) {
    e.preventDefault();
    if (!deletingLeaveId || !currentUser) return;
    setSubmittingDelete(true);
    try {
      const res = await fetch("/api/leaves", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "request_deletion",
          leaveId: deletingLeaveId,
          deleteReason,
        }),
      });
      if (res.ok) {
        setDeletingLeaveId(null);
        setDeleteReason("");
        fetchLeaves(currentUser.id);
      }
    } finally {
      setSubmittingDelete(false);
    }
  }

  // ─── Request WFH deletion ────────────────────────────────────────────────
  async function handleRequestWfhDeletion(e: React.FormEvent) {
    e.preventDefault();
    if (!deletingWfhId || !currentUser) return;
    setSubmittingWfhDelete(true);
    try {
      const res = await fetch("/api/work-from-home", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "request_deletion",
          wfhId: deletingWfhId,
          deleteReason: wfhDeleteReason,
        }),
      });
      if (res.ok) {
        setDeletingWfhId(null);
        setWfhDeleteReason("");
        fetchWfh(currentUser.id);
      }
    } finally {
      setSubmittingWfhDelete(false);
    }
  }

  // ─── Logout ─────────────────────────────────────────────────────────────────
  async function logout() {
    await fetch("/api/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: "employee" }),
    });
    router.push("/login");
  }

  // ─── Unified leave balance calculation (matches admin page logic) ─────────────
  const currentYear = new Date().getFullYear();
  const activeQuotaYear = leaveForm.fromDate
    ? getDateYear(leaveForm.fromDate, currentYear)
    : (leaveQuotaYearView ?? currentYear);

  const leaveStats = calculateEmployeeLeaveStats({
    employeeName: currentUser?.name ?? "",
    employeeCode: currentUser?.employeeCode || currentUser?.empCode,
    userId: currentUser?.id,
    userTotalLeaves: currentUser?.totalLeaves,
    policies,
    monthlyAttendance,
    leaveRequests: myLeaves,
    targetYear: currentYear,
  });

  const formQuotaStats =
    activeQuotaYear === currentYear
      ? leaveStats
      : calculateEmployeeLeaveStats({
          employeeName: currentUser?.name ?? "",
          employeeCode: currentUser?.employeeCode || currentUser?.empCode,
          userId: currentUser?.id,
          userTotalLeaves: currentUser?.totalLeaves,
          policies,
          monthlyAttendance,
          leaveRequests: myLeaves,
          targetYear: activeQuotaYear,
        });

  const availableQuotaYears = Array.from(
    new Set([
      currentYear,
      ...monthlyAttendance
        .map((m) => new Date("01 " + m.monthLabel).getFullYear())
        .filter((y) => Number.isFinite(y) && y > 1900),
      ...myLeaves
        .map((l) => getDateYear(l.fromDate, currentYear))
        .filter((y) => Number.isFinite(y) && y > 1900),
    ])
  ).sort((a, b) => b - a);

  const annualLimit = leaveStats.annualLimit;
  const approvedLeaveDays = leaveStats.annualTaken;
  const leavesRemaining = leaveStats.annualRemaining;
  const slLimit = formQuotaStats.slLimit;
  const slRemaining = formQuotaStats.slRemaining;
  const plLimit = formQuotaStats.plLimit;
  const plRemaining = formQuotaStats.plRemaining;
  const clLimit = formQuotaStats.clLimit;
  const clRemaining = formQuotaStats.clRemaining;

  useEffect(() => {
    if (!currentUser) return;
    if (leaveForm.leaveType === "SL" && slRemaining <= 0) {
      setLeaveForm((prev) => ({ ...prev, leaveType: clRemaining > 0 ? "CL" : "PL" }));
    } else if (leaveForm.leaveType === "CL" && clRemaining <= 0) {
      setLeaveForm((prev) => ({ ...prev, leaveType: slRemaining > 0 ? "SL" : "PL" }));
    }
  }, [currentUser, slRemaining, clRemaining, leaveForm.leaveType]);

  if (!currentUser) {
    return (
      <DroxcareLoader
        label="Loading Employee Portal"
        sublabel="Fetching your attendance, leaves & payslips..."
      />
    );
  }

  const downloadPayslip = async (record: PayslipRecord) => {
    if (!currentUser) return;
    const pdfBytes = await createPayslipPdfBytes(mapPayslipRecordToPdfInput(record));
    const bytes = Uint8Array.from(pdfBytes);
    const blob = new Blob([bytes], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    const safeName = (currentUser.name ?? "employee").replace(/\s+/g, "_");
    const safeMonth = record.monthLabel.replace(/\s+/g, "_");
    const link = document.createElement("a");
    link.href = url;
    link.download = `Payslip_${safeMonth}_${safeName}.pdf`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const viewPayslip = async (record: PayslipRecord) => {
    if (!currentUser) return;
    const pdfBytes = await createPayslipPdfBytes(mapPayslipRecordToPdfInput(record));
    const bytes = Uint8Array.from(pdfBytes);
    const blob = new Blob([bytes], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    window.open(url, "_blank", "noopener,noreferrer");
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const pendingMyLeaves = myLeaves.filter((l) => !l.employeeHidden && l.status === "pending" && !l.deletionRequested);
  const recentLeaveAlerts = myLeaves
    .filter((l) => !l.employeeHidden)
    .slice(0, 6);
  const pendingMyWfh = myWfh.filter((w) => !w.employeeHidden && w.status === "pending" && !w.deletionRequested);
  const activeResignation =
    myResignations.find(
      (r) => r.status === "pending" || r.status === "discussion" || r.status === "approved"
    ) ?? null;
  const totalEmpAlerts = pendingMyLeaves.length + pendingMyWfh.length + (activeResignation ? 1 : 0);

  const salarySummary = getEmployeeSalarySummary(currentUser);
  const basicSalary = salarySummary.basic;
  const hraAmount = salarySummary.hra;
  const allowanceAmount = salarySummary.otherAllowances;
  const totalMonthlySalary = salarySummary.totalMonthlySalary;

  // ─── Monthly attendance computed values ─────────────────────────────────────
  const userName = normalizeName(currentUser.name);
  const myMonthData = monthlyAttendance.map((m) => ({
    monthLabel: m.monthLabel,
    record: mergeEmpRecords(m.records).find((r) => normalizeName(r.employeeName) === userName) ?? null,
  }));

  const currentMonthLabel = formatMonthLabel(new Date());
  const currentMonthIsUploaded = monthlyAttendance.some((m) => m.monthLabel === currentMonthLabel && m.fileName !== "leave-generated");
  const activeAtt = getEmpEffectiveRecord(
    currentMonthLabel,
    monthlyAttendance.filter((m) => m.fileName !== "leave-generated"),
    userName
  );

  const openEditLeave = (leave: LeaveRequest) => {
    setEditingLeave(leave);
    setEditLeaveForm({
      fromDate: leave.fromDate,
      toDate: leave.toDate,
      leaveType: (leave.leaveType === "SL" || leave.leaveType === "PL" || leave.leaveType === "CL") ? leave.leaveType : "SL",
    });
    setEditLeaveMsg("");
  };

  const submitLeaveModification = async () => {
    if (!currentUser || !editingLeave) return;
    if (!editLeaveForm.fromDate || !editLeaveForm.toDate) {
      setEditLeaveMsg("Please select both From and To dates.");
      return;
    }
    setSubmittingEditLeave(true);
    setEditLeaveMsg("");
    try {
      const res = await fetch("/api/leaves", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: currentUser.id,
          userName: currentUser.name,
          fromDate: editLeaveForm.fromDate,
          toDate: editLeaveForm.toDate,
          reason: `${editingLeave.reason} (Modification request for ${editingLeave.fromDate} to ${editingLeave.toDate}${editingLeave.id ? `; id: ${editingLeave.id}` : ""})`,
          leaveType: editLeaveForm.leaveType,
          modificationOf: editingLeave.id,
        }),
      });

      const data: { error?: string; warning?: string; emailSent?: boolean; emailError?: string } = await res.json();
      if (!res.ok) {
        setEditLeaveMsg(data.error || "Failed to submit modification request.");
        return;
      }
      const emailStatus = data.emailSent
        ? "Email sent to admin."
        : data.emailError
        ? `Email failed: ${data.emailError}`
        : "";

      setEditLeaveMsg(`${data.warning ? data.warning + " " : ""}Modification request submitted successfully. ${emailStatus}`.trim());
      fetchLeaves(currentUser.id);
    } catch {
      setEditLeaveMsg("Failed to submit modification request.");
    } finally {
      setSubmittingEditLeave(false);
    }
  };

  const openEditWfh = (wfh: WfhRequest) => {
    setEditingWfh(wfh);
    setEditWfhForm({
      fromDate: wfh.fromDate,
      toDate: wfh.toDate,
    });
    setEditWfhMsg("");
  };

  const submitWfhModification = async () => {
    if (!currentUser || !editingWfh) return;
    if (!editWfhForm.fromDate || !editWfhForm.toDate) {
      setEditWfhMsg("Please select both From and To dates.");
      return;
    }
    setSubmittingEditWfh(true);
    setEditWfhMsg("");
    try {
      const res = await fetch("/api/work-from-home", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: currentUser.id,
          fromDate: editWfhForm.fromDate,
          toDate: editWfhForm.toDate,
          reason: `${editingWfh.reason} (Modification request for ${editingWfh.fromDate} to ${editingWfh.toDate}${editingWfh.id ? `; id: ${editingWfh.id}` : ""})`,
          modificationOf: editingWfh.id,
        }),
      });

      const data: { error?: string; emailSent?: boolean; emailError?: string } = await res.json();
      if (!res.ok) {
        setEditWfhMsg(data.error || "Failed to submit modification request.");
        return;
      }
      const emailStatus = data.emailSent
        ? "Email sent to admin."
        : data.emailError
        ? `Email failed: ${data.emailError}`
        : "";

      setEditWfhMsg(`Modification request submitted successfully. ${emailStatus}`.trim());
      fetchWfh(currentUser.id);
    } catch {
      setEditWfhMsg("Failed to submit modification request.");
    } finally {
      setSubmittingEditWfh(false);
    }
  };

  // ─── Profile Photo Compression + OTP Profile Save + Report PDF ──────────────
  const handleProfilePhotoPick = async (file: File) => {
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
      setProfileForm((prev) => ({ ...prev, photoUrl: dataUrl }));
      setProfileMsg({
        type: "success",
        text: "Photo selected. Verify with OTP sent to your registered email to save changes.",
      });
    } catch {
      setProfileMsg({ type: "error", text: "Could not read selected image file." });
    }
  };

  const handleSendProfileOtp = async () => {
    if (!currentUser) return;
    if (!profileForm.name.trim()) {
      setProfileMsg({ type: "error", text: "Full name cannot be empty." });
      return;
    }
    setProfileSaving(true);
    setProfileMsg(null);
    try {
      const res = await fetch("/api/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "send_profile_otp",
          expectedUserId: currentUser.id,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setProfileMsg({
          type: "error",
          text: data.error || "Could not send verification OTP to your registered email.",
        });
        return;
      }
      setProfileOtpStep("verify");
      setProfileOtpCode("");
      setProfileMsg({
        type: "success",
        text: data.message || `Verification OTP sent to ${currentUser.email}.`,
      });
    } catch {
      setProfileMsg({ type: "error", text: "Network error while sending verification OTP." });
    } finally {
      setProfileSaving(false);
    }
  };

  const handleVerifyAndSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser) return;
    setProfileSaving(true);
    setProfileMsg(null);
    try {
      const res = await fetch("/api/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "verify_and_save_profile",
          expectedUserId: currentUser.id,
          code: profileOtpCode.trim(),
          name: profileForm.name.trim(),
          phone: profileForm.phone.trim(),
          photoUrl: profileForm.photoUrl,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setProfileMsg({
          type: "error",
          text: data.error || "OTP verification failed.",
        });
        return;
      }
      if (data.user) {
        setCurrentUser(data.user);
        setProfileForm({
          name: data.user.name || "",
          phone: data.user.phone || "",
          photoUrl: data.user.photoUrl || "",
        });
      }
      setProfileOtpStep("edit");
      setProfileOtpCode("");
      setProfileMsg({
        type: "success",
        text: data.message || "Profile verified and updated successfully.",
      });
    } catch {
      setProfileMsg({ type: "error", text: "Network error saving profile details." });
    } finally {
      setProfileSaving(false);
    }
  };

  const handleEmployeeReport = async (mode: "view" | "download") => {
    if (!currentUser) return;
    setGeneratingReport(true);
    try {
      const reportYear = new Date().getFullYear();
      const sortedMonths = [...monthlyAttendance].sort(
        (a, b) => new Date("01 " + a.monthLabel).getTime() - new Date("01 " + b.monthLabel).getTime()
      );
      const monthlyRows = sortedMonths
        .map((m) => {
          const rec = mergeEmpRecords(m.records || []).find(
            (r) =>
              normalizeName(r.employeeName) === userName ||
              fuzzySalaryNameMatch(r.employeeName, currentUser.name)
          );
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

      const pdfBytes = await createEmployeeReportPdfBytes({
        employee: {
          id: currentUser.id,
          name: currentUser.name,
          employeeCode: currentUser.employeeCode || currentUser.empCode || "—",
          email: currentUser.email,
          phone: currentUser.phone || "—",
          role: currentUser.role,
          designation: currentUser.designation || "Employee",
          department: currentUser.department || "General",
          dateOfJoining: currentUser.dateOfJoining || currentUser.doj || "—",
          bankAccount: currentUser.bankAccount || "—",
          ifscCode: currentUser.ifscCode || "—",
          photoUrl: currentUser.photoUrl,
        },
        salarySummary: {
          basic: salarySummary.basic,
          hra: salarySummary.hra,
          otherAllowances: salarySummary.otherAllowances,
          totalMonthlySalary: salarySummary.totalMonthlySalary,
        },
        leaveStats,
        monthlyRows,
        leaves: myLeaves.filter((l) => !l.employeeHidden),
        wfhRequests: myWfh.filter((w) => !w.employeeHidden),
        reportYear,
      });

      const blob = new Blob([Uint8Array.from(pdfBytes)], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      if (mode === "view") {
        window.open(url, "_blank", "noopener,noreferrer");
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      } else {
        const safeFile = (currentUser.name || "Employee").replace(/[^a-zA-Z0-9_-]+/g, "_");
        const link = document.createElement("a");
        link.href = url;
        link.download = `Droxcare_Employee_Report_${safeFile}_${reportYear}.pdf`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
      }
    } finally {
      setGeneratingReport(false);
    }
  };

  async function handleSendResignationOtp() {
    if (!currentUser) return;
    if (!resignationForm.subject.trim()) {
      setResignationMsg({ type: "error", text: "Please enter a Subject for your resignation email." });
      return;
    }
    if (!resignationForm.reason.trim()) {
      setResignationMsg({ type: "error", text: "Please specify your reason for resignation." });
      return;
    }
    if (resignationConfirmText.trim().toUpperCase() !== "RESIGN") {
      setResignationMsg({
        type: "error",
        text: 'Danger Zone guard: please type "RESIGN" to request verification OTP.',
      });
      return;
    }
    setSubmittingResignation(true);
    setResignationMsg(null);
    try {
      const res = await fetch("/api/resignations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "send_submit_otp",
          expectedUserId: currentUser.id,
          subject: resignationForm.subject.trim(),
          reason: resignationForm.reason.trim(),
          confirmText: resignationConfirmText.trim(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
      };
      if (!res.ok) {
        setResignationMsg({
          type: "error",
          text: data.error || "Could not send verification OTP.",
        });
        return;
      }
      setResignationOtpStep("verify");
      setResignationOtpCode("");
      setResignationMsg({
        type: "success",
        text: data.message || `6-digit verification OTP sent to ${currentUser.email}.`,
      });
    } catch {
      setResignationMsg({ type: "error", text: "Network error sending verification OTP." });
    } finally {
      setSubmittingResignation(false);
    }
  }

  async function handleSubmitResignation(e: React.FormEvent) {
    e.preventDefault();
    if (!currentUser) return;
    if (resignationOtpStep !== "verify") {
      await handleSendResignationOtp();
      return;
    }
    if (!resignationForm.subject.trim()) {
      setResignationMsg({ type: "error", text: "Please enter a Subject for your resignation email." });
      return;
    }
    if (!resignationForm.reason.trim()) {
      setResignationMsg({ type: "error", text: "Please specify your reason for resignation." });
      return;
    }
    if (resignationConfirmText.trim().toUpperCase() !== "RESIGN") {
      setResignationMsg({ type: "error", text: 'Please type "RESIGN" to confirm submission.' });
      return;
    }
    if (!resignationOtpCode.trim()) {
      setResignationMsg({ type: "error", text: "Please enter the 6-digit OTP sent to your email." });
      return;
    }
    setSubmittingResignation(true);
    setResignationMsg(null);
    try {
      const res = await fetch("/api/resignations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "submit",
          expectedUserId: currentUser.id,
          subject: resignationForm.subject.trim(),
          reason: resignationForm.reason.trim(),
          requestedLastWorkingDate: resignationForm.requestedLastWorkingDate || undefined,
          details: resignationForm.details.trim(),
          confirmText: resignationConfirmText.trim(),
          otpCode: resignationOtpCode.trim(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        adminEmailSent?: boolean;
        employeeEmailSent?: boolean;
        message?: string;
      };
      if (!res.ok) {
        setResignationMsg({ type: "error", text: data.error || "Failed to submit resignation." });
        return;
      }
      setResignationForm({ subject: "", reason: "", requestedLastWorkingDate: "", details: "" });
      setResignationConfirmText("");
      setResignationOtpCode("");
      setResignationOtpStep("form");
      const emailInfo =
        data.adminEmailSent && data.employeeEmailSent
          ? "Formal resignation sent successfully to HR Admin, and a copy has been sent to your email."
          : data.adminEmailSent
          ? "Sent successfully to HR Admin."
          : "Saved in portal (check SMTP settings if email did not deliver).";
      setResignationMsg({
        type: "success",
        text: `${data.message || "Resignation sent successfully."} ${emailInfo}`,
      });
      await fetchResignations();
    } catch {
      setResignationMsg({ type: "error", text: "Network error submitting resignation." });
    } finally {
      setSubmittingResignation(false);
    }
  }

  async function handleWithdrawResignation(resignationId: string) {
    setWithdrawingResignationId(resignationId);
    setResignationMsg(null);
    try {
      const res = await fetch("/api/resignations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "withdraw",
          resignationId,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) {
        setResignationMsg({ type: "error", text: data.error || "Could not withdraw resignation." });
        return;
      }
      setResignationMsg({
        type: "success",
        text: data.message || "Resignation withdrawn cleanly.",
      });
      await fetchResignations();
    } catch {
      setResignationMsg({ type: "error", text: "Network error withdrawing resignation." });
    } finally {
      setWithdrawingResignationId(null);
    }
  }

  // ─── UI ──────────────────────────────────────────────────────────────────────
  const greetingHour = new Date().getHours();
  const greetingText = greetingHour < 12 ? "Good Morning" : greetingHour < 17 ? "Good Afternoon" : "Good Evening";

  const navItems: Array<{ id: Tab; label: string; badge?: number; icon: string }> = [
    { id: "dashboard", label: "Dashboard", icon: "M4 5a1 1 0 011-1h4a1 1 0 011 1v5a1 1 0 01-1 1H5a1 1 0 01-1-1V5zm10 0a1 1 0 011-1h4a1 1 0 011 1v2a1 1 0 01-1 1h-4a1 1 0 01-1-1V5zm-10 9a1 1 0 011-1h4a1 1 0 011 1v5a1 1 0 01-1 1H5a1 1 0 01-1-1v-5zm10-3a1 1 0 011-1h4a1 1 0 011 1v8a1 1 0 01-1 1h-4a1 1 0 01-1-1v-8z" },
    { id: "payslip", label: "My Payslips", icon: "M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" },
    { id: "leave", label: "Leave Requests", badge: pendingMyLeaves.length, icon: "M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" },
    { id: "wfh", label: "Work From Home", badge: pendingMyWfh.length, icon: "M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" },
    { id: "documents", label: "Documents & Letters", icon: "M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" },
    { id: "resignation", label: "Resignation", badge: activeResignation ? 1 : 0, icon: "M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" },
    { id: "policies", label: "Holidays & Policies", icon: "M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" },
    { id: "profile", label: "Profile Settings", icon: "M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" },
  ];

  return (
    <div className="min-h-screen bg-[#F8F9FA] text-[#424242] flex">
      {mobileSidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-[#121214]/60 backdrop-blur-sm lg:hidden animate-fade"
          onClick={() => setMobileSidebarOpen(false)}
        />
      )}

      {/* Droxcare Ink/Plum Sidebar */}
      <aside
        className={`fixed lg:sticky top-0 left-0 z-50 h-screen w-64 shrink-0 hris-sidebar text-white flex flex-col overflow-hidden shadow-2xl shadow-black/30 transition-transform duration-300 ease-out ${
          mobileSidebarOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0"
        }`}
      >
        <TriangularAmbientBg variant="dark" />

        <div className="relative px-6 pt-7 pb-5 flex items-center justify-between border-b border-white/10">
          <DroxcareLogo theme="dark" size="md" subtitle="Employee Portal" />
          <button
            onClick={() => setMobileSidebarOpen(false)}
            className="lg:hidden text-white/80 hover:text-[#FFAC80] text-lg"
            aria-label="Close menu"
          >
            ✕
          </button>
        </div>

        <div className="relative flex-1 overflow-y-auto px-3.5 py-4 flex flex-col justify-between">
          <div>
            <p className="px-3 text-[10px] font-bold uppercase tracking-widest text-[#FFAC80]/75 mb-2">
              Menu
            </p>
            <nav className="space-y-1">
              {navItems.map((item) => {
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileSidebarOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-medium transition-all duration-200 ${
                      isActive
                        ? "bg-[#FF5800] text-white font-bold shadow-lg shadow-orange-950/35 translate-x-0.5"
                        : "text-slate-200 hover:bg-white/10 hover:text-[#FFAC80] hover:translate-x-0.5"
                    }`}
                  >
                    <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={item.icon} />
                    </svg>
                    <span className="flex-1 text-left">{item.label}</span>
                    {typeof item.badge === "number" && item.badge > 0 && (
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                          isActive ? "bg-white text-[#FF5800]" : "bg-[#FF5800] text-white"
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

          <div className="pt-4 pb-4 border-t border-white/15">
            <button
              onClick={logout}
              className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-medium text-rose-100 hover:bg-rose-500/25 hover:text-white transition-all duration-200"
            >
              <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
              </svg>
              <span>Logout</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-20 bg-white/90 backdrop-blur-md border-b border-slate-200/80">
          <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 h-16 sm:h-20 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <button
                onClick={() => setMobileSidebarOpen(true)}
                className="lg:hidden p-2 rounded-xl bg-orange-50 text-[#FF5800] hover:bg-orange-100 transition-colors"
                aria-label="Open menu"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
                </svg>
              </button>
              <div>
                <h1 className="text-base sm:text-lg font-bold text-[#121214] capitalize">
                  {navItems.find((n) => n.id === activeTab)?.label || "Dashboard"}
                </h1>
                <p className="text-[11px] text-[#424242] hidden sm:block">Cycle: {currentMonthLabel}</p>
              </div>
            </div>

            <div className="flex items-center gap-3 relative">
              <div className="relative">
                <button
                  onClick={() => setNotificationsOpen((v) => !v)}
                  title="Leave & WFH notifications"
                  className="relative p-2.5 rounded-full bg-[#F4F5F7] hover:bg-orange-50 text-[#424242] hover:text-[#FF5800] transition-colors"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
                  </svg>
                  {(totalEmpAlerts > 0 || plRemaining <= 0) && (
                    <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-[#FF5800] text-white text-[9px] font-bold flex items-center justify-center">
                      {totalEmpAlerts > 0 ? totalEmpAlerts : "!"}
                    </span>
                  )}
                </button>

                {notificationsOpen && (
                  <div className="absolute right-0 mt-2 w-80 sm:w-96 rounded-2xl bg-white border border-slate-200 shadow-2xl z-50 overflow-hidden animate-modal">
                    <div className="px-4 py-3 bg-[#121214] text-white flex items-center justify-between">
                      <span className="text-xs font-bold tracking-wide">Leave &amp; Request Updates</span>
                      <button
                        onClick={() => setNotificationsOpen(false)}
                        className="text-white/70 hover:text-white text-xs"
                      >
                        ✕
                      </button>
                    </div>
                    <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                      {activeResignation && (
                        <button
                          onClick={() => {
                            setNotificationsOpen(false);
                            setActiveTab("resignation");
                          }}
                          className="w-full text-left px-4 py-3 bg-blue-50/70 hover:bg-blue-100/70 transition-colors flex items-start gap-2.5"
                        >
                          <span className="w-2 h-2 rounded-full bg-blue-600 mt-1.5 shrink-0" />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-bold text-slate-800">
                              Resignation •{" "}
                              {activeResignation.status === "discussion"
                                ? "Discussion / Call Scheduled"
                                : activeResignation.status === "approved"
                                ? "Approved"
                                : "Pending Review"}
                            </div>
                            <div className="text-[11px] text-slate-600 truncate mt-0.5">
                              {activeResignation.status === "discussion"
                                ? activeResignation.discussionCallAt || activeResignation.discussionNote || "Check message from HR"
                                : activeResignation.status === "approved"
                                ? `Last Day: ${formatResignationDateDisplay(activeResignation.lastWorkingDate)} • Ex-Emp: ${formatResignationDateDisplay(activeResignation.exEmployeeEffectiveDate)}`
                                : activeResignation.reason}
                            </div>
                          </div>
                        </button>
                      )}
                      {plRemaining <= 0 && (
                        <div className="px-4 py-3 bg-rose-50/70 text-xs text-rose-800 flex items-start gap-2.5">
                          <span className="w-2 h-2 rounded-full bg-rose-500 mt-1 shrink-0" />
                          <div>
                            <div className="font-bold">Paid Leave (PL) Quota Exhausted</div>
                            <div className="text-[11px] text-rose-700 mt-0.5">
                              0 of {plLimit} Paid Leave days left this year.
                            </div>
                          </div>
                        </div>
                      )}
                      {recentLeaveAlerts.length === 0 ? (
                        <div className="px-4 py-6 text-center text-xs text-slate-400">
                          No leave updates yet.
                        </div>
                      ) : (
                        recentLeaveAlerts.map((l) => {
                          const statusBadge = l.deletionRequested
                            ? l.deletionStatus === "approved"
                              ? "Deletion Approved"
                              : l.deletionStatus === "rejected"
                              ? "Deletion Rejected"
                              : "Deletion Pending"
                            : l.status === "approved"
                            ? "Approved"
                            : l.status === "rejected"
                            ? "Rejected"
                            : "Pending Approval";
                          const dotColor = l.deletionRequested
                            ? "bg-amber-500"
                            : l.status === "approved"
                            ? "bg-emerald-500"
                            : l.status === "rejected"
                            ? "bg-rose-500"
                            : "bg-[#FF5800]";
                          return (
                            <button
                              key={l.id}
                              onClick={() => {
                                setNotificationsOpen(false);
                                setActiveTab("leave");
                                setLeaveFilter(
                                  l.deletionRequested
                                    ? "deleted"
                                    : l.status === "approved"
                                    ? "approved"
                                    : l.status === "rejected"
                                    ? "rejected"
                                    : "pending"
                                );
                              }}
                              className="w-full text-left px-4 py-3 hover:bg-slate-50 transition-colors flex items-start gap-2.5"
                            >
                              <span className={`w-2 h-2 rounded-full mt-1.5 shrink-0 ${dotColor}`} />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-xs font-bold text-slate-800">
                                    {l.leaveType || "Leave"} • {statusBadge}
                                  </span>
                                  <span className="text-[10px] text-slate-400">{l.postedOn || ""}</span>
                                </div>
                                <div className="text-[11px] text-slate-500 truncate mt-0.5">
                                  {l.fromDate} → {l.toDate}
                                </div>
                              </div>
                            </button>
                          );
                        })
                      )}
                    </div>
                    <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-100 text-right">
                      <button
                        onClick={() => {
                          setNotificationsOpen(false);
                          setActiveTab("leave");
                        }}
                        className="text-xs font-semibold text-[#FF5800] hover:text-[#B83D00]"
                      >
                        Go to Leave Requests →
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <button
                onClick={() => setActiveTab("leave")}
                className="hidden sm:inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#FF5800] hover:bg-[#E04D00] text-white text-xs font-semibold shadow-sm shadow-orange-500/25 transition-all active:scale-95"
              >
                <span>+ Apply Leave</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("profile")}
                title="Open Profile Settings"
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
                    {currentUser.name?.[0]?.toUpperCase() || "E"}
                  </div>
                )}
                <div className="hidden md:block text-left">
                  <div className="text-xs font-bold text-[#121214] leading-tight">{currentUser.name}</div>
                  <div className="text-[10px] text-[#424242] font-medium">{currentUser.designation || "Employee"}</div>
                </div>
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
        {/* ── Dashboard Tab ────────────────────────────────────────────────── */}
        {activeTab === "dashboard" && (
          <div className="space-y-6 animate-enter">
            {activeResignation && (
              <div
                onClick={() => setActiveTab("resignation")}
                className={`cursor-pointer rounded-2xl border px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-all hover:shadow-md ${
                  activeResignation.status === "approved"
                    ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                    : activeResignation.status === "discussion"
                    ? "bg-blue-50 border-blue-200 text-blue-900"
                    : "bg-amber-50 border-amber-200 text-amber-900"
                }`}
              >
                <div className="text-xs sm:text-sm">
                  <span className="font-bold">
                    Resignation Status:{" "}
                    {activeResignation.status === "discussion"
                      ? "Discussion / Call Scheduled"
                      : activeResignation.status === "approved"
                      ? "Approved"
                      : "Pending Admin Review"}
                  </span>
                  <div className="text-xs opacity-90 mt-0.5">
                    {activeResignation.status === "discussion"
                      ? `${activeResignation.discussionCallAt ? `Call: ${activeResignation.discussionCallAt} • ` : ""}${activeResignation.discussionNote || "HR would like to discuss your resignation."}`
                      : activeResignation.status === "approved"
                      ? `Last Working Date: ${formatResignationDateDisplay(activeResignation.lastWorkingDate)} • Auto Ex-Employee Date: ${formatResignationDateDisplay(activeResignation.exEmployeeEffectiveDate)}`
                      : `Submitted on ${formatResignationDateDisplay(activeResignation.submittedOn)} — Awaiting HR Admin review.`}
                  </div>
                </div>
                <span className="text-xs font-bold underline shrink-0">View Timeline →</span>
              </div>
            )}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            <div className="xl:col-span-8 space-y-6">
              {/* Hero Welcome Banner */}
              <div className="hris-banner rounded-3xl p-6 sm:p-8 text-white relative overflow-hidden shadow-xl shadow-black/20 animate-enter">
                <TriangularAmbientBg variant="orange" />
                <div className="relative z-10 flex flex-col sm:flex-row sm:items-center justify-between gap-6">
                  <div>
                    <span className="inline-block px-3 py-1 rounded-full bg-[#FF5800]/25 border border-[#FFAC80]/30 text-[#FFAC80] text-[11px] font-semibold tracking-wide uppercase mb-3">
                      {currentMonthLabel} Overview
                    </span>
                    <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
                      {greetingText}, {currentUser.name}!
                    </h2>
                    <p className="text-slate-200 text-sm mt-2">
                      You have <strong className="text-[#FFAC80]">{leavesRemaining}</strong> annual leave day(s) remaining out of {annualLimit}.
                    </p>
                    <div className="mt-5 flex flex-wrap gap-3">
                      <button
                        onClick={() => setActiveTab("payslip")}
                        className="px-5 py-2.5 rounded-xl bg-[#FF5800] hover:bg-[#E04D00] text-white font-bold text-xs sm:text-sm shadow-lg shadow-orange-950/35 transition-all active:scale-95"
                      >
                        View Payslips
                      </button>
                      <button
                        onClick={() => setActiveTab("leave")}
                        className="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-[#FFAC80] font-semibold text-xs sm:text-sm transition-all"
                      >
                        Apply Leave
                      </button>
                    </div>
                  </div>
                  <div className="hidden sm:flex items-center justify-center shrink-0 animate-float">
                    <div className="w-36 h-36 rounded-3xl bg-[#121214]/75 backdrop-blur-md border border-[#FFAC80]/35 p-4 flex flex-col justify-between shadow-inner">
                      <span className="text-[11px] font-semibold text-[#FFAC80] uppercase">
                        {currentUser.employmentType === "intern" ? "Monthly Stipend" : "Monthly Gross"}
                      </span>
                      <div>
                        <div className="text-2xl font-black text-white">₹{totalMonthlySalary.toLocaleString("en-IN")}</div>
                        <div className="text-[11px] text-slate-300 mt-0.5">
                          {currentUser.employmentType === "intern" ? "Internship Stipend" : "Master Package"}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Salary & Attendance KPIs */}
              <div className="hris-card p-5 sm:p-6 animate-enter stagger-1">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-5">
                  <h3 className="text-base sm:text-lg font-bold text-slate-800">
                    {currentUser.employmentType === "intern" ? "Stipend & Attendance Summary" : "Salary & Attendance Summary"}
                  </h3>
                  <span className="text-xs font-semibold text-[#FF5800] bg-[#FFF4EE] px-3 py-1 rounded-full">{currentMonthLabel}</span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                  {currentUser.employmentType === "intern" ? (
                    <StatCard label="Monthly Stipend" value={`₹${totalMonthlySalary.toLocaleString("en-IN")}`} color="indigo" />
                  ) : (
                    <>
                      <StatCard label="Basic Salary" value={`₹${basicSalary.toLocaleString("en-IN")}`} color="indigo" />
                      <StatCard label="HRA" value={`₹${hraAmount.toLocaleString("en-IN")}`} color="blue" />
                      <StatCard label="Allowances" value={`₹${allowanceAmount.toLocaleString("en-IN")}`} color="orange" />
                      <StatCard label="Monthly Gross" value={`₹${totalMonthlySalary.toLocaleString("en-IN")}`} color="indigo" />
                    </>
                  )}
                  <StatCard
                    label="Leaves Left"
                    value={String(leavesRemaining < 0 ? 0 : leavesRemaining)}
                    color={leavesRemaining <= 2 ? "red" : "green"}
                  />

                  {currentMonthIsUploaded && activeAtt ? (
                    <>
                      <StatCard label="Present" value={String(activeAtt.present)} color="green" />
                      <StatCard label="Absent" value={String(activeAtt.absent)} color={activeAtt.absent > 0 ? "red" : "green"} />
                      <StatCard label="Leaves Taken" value={String(activeAtt.leaves)} color="orange" />
                    </>
                  ) : (
                    <div className="col-span-2 sm:col-span-3 flex items-center justify-center rounded-2xl bg-slate-50 border border-dashed border-slate-200 p-4 text-xs text-slate-400">
                      {currentMonthIsUploaded ? `No attendance row found for ${currentMonthLabel}.` : `Attendance for ${currentMonthLabel} not uploaded yet.`}
                    </div>
                  )}
                </div>
              </div>

              {/* Transparent Salary Calculation Breakdown */}
              {(() => {
                const userKey = normalizeSalaryName(currentUser.name ?? "");
                const userCode = normalizeSalaryName(String(currentUser.employeeCode ?? currentUser.empCode ?? ""));
                const matchesRecord = (record: PayslipRecord): boolean => {
                  const recordName = normalizeSalaryName(record.employeeName ?? "");
                  const recordId = String(record.employeeId ?? "").trim();
                  const recordCode = normalizeSalaryName(String(record.employeeCode ?? ""));
                  if (currentUser.id && recordId === String(currentUser.id).trim()) return true;
                  if (userCode && userCode !== "—" && userCode !== "-" && recordCode === userCode) return true;
                  if (recordName && userKey && recordName === userKey) return true;
                  if (recordName && userKey && fuzzySalaryNameMatch(recordName, userKey)) return true;
                  return false;
                };

                const availableMonthsSet = new Set<string>();
                for (const g of payslipGroups) {
                  if (g.records.some(matchesRecord)) availableMonthsSet.add(g.monthLabel);
                }
                for (const m of monthlyAttendance) {
                  if (m.records?.some((r) => normalizeName(r.employeeName) === userName || fuzzySalaryNameMatch(r.employeeName, currentUser.name))) {
                    availableMonthsSet.add(m.monthLabel);
                  }
                }
                if (availableMonthsSet.size === 0) availableMonthsSet.add(currentMonthLabel);

                const sortedMonthOptions = Array.from(availableMonthsSet).sort(
                  (a, b) => new Date("01 " + b).getTime() - new Date("01 " + a).getTime()
                );
                const selectedCalcMonth =
                  calcMonthLabel && availableMonthsSet.has(calcMonthLabel)
                    ? calcMonthLabel
                    : sortedMonthOptions[0] ?? currentMonthLabel;

                const selectedPayslip =
                  payslipGroups
                    .find((g) => g.monthLabel === selectedCalcMonth)
                    ?.records.find(matchesRecord) ?? null;

                const selectedAttMonth = monthlyAttendance.find((m) => m.monthLabel === selectedCalcMonth);
                const selectedAttRec = selectedAttMonth
                  ? mergeEmpRecords(selectedAttMonth.records).find(
                      (r) => normalizeName(r.employeeName) === userName || fuzzySalaryNameMatch(r.employeeName, currentUser.name)
                    ) ?? null
                  : null;

                return (
                  <div className="hris-card p-5 sm:p-6 animate-enter stagger-2">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                      <div>
                        <h3 className="text-base sm:text-lg font-bold text-slate-800">Monthly Salary Breakdown</h3>
                        <p className="text-xs text-slate-500 mt-0.5">
                          Summary of your earnings, attendance days, deductions, and net take-home pay.
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <label className="text-xs font-semibold text-slate-500">Month:</label>
                        <select
                          value={selectedCalcMonth}
                          onChange={(e) => setCalcMonthLabel(e.target.value)}
                          className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs sm:text-sm font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                        >
                          {sortedMonthOptions.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <SalaryCalculationBreakdown
                      monthLabel={selectedCalcMonth}
                      payslip={selectedPayslip}
                      salarySummary={salarySummary}
                      attendance={selectedAttRec}
                    />
                  </div>
                );
              })()}

              {/* Leave Donut + Leave Balances Breakdown */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <AttendanceDonutChart
                  title={`Annual Leave Balance (${currentYear})`}
                  centerValue={`${leavesRemaining}`}
                  centerLabel={`of ${annualLimit} left`}
                  segments={[
                    { label: "Available", value: leavesRemaining, color: "#FF5800", bgDot: "bg-[#FF5800]" },
                    { label: "Taken This Year", value: approvedLeaveDays, color: "#121214", bgDot: "bg-[#121214]" },
                  ]}
                />

                <div className="hris-card p-5 sm:p-6 animate-enter stagger-3 space-y-3">
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-base sm:text-lg font-bold text-slate-800">Leave Quotas</h3>
                    <span className="text-xs font-bold text-[#B83D00] bg-[#FFF4EE] px-2.5 py-1 rounded-full">
                      {leavesRemaining} / {annualLimit} left
                    </span>
                  </div>

                  {[
                    { code: "PL", name: "Paid Leave", rem: plRemaining, limit: plLimit, tone: "green" },
                    { code: "SL", name: "Sick Leave", rem: slRemaining, limit: slLimit, tone: "blue" },
                    { code: "CL", name: "Casual Leave", rem: clRemaining, limit: clLimit, tone: "purple" },
                  ].map((q) => {
                    const exhausted = q.rem <= 0;
                    const pct = q.limit > 0 ? Math.min(100, Math.round((q.rem / q.limit) * 100)) : 0;
                    return (
                      <div
                        key={q.code}
                        className={`p-3.5 rounded-2xl border flex flex-col gap-2 ${
                          exhausted
                            ? "border-rose-200 bg-rose-50/50"
                            : q.tone === "green"
                            ? "border-emerald-100 bg-emerald-50/60"
                            : q.tone === "blue"
                            ? "border-sky-100 bg-sky-50/60"
                            : "border-orange-100 bg-[#FFF4EE]/70"
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <div>
                            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                              {q.code} — {q.name}
                            </span>
                            <p className="text-base font-extrabold text-slate-900 mt-0.5">
                              {q.rem} <span className="text-xs font-normal text-slate-500">/ {q.limit} left</span>
                            </p>
                          </div>
                          {exhausted ? (
                            <span className="px-2.5 py-1 rounded-full bg-rose-100 text-rose-700 text-[10px] font-bold uppercase">
                              Exhausted
                            </span>
                          ) : (
                            <span className="w-8 h-8 rounded-full bg-white/90 text-[#121214] border border-slate-200/70 flex items-center justify-center font-bold text-xs">
                              {q.code}
                            </span>
                          )}
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-white/80 overflow-hidden">
                          <div
                            className={`h-full rounded-full ${exhausted ? "bg-rose-400" : "bg-[#FF5800]"}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="hris-card p-5 sm:p-6 animate-enter stagger-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                  <h3 className="text-base sm:text-lg font-bold text-slate-800">Profile Details &amp; HR Report</h3>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleEmployeeReport("view")}
                      disabled={generatingReport}
                      className="px-3 py-1.5 rounded-xl bg-[#121214] hover:bg-[#1B1319] disabled:opacity-50 text-white text-xs font-bold transition-colors"
                    >
                      {generatingReport ? "Opening…" : "View Report PDF"}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleEmployeeReport("download")}
                      disabled={generatingReport}
                      className="px-3 py-1.5 rounded-xl bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-50 text-white text-xs font-bold transition-colors"
                    >
                      Download PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab("profile")}
                      className="px-3 py-1.5 rounded-xl bg-[#FFF4EE] hover:bg-[#FFE5D6] text-[#B83D00] text-xs font-bold transition-colors"
                    >
                      Edit Profile
                    </button>
                  </div>
                </div>
                <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-sm">
                  <div className="p-3.5 rounded-xl bg-slate-50">
                    <dt className="text-slate-400 text-xs">Full Name</dt>
                    <dd className="text-slate-800 font-bold mt-1">{currentUser.name}</dd>
                  </div>
                  <div className="p-3.5 rounded-xl bg-slate-50">
                    <dt className="text-slate-400 text-xs">Phone Number</dt>
                    <dd className="text-slate-800 font-bold mt-1">{currentUser.phone || "Not added yet"}</dd>
                  </div>
                  <div className="p-3.5 rounded-xl bg-slate-50">
                    <dt className="text-slate-400 text-xs">Registered Email</dt>
                    <dd className="text-slate-800 font-bold mt-1 truncate">{currentUser.email}</dd>
                  </div>
                  <div className="p-3.5 rounded-xl bg-slate-50">
                    <dt className="text-slate-400 text-xs">Designation / Role</dt>
                    <dd className="mt-1">
                      <span className="inline-block bg-[#FFE5D6] text-[#B83D00] text-xs font-bold px-3 py-1 rounded-full capitalize">
                        {currentUser.designation || currentUser.role}
                      </span>
                    </dd>
                  </div>
                </dl>
              </div>

              <EmployeeBiometricLogCard />
            </div>

            <div className="xl:col-span-4 space-y-6">
              {(() => {
                const personalMonthRecords: EmployeeMonthRecordInput[] = monthlyAttendance
                  .map((m) => {
                    const matched =
                      mergeEmpRecords(m.records).find(
                        (r) =>
                          normalizeName(r.employeeName) === userName ||
                          fuzzySalaryNameMatch(r.employeeName, currentUser.name)
                      ) ?? null;
                    if (!matched) return null;
                    return {
                      monthLabel: m.monthLabel,
                      fileName: m.fileName,
                      present: matched.present,
                      absent: matched.absent,
                      leaves: matched.leaves,
                      daily: matched.daily,
                    } as EmployeeMonthRecordInput;
                  })
                  .filter((item): item is EmployeeMonthRecordInput => item !== null);

                const activeEmpMonthRec =
                  personalMonthRecords.find((m) => m.monthLabel === calcMonthLabel) ??
                  personalMonthRecords[personalMonthRecords.length - 1] ??
                  null;
                const empFlagSummary = activeEmpMonthRec
                  ? computeAttendanceFlagSummary(activeEmpMonthRec)
                  : null;

                return (
                  <div className="space-y-4">
                    {activeEmpMonthRec && empFlagSummary && (
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-bold uppercase tracking-wide text-slate-500">
                            My Attendance Breakdown ({activeEmpMonthRec.monthLabel})
                          </span>
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                const logoBytes = await fetchPublicAssetBytes("/icon-192.png");
                                const pdfBytes = await createEmployeeMonthlyAttendancePdfBytes({
                                  employeeName: currentUser.name,
                                  employeeCode: String((currentUser as { employeeCode?: string }).employeeCode || "-"),
                                  designation: currentUser.designation,
                                  department: currentUser.department,
                                  email: currentUser.email,
                                  monthLabel: activeEmpMonthRec.monthLabel,
                                  present: activeEmpMonthRec.present,
                                  leaves: activeEmpMonthRec.leaves,
                                  absent: activeEmpMonthRec.absent,
                                  daily: activeEmpMonthRec.daily,
                                  logoBytes,
                                });
                                const blob = new Blob([Uint8Array.from(pdfBytes)], { type: "application/pdf" });
                                const url = URL.createObjectURL(blob);
                                const link = document.createElement("a");
                                link.href = url;
                                link.download = `Attendance_Report_${currentUser.name.replace(/[^a-z0-9_-]+/gi, "_")}_${activeEmpMonthRec.monthLabel.replace(/[^a-z0-9_-]+/gi, "_")}.pdf`;
                                document.body.appendChild(link);
                                link.click();
                                document.body.removeChild(link);
                                URL.revokeObjectURL(url);
                              } catch {
                                // Non-fatal
                              }
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#121214] hover:bg-[#FF5800] text-white text-xs font-bold transition-colors cursor-pointer"
                          >
                            Download Attendance PDF
                          </button>
                        </div>

                        <AttendanceStatusBar
                          title={`${activeEmpMonthRec.monthLabel} Attendance & Late Flags`}
                          onTimeDays={empFlagSummary.onTimeDays}
                          untrackedPresentDays={empFlagSummary.untrackedPresentDays}
                          lateYellowDays={empFlagSummary.lateYellowDays}
                          lateRedDays={empFlagSummary.lateRedDays}
                          wfhDays={empFlagSummary.wfhDays}
                          leaveDays={empFlagSummary.leaveDays}
                          absentDays={empFlagSummary.absentDays}
                          attendanceRate={empFlagSummary.attendanceRate}
                          punctualityRate={empFlagSummary.punctualityRate}
                        />

                        {empFlagSummary.flaggedEntries.length > 0 && (
                          <div className="rounded-2xl border border-amber-200 bg-amber-50/40 p-4 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs font-extrabold text-[#121214] uppercase tracking-wide">
                                Flagged Late Arrivals ({empFlagSummary.flaggedEntries.length} Day{empFlagSummary.flaggedEntries.length > 1 ? "s" : ""})
                              </span>
                              <div className="flex items-center gap-2 text-[11px] font-bold">
                                <span className="px-2 py-0.5 rounded-full bg-yellow-200 text-yellow-900">
                                  Yellow (&gt;10:30): {empFlagSummary.lateYellowDays}
                                </span>
                                <span className="px-2 py-0.5 rounded-full bg-red-200 text-red-900">
                                  Red (&gt;11:00): {empFlagSummary.lateRedDays}
                                </span>
                              </div>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                              {empFlagSummary.flaggedEntries.map((f) => (
                                <div
                                  key={f.date}
                                  className={`flex items-center justify-between px-3 py-2 rounded-xl border text-xs ${
                                    f.flag === "late_red"
                                      ? "bg-red-50 border-red-200 text-red-800"
                                      : "bg-yellow-50 border-yellow-300 text-yellow-900"
                                  }`}
                                >
                                  <div>
                                    <div className="font-bold">{f.date}</div>
                                    <div className="text-[11px] font-mono opacity-80">{f.formattedTime}</div>
                                  </div>
                                  <span
                                    className={`px-2 py-0.5 rounded-full font-extrabold text-[10px] ${
                                      f.flag === "late_red"
                                        ? "bg-red-500 text-white"
                                        : "bg-yellow-400 text-slate-900"
                                    }`}
                                  >
                                    {f.flag === "late_red" ? "RED >11:00" : "YELLOW >10:30"} ({formatMinutesLate(f.lateMinutes)})
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    <EmployeePersonalCalendar
                      monthRecords={personalMonthRecords}
                      leaves={myLeaves}
                      wfhRequests={myWfh}
                      bankHolidays={policies?.bankHolidays || []}
                      companyHolidays={policies?.companyHolidays || []}
                      onOpenFullCalendar={() => setActiveTab("policies")}
                      onApplyLeaveForDate={(dateStr) => {
                        setLeaveForm((prev) => ({
                          ...prev,
                          fromDate: dateStr,
                          toDate: dateStr,
                        }));
                        setActiveTab("leave");
                      }}
                    />
                  </div>
                );
              })()}
            </div>
          </div>
          </div>
        )}

        {/* ── Leave Tab ─────────────────────────────────────────────────────── */}
        {activeTab === "leave" && (() => {
          const allVisibleLeaves = myLeaves.filter((l) => !l.employeeHidden);
          const empPendingCount = allVisibleLeaves.filter((l) => l.status === "pending" && !l.deletionRequested).length;
          const empApprovedCount = allVisibleLeaves.filter((l) => l.status === "approved" && !l.deletionRequested).length;
          const empRejectedCount = allVisibleLeaves.filter((l) => l.status === "rejected" && !l.deletionRequested).length;
          const empDeletedCount = allVisibleLeaves.filter((l) => !!l.deletionRequested).length;
          const formAllocation =
            leaveForm.fromDate && leaveForm.toDate && leaveForm.toDate >= leaveForm.fromDate
              ? computeYearAwareLeaveAllocation({
                  employeeName: currentUser.name ?? "",
                  employeeCode: currentUser.employeeCode || currentUser.empCode,
                  userId: currentUser.id,
                  userTotalLeaves: currentUser.totalLeaves,
                  policies,
                  monthlyAttendance,
                  leaveRequests: myLeaves,
                  fromDate: leaveForm.fromDate,
                  toDate: leaveForm.toDate,
                  leaveType: leaveForm.leaveType,
                })
              : null;
          const selectedTypeRem =
            leaveForm.leaveType === "PL" ? plRemaining : leaveForm.leaveType === "SL" ? slRemaining : clRemaining;
          const previewDays = formAllocation?.totalWorkingDays ?? 0;

          return (
          <div className="space-y-6 sm:space-y-8">
            {/* Year Quota Switcher */}
            {availableQuotaYears.length > 1 && (
              <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-2xl px-4 py-2.5">
                <span className="text-xs font-semibold text-slate-600">
                  Viewing Leave Quota Year:{" "}
                  <strong className="text-[#121214]">
                    {activeQuotaYear}
                    {activeQuotaYear < currentYear ? " (Previous Year / Old Quota)" : " (Current Year)"}
                  </strong>
                  {leaveForm.fromDate ? ` — Auto-matched to selected date (${leaveForm.fromDate})` : ""}
                </span>
                <div className="flex items-center gap-1.5">
                  {availableQuotaYears.map((yr) => (
                    <button
                      key={yr}
                      type="button"
                      onClick={() => setLeaveQuotaYearView(yr)}
                      className={`px-3 py-1 rounded-lg text-xs font-bold transition-colors ${
                        activeQuotaYear === yr
                          ? "bg-[#121214] text-white"
                          : "bg-slate-100 text-slate-600 hover:bg-[#FFF4EE] hover:text-[#B83D00]"
                      }`}
                    >
                      {yr} Quota{yr < currentYear ? " (Old)" : ""}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Simple Top Leave Balance Strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="hris-card p-4">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  {activeQuotaYear} Annual Balance
                </div>
                <div className="text-2xl font-extrabold text-[#121214] mt-1">
                  {formQuotaStats.annualRemaining}{" "}
                  <span className="text-xs font-medium text-slate-400">/ {formQuotaStats.annualLimit} left</span>
                </div>
                <div className="text-[11px] text-slate-500 mt-1">
                  {formQuotaStats.annualTaken} day(s) used in {activeQuotaYear}
                </div>
              </div>
              {[
                { key: "PL", label: "Paid Leave (PL)", rem: plRemaining, limit: plLimit },
                { key: "SL", label: "Sick Leave (SL)", rem: slRemaining, limit: slLimit },
                { key: "CL", label: "Casual Leave (CL)", rem: clRemaining, limit: clLimit },
              ].map((b) => (
                <div
                  key={b.key}
                  className={`hris-card p-4 ${b.rem <= 0 ? "bg-rose-50/40 border-rose-200" : ""}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">{b.label}</span>
                    {b.rem <= 0 && (
                      <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 text-[10px] font-bold uppercase">
                        Empty
                      </span>
                    )}
                  </div>
                  <div className={`text-2xl font-extrabold mt-1 ${b.rem <= 0 ? "text-rose-600" : "text-[#121214]"}`}>
                    {b.rem} <span className="text-xs font-medium text-slate-400">/ {b.limit} left</span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-1">
                    {b.rem <= 0 ? "Quota over — cannot apply" : "Available to apply"}
                  </div>
                </div>
              ))}
            </div>

            {plRemaining <= 0 && (
              <div className="rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs sm:text-sm text-amber-900 flex items-center gap-2.5">
                <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0" />
                <span>
                  Your <strong>Paid Leave (PL)</strong> quota is exhausted (0 / {plLimit} left). Selecting Paid Leave beyond quota will automatically submit as <strong>Unpaid Leave (Loss of Pay)</strong>.
                  {(slRemaining > 0 || clRemaining > 0) ? " You can also use remaining Sick (SL) or Casual (CL) leave balance." : ""}
                </span>
              </div>
            )}

            {/* Apply leave form */}
            <div className="hris-card p-6 sm:p-7 lg:p-8">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-6">
                <div>
                  <h2 className="text-xl sm:text-2xl font-bold text-[#121214]">
                    Apply for Leave
                  </h2>
                  <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                    Sundays and company/bank holidays are excluded automatically.
                  </p>
                </div>
                {empPendingCount > 0 && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#FFF4EE] border border-[#FFAC80]/60 text-xs font-bold text-[#B83D00]">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#FF5800] animate-pulse" />
                    {empPendingCount} Pending Approval
                  </span>
                )}
              </div>

              <form onSubmit={handleLeaveSubmit} className="space-y-5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-5">
                  <div>
                    <label className="block text-sm font-semibold text-gray-700 mb-1.5">
                      From Date
                    </label>
                    <input
                      type="date"
                      required
                      value={leaveForm.fromDate}
                      onChange={(e) => {
                        const newFrom = e.target.value;
                        setLeaveForm({
                          ...leaveForm,
                          fromDate: newFrom,
                          toDate: leaveForm.toDate && leaveForm.toDate < newFrom ? "" : leaveForm.toDate,
                        });
                      }}
                      className="w-full px-4 py-2.5 border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#FF5800] text-sm sm:text-base"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-semibold text-gray-700 mb-1.5">
                      To Date
                    </label>
                    <input
                      type="date"
                      required
                      value={leaveForm.toDate}
                      min={leaveForm.fromDate || undefined}
                      onChange={(e) =>
                        setLeaveForm({ ...leaveForm, toDate: e.target.value })
                      }
                      className="w-full px-4 py-2.5 border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#FF5800] text-sm sm:text-base"
                    />
                  </div>
                </div>

                {leaveForm.fromDate && leaveForm.toDate && leaveForm.toDate >= leaveForm.fromDate && (
                  <div className={`rounded-xl px-4 py-2.5 text-xs sm:text-sm font-medium border ${
                    previewDays <= 0
                      ? "bg-amber-50 border-amber-200 text-amber-800"
                      : formAllocation?.errorMessage
                      ? "bg-rose-50 border-rose-200 text-rose-700"
                      : formAllocation?.warningMessage || (formAllocation && formAllocation.appliedAbsent > 0)
                      ? "bg-amber-50 border-amber-200 text-amber-900"
                      : "bg-[#FFF4EE] border-[#FFAC80]/60 text-[#B83D00]"
                  }`}>
                    {previewDays <= 0
                      ? "Selected dates contain only holidays/Sundays (0 working days)."
                      : formAllocation?.errorMessage
                      ? formAllocation.errorMessage
                      : formAllocation?.warningMessage
                      ? formAllocation.warningMessage
                      : formAllocation && formAllocation.perYear.length > 1
                      ? `Cross-year leave (${previewDays} working days): ${formAllocation.perYear
                          .map((p) => `${p.appliedLeaves}d from ${p.year} ${leaveForm.leaveType}`)
                          .join(" + ")}.`
                      : `Requesting ${previewDays} working day(s) from ${activeQuotaYear} ${leaveForm.leaveType} (${selectedTypeRem} available in ${activeQuotaYear}).`}
                  </div>
                )}

                <div>
                  <label className="block text-sm font-semibold text-gray-700 mb-1.5">
                    Leave Type
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {(["PL", "SL", "CL"] as const).map((t) => {
                      const rem = t === "SL" ? slRemaining : t === "PL" ? plRemaining : clRemaining;
                      const limit = t === "SL" ? slLimit : t === "PL" ? plLimit : clLimit;
                      const exhausted = rem <= 0;
                      const isPaidOrAutoUnpaid = t === "PL";
                      const disabled = exhausted && !isPaidOrAutoUnpaid;
                      const selected =
                        leaveForm.leaveType === t || (t === "PL" && leaveForm.leaveType === "UL");
                      return (
                        <button
                          key={t}
                          type="button"
                          disabled={disabled}
                          onClick={() => setLeaveForm({ ...leaveForm, leaveType: t })}
                          className={`py-3 px-4 rounded-xl border-2 text-sm font-semibold transition-all flex flex-col items-center justify-center ${
                            disabled
                              ? "bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed opacity-70"
                              : selected
                              ? exhausted && isPaidOrAutoUnpaid
                                ? "bg-amber-600 border-amber-600 text-white shadow-md shadow-amber-500/20"
                                : "bg-[#FF5800] border-[#FF5800] text-white shadow-md shadow-[#FF5800]/20"
                              : exhausted && isPaidOrAutoUnpaid
                              ? "bg-amber-50/60 border-amber-200 text-amber-900 hover:border-amber-400"
                              : "bg-white border-gray-200 text-gray-700 hover:border-[#FF5800]/60"
                          }`}
                        >
                          <span>
                            {t === "PL"
                              ? exhausted
                                ? "PL — Paid (Auto Unpaid)"
                                : "PL — Paid Leave"
                              : t === "SL"
                              ? "SL — Sick Leave"
                              : "CL — Casual Leave"}
                          </span>
                          <span className={`text-xs font-medium mt-0.5 ${
                            disabled
                              ? "text-rose-500"
                              : selected
                              ? "text-white/90"
                              : exhausted && isPaidOrAutoUnpaid
                              ? "text-amber-700"
                              : "text-gray-500"
                          }`}>
                            {exhausted
                              ? isPaidOrAutoUnpaid
                                ? `0 / ${limit} left • Beyond quota = Unpaid`
                                : `0 / ${limit} left (Quota Over)`
                              : `${rem} / ${limit} left`}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-semibold text-gray-700 mb-1.5">
                    Reason
                  </label>
                  <textarea
                    required
                    rows={3}
                    value={leaveForm.reason}
                    onChange={(e) =>
                      setLeaveForm({ ...leaveForm, reason: e.target.value })
                    }
                    placeholder="Briefly describe the reason for leave..."
                    className="w-full px-4 py-2.5 border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#FF5800] text-sm sm:text-base resize-none"
                  />
                </div>

                {leaveMsg && (
                  <div
                    className={`text-sm rounded-xl px-4 py-3 ${
                      leaveMsg.toLowerCase().includes("counted as absent")
                        ? "bg-amber-50 border border-amber-200 text-amber-800"
                        : leaveMsg.includes("success")
                        ? "bg-emerald-50 border border-emerald-200 text-emerald-700"
                        : "bg-rose-50 border border-rose-200 text-rose-700"
                    }`}
                  >
                    {leaveMsg}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submittingLeave || ((leaveForm.leaveType === "SL" || leaveForm.leaveType === "CL") && selectedTypeRem <= 0)}
                  className="w-full md:w-auto bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold px-7 py-3 rounded-xl transition-colors text-sm sm:text-base shadow-sm"
                >
                  {submittingLeave
                    ? "Submitting..."
                    : (leaveForm.leaveType === "PL" || leaveForm.leaveType === "UL") && plRemaining <= 0
                    ? "Submit as Unpaid Leave"
                    : "Submit Request"}
                </button>
              </form>
            </div>

            {/* My leave requests */}
            <div>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-5">
                <h3 className="text-xl sm:text-2xl font-bold text-[#121214]">My Leave History</h3>
                <div className="flex flex-wrap gap-1 bg-gray-100 rounded-xl p-1">
                  {([
                    { id: "all", label: "All", count: allVisibleLeaves.length },
                    { id: "pending", label: "Pending", count: empPendingCount },
                    { id: "approved", label: "Approved", count: empApprovedCount },
                    { id: "rejected", label: "Rejected", count: empRejectedCount },
                    { id: "deleted", label: "Deletion Req.", count: empDeletedCount },
                  ] as const).map((f) => (
                    <button
                      key={f.id}
                      onClick={() => setLeaveFilter(f.id)}
                      className={`px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-colors flex items-center gap-1.5 ${
                        leaveFilter === f.id
                          ? "bg-white shadow text-[#121214]"
                          : "text-gray-500 hover:text-gray-800"
                      }`}
                    >
                      <span>{f.label}</span>
                      <span className={`px-1.5 py-0.5 rounded-full text-[10px] ${
                        leaveFilter === f.id ? "bg-[#FFF4EE] text-[#FF5800]" : "bg-gray-200/80 text-gray-600"
                      }`}>
                        {f.count}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              {loadingLeaves ? (
                <p className="text-gray-400 text-sm sm:text-base">Loading...</p>
              ) : (() => {
                const visibleLeaves = allVisibleLeaves.filter((l) => {
                  if (leaveFilter === "all") return true;
                  if (leaveFilter === "deleted") return !!l.deletionRequested;
                  if (leaveFilter === "pending") return l.status === "pending" && !l.deletionRequested;
                  if (leaveFilter === "approved") return l.status === "approved" && !l.deletionRequested;
                  if (leaveFilter === "rejected") return l.status === "rejected" && !l.deletionRequested;
                  return true;
                });
                return (
                <div>
                  <div className="flex items-center justify-between mb-3">
                    {visibleLeaves.length > 0 && (
                      <div className="relative">
                        {!showLeaveBulkDeleteConfirm ? (
                          <button
                            onClick={() => setShowLeaveBulkDeleteConfirm(true)}
                            className="inline-flex items-center gap-2 text-xs font-medium text-red-500 hover:text-red-700 transition-colors"
                          >
                            Delete filtered ({visibleLeaves.length})
                          </button>
                        ) : (
                          <div className="w-full bg-red-50 border border-red-200 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-3">
                            <p className="text-sm sm:text-base text-red-700 font-semibold">
                              This will remove these requests from your history only. Attendance and admin records are not affected.
                            </p>
                            <div className="flex items-center gap-2 sm:ml-auto">
                              <button
                                onClick={async () => {
                                  setLeaveBulkDeleting(true);
                                  try {
                                    const ids = visibleLeaves.map((l) => l.id!).filter(Boolean);
                                    await fetch("/api/leaves", {
                                      method: "PATCH",
                                      headers: { "Content-Type": "application/json" },
                                      body: JSON.stringify({ action: "employee_hide", leaveIds: ids }),
                                    });
                                    fetchLeaves(currentUser.id);
                                  } finally {
                                    setLeaveBulkDeleting(false);
                                    setShowLeaveBulkDeleteConfirm(false);
                                  }
                                }}
                                disabled={leaveBulkDeleting}
                                className="text-xs bg-red-500 hover:bg-red-600 disabled:opacity-60 text-white px-3 py-1 rounded font-medium transition-colors"
                              >
                                {leaveBulkDeleting ? "Deleting..." : "Delete"}
                              </button>
                              <button
                                onClick={() => setShowLeaveBulkDeleteConfirm(false)}
                                disabled={leaveBulkDeleting}
                                className="text-xs text-gray-600 hover:text-gray-800 px-2 py-1 rounded font-medium transition-colors"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="overflow-x-auto rounded-xl sm:rounded-2xl border border-gray-200 bg-white shadow-sm">
                  <table className="w-full text-xs sm:text-sm lg:text-base">
                    <thead>
                      <tr className="bg-gray-50 text-left text-gray-600 uppercase text-xs sm:text-sm lg:text-base tracking-wider font-semibold">
                        <th className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5">From</th>
                        <th className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5">To</th>
                        <th className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5">Type</th>
                        <th className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5">Days</th>
                        <th className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5">Reason</th>
                        <th className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5">Status</th>
                        <th className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {visibleLeaves.map((leave) => (
                        <tr
                          key={leave.id}
                          className={`transition-colors ${
                            leave.deletionRequested
                              ? "bg-red-50 line-through text-red-400"
                              : "hover:bg-gray-50"
                          } cursor-pointer`}
                          onClick={() => openEditLeave(leave)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") openEditLeave(leave);
                          }}
                          role="button"
                          tabIndex={0}
                        >
                          <td className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5">{leave.fromDate}</td>
                          <td className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5">{leave.toDate}</td>
                          <td className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5">
                            {leave.leaveType ? (
                              <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-bold ${
                                leave.leaveType === "SL" ? "bg-blue-100 text-blue-700" :
                                leave.leaveType === "PL" ? "bg-green-100 text-green-700" :
                                leave.leaveType === "UL" ? "bg-amber-100 text-amber-800" :
                                "bg-purple-100 text-purple-700"
                              }`}>
                                {leave.leaveType === "UL" ? "Unpaid (UL)" : leave.leaveType}
                              </span>
                            ) : <span className="text-gray-400 text-xs">—</span>}
                          </td>
                          <td className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5">
                            <span className={`font-semibold text-sm ${
                              leave.deletionRequested ? "text-red-400" :
                              leave.status === "approved" ? "text-green-600" :
                              leave.status === "rejected" ? "text-red-600" :
                              "text-gray-600"
                            }`}>
                              {countLeaveDays(leave.fromDate, leave.toDate)}d
                            </span>
                            {leave.status === "approved" && !leave.deletionRequested && (leave.appliedAbsent ?? 0) > 0 && (
                              <span className="ml-1.5 text-xs text-amber-600 font-medium">({leave.appliedAbsent}d absent)</span>
                            )}
                            {leave.status === "rejected" && !leave.deletionRequested && (
                              <span className="ml-1.5 text-xs text-red-500 font-medium">(absent)</span>
                            )}
                          </td>
                          <td className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5 max-w-xs truncate">
                            {leave.reason}
                          </td>
                          <td className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5">
                            {leave.deletionRequested ? (
                              <span className={`inline-block px-2.5 py-1 rounded-full text-xs font-semibold ${
                                leave.deletionStatus === "approved"
                                  ? "bg-green-100 text-green-700"
                                  : leave.deletionStatus === "rejected"
                                  ? "bg-red-100 text-red-600"
                                  : leave.deletionStatus === "overlap_wfh"
                                  ? "bg-blue-100 text-blue-700"
                                  : leave.deletionStatus === "overlap_leave"
                                  ? "bg-[#FFE5D6] text-[#B83D00]"
                                  : "bg-yellow-100 text-yellow-700"
                              }`}>
                                {leave.deletionStatus === "approved"
                                  ? "Deletion Approved"
                                  : leave.deletionStatus === "rejected"
                                  ? "Deletion Rejected"
                                  : leave.deletionStatus === "overlap_wfh"
                                  ? "WFH Overlap"
                                  : leave.deletionStatus === "overlap_leave"
                                  ? "Leave Overlap"
                                  : "Deletion Pending"}
                              </span>
                            ) : (
                              <span
                                className={`inline-block px-2.5 sm:px-3 lg:px-4 py-1 sm:py-1.5 lg:py-2 rounded-full text-xs sm:text-sm lg:text-base font-semibold ${
                                  leave.status === "approved"
                                    ? "bg-green-100 text-green-700"
                                    : leave.status === "rejected"
                                    ? "bg-red-100 text-red-600"
                                    : "bg-yellow-100 text-yellow-700"
                                }`}
                              >
                                {leave.status}
                              </span>
                            )}
                          </td>
                          <td className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5">
                            {!leave.deletionRequested && (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setDeletingLeaveId(leave.id!);
                                }}
                                title="Request deletion"
                                className="text-gray-400 hover:text-red-500 transition-colors p-1 rounded"
                              >
                                <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                </svg>
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}

                      {visibleLeaves.length === 0 && (
                        <tr>
                          <td
                            colSpan={7}
                            className="px-3 sm:px-5 lg:px-6 py-8 sm:py-10 lg:py-12 text-center text-gray-400 text-sm sm:text-base"
                          >
                            {leaveFilter === "all" ? "No leave requests yet." : `No ${leaveFilter === "deleted" ? "deletion-requested" : leaveFilter} requests.`}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                  </div>
                  </div>
                );
              })()}
            </div>

            {/* Modify leave card/modal */}
            {editingLeave && (
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setEditingLeave(null)}>
                <div className="bg-white rounded-2xl shadow-2xl p-6 sm:p-8 w-full max-w-lg" onClick={(e) => e.stopPropagation()}>
                  <div className="flex items-start justify-between gap-4 mb-4">
                    <div>
                      <h3 className="text-lg sm:text-xl font-bold text-gray-900">Modify Leave</h3>
                      <p className="text-sm text-gray-500 mt-1">
                        This will be submitted to admin as a new request.
                      </p>
                    </div>
                    <button
                      onClick={() => setEditingLeave(null)}
                      className="text-gray-400 hover:text-gray-700 transition-colors"
                      aria-label="Close"
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" className="w-5 h-5" viewBox="0 0 20 20" fill="currentColor">
                        <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                      </svg>
                    </button>
                  </div>

                  <div className="bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 text-sm text-gray-700 mb-5">
                    <div className="flex flex-wrap gap-x-6 gap-y-1">
                      <span><span className="text-gray-500">Current:</span> {editingLeave.fromDate} → {editingLeave.toDate}</span>
                      <span><span className="text-gray-500">Type:</span> {editingLeave.leaveType ?? "—"}</span>
                      <span><span className="text-gray-500">Status:</span> {editingLeave.deletionRequested ? (editingLeave.deletionStatus === "approved" ? "deletion approved" : "deletion requested") : editingLeave.status}</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-600 mb-1">From</label>
                      <input
                        type="date"
                        value={editLeaveForm.fromDate}
                        onChange={(e) => setEditLeaveForm((p) => ({ ...p, fromDate: e.target.value }))}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-600 mb-1">To</label>
                      <input
                        type="date"
                        value={editLeaveForm.toDate}
                        onChange={(e) => setEditLeaveForm((p) => ({ ...p, toDate: e.target.value }))}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-600 mb-1">Type</label>
                      <select
                        value={editLeaveForm.leaveType}
                        onChange={(e) => setEditLeaveForm((p) => ({ ...p, leaveType: e.target.value as "SL" | "PL" | "CL" }))}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      >
                        <option value="PL">
                          PL {plRemaining <= 0 ? "(Auto Unpaid)" : `(${plRemaining} left)`}
                        </option>
                        <option value="SL" disabled={slRemaining <= 0 && editingLeave?.leaveType !== "SL"}>
                          SL {slRemaining <= 0 ? "(Quota Over)" : `(${slRemaining} left)`}
                        </option>
                        <option value="CL" disabled={clRemaining <= 0 && editingLeave?.leaveType !== "CL"}>
                          CL {clRemaining <= 0 ? "(Quota Over)" : `(${clRemaining} left)`}
                        </option>
                      </select>
                    </div>
                  </div>

                  {editLeaveMsg && (
                    <div
                      className={`text-sm rounded-lg px-4 py-2.5 mb-4 ${
                        editLeaveMsg.toLowerCase().includes("success")
                          ? "bg-green-50 border border-green-200 text-green-700"
                          : "bg-red-50 border border-red-200 text-red-600"
                      }`}
                    >
                      {editLeaveMsg}
                    </div>
                  )}

                  <div className="flex items-center gap-3 justify-end">
                    <button
                      onClick={() => setEditingLeave(null)}
                      disabled={submittingEditLeave}
                      className="text-sm font-medium text-gray-600 hover:text-gray-800 disabled:opacity-60"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={submitLeaveModification}
                      disabled={submittingEditLeave}
                      className="bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-60 text-white font-semibold px-5 py-2.5 rounded-lg transition-colors text-sm"
                    >
                      {submittingEditLeave ? "Submitting..." : "Make Modifications"}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Delete request modal */}
            {deletingLeaveId && (
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
                <div className="bg-white rounded-2xl shadow-2xl p-6 sm:p-8 w-full max-w-md mx-4">
                  <h3 className="text-lg sm:text-xl font-bold text-gray-900 mb-1">Request Deletion</h3>
                  <p className="text-sm text-gray-500 mb-5">Please provide a reason for deleting this leave request. An admin will review and confirm the deletion.</p>
                  <form onSubmit={handleRequestDeletion} className="space-y-4">
                    <textarea
                      required
                      rows={3}
                      value={deleteReason}
                      onChange={(e) => setDeleteReason(e.target.value)}
                      placeholder="Reason for deletion..."
                      className="w-full px-4 py-3 border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-400 text-sm resize-none"
                    />
                    <div className="flex gap-3">
                      <button
                        type="submit"
                        disabled={submittingDelete}
                        className="flex-1 bg-red-500 hover:bg-red-600 disabled:opacity-60 text-white font-semibold py-2.5 rounded-xl transition-colors text-sm"
                      >
                        {submittingDelete ? "Requesting..." : "Request Deletion"}
                      </button>
                      <button
                        type="button"
                        onClick={() => { setDeletingLeaveId(null); setDeleteReason(""); }}
                        className="flex-1 bg-gray-100 hover:bg-gray-200 text-gray-700 font-semibold py-2.5 rounded-xl transition-colors text-sm"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            )}
          </div>
          );
        })()}

        {/* ── Work From Home Tab ───────────────────────────────────────── */}
        {activeTab === "wfh" && (
          <div className="space-y-8 sm:space-y-10 lg:space-y-12">
            {/* Apply WFH form */}
            <div className="bg-white rounded-xl sm:rounded-2xl border border-gray-200 p-6 sm:p-7 lg:p-8 shadow-sm">
              <h2 className="text-2xl sm:text-3xl lg:text-4xl font-bold text-gray-800 mb-6 sm:mb-8 lg:mb-10">
                Apply for Work From Home
              </h2>

              <form onSubmit={handleWfhSubmit} className="space-y-5 sm:space-y-6 lg:space-y-7">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-5 lg:gap-6">
                  <div>
                    <label className="block text-sm sm:text-base lg:text-lg font-medium text-gray-700 mb-1.5 sm:mb-2">
                      From Date
                    </label>
                    <input
                      type="date"
                      required
                      value={wfhForm.fromDate}
                      onChange={(e) => {
                        const newFrom = e.target.value;
                        setWfhForm({
                          ...wfhForm,
                          fromDate: newFrom,
                          toDate: wfhForm.toDate && wfhForm.toDate < newFrom ? "" : wfhForm.toDate,
                        });
                      }}
                      className="w-full px-4 sm:px-5 lg:px-6 py-2.5 sm:py-3 lg:py-3.5 border border-gray-300 rounded-lg lg:rounded-xl focus:outline-none focus:ring-2 focus:ring-[#FF5800] text-sm sm:text-base"
                    />
                  </div>
                  <div>
                    <label className="block text-sm sm:text-base lg:text-lg font-medium text-gray-700 mb-1.5 sm:mb-2">
                      To Date
                    </label>
                    <input
                      type="date"
                      required
                      value={wfhForm.toDate}
                      min={wfhForm.fromDate || undefined}
                      onChange={(e) =>
                        setWfhForm({ ...wfhForm, toDate: e.target.value })
                      }
                      className="w-full px-4 sm:px-5 lg:px-6 py-2.5 sm:py-3 lg:py-3.5 border border-gray-300 rounded-lg lg:rounded-xl focus:outline-none focus:ring-2 focus:ring-[#FF5800] text-sm sm:text-base"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-sm sm:text-base lg:text-lg font-medium text-gray-700 mb-1.5 sm:mb-2">
                    Reason
                  </label>
                  <textarea
                    required
                    rows={3}
                    value={wfhForm.reason}
                    onChange={(e) =>
                      setWfhForm({ ...wfhForm, reason: e.target.value })
                    }
                    placeholder="Briefly describe the reason for WFH..."
                    className="w-full px-4 sm:px-5 lg:px-6 py-2.5 sm:py-3 lg:py-3.5 border border-gray-300 rounded-lg lg:rounded-xl focus:outline-none focus:ring-2 focus:ring-[#FF5800] text-sm sm:text-base resize-none"
                  />
                </div>

                {wfhMsg && (
                  <div
                    className={`text-sm sm:text-base rounded-lg px-4 sm:px-5 lg:px-6 py-2.5 sm:py-3 lg:py-3.5 ${
                      wfhMsg.includes("success")
                        ? "bg-green-50 border border-green-200 text-green-700"
                        : "bg-red-50 border border-red-200 text-red-600"
                    }`}
                  >
                    {wfhMsg}
                  </div>
                )}

                {wfhHolidayNote && (
                  <div className="text-sm sm:text-base rounded-lg px-4 sm:px-5 lg:px-6 py-2.5 sm:py-3 lg:py-3.5 bg-amber-50 border border-amber-200 text-amber-700">
                    {wfhHolidayNote}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submittingWfh}
                  className="w-full md:w-auto bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-60 text-white font-semibold px-6 sm:px-7 lg:px-8 py-2.5 sm:py-3 lg:py-3.5 rounded-lg lg:rounded-xl transition-colors text-sm sm:text-base"
                >
                  {submittingWfh ? "Submitting..." : "Submit Request"}
                </button>
              </form>
            </div>

            {/* My WFH requests */}
            <div>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6 sm:mb-8 lg:mb-10">
                <h3 className="text-2xl sm:text-3xl lg:text-4xl font-bold text-gray-800">My Work From Home History</h3>
                {/* Filter tabs */}
                <div className="flex gap-1 bg-gray-100 rounded-xl p-1">
                  {(["all", "approved", "rejected", "deleted"] as const).map((f) => (
                    <button
                      key={f}
                      onClick={() => setWfhFilter(f)}
                      className={`px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors capitalize ${
                        wfhFilter === f
                          ? "bg-white shadow text-gray-800"
                          : "text-gray-500 hover:text-gray-700"
                      }`}
                    >
                      {f === "deleted" ? "Deletion Req." : f.charAt(0).toUpperCase() + f.slice(1)}
                    </button>
                  ))}
                </div>
              </div>

              {loadingWfh ? (
                <p className="text-gray-400 text-sm sm:text-base">Loading...</p>
              ) : (() => {
                const visibleWfh = myWfh.filter((r) => {
                  if (r.employeeHidden) return false;
                  if (wfhFilter === "all") return true;
                  if (wfhFilter === "deleted") return !!r.deletionRequested;
                  if (wfhFilter === "approved") return r.status === "approved" && !r.deletionRequested;
                  if (wfhFilter === "rejected") return r.status === "rejected" && !r.deletionRequested;
                  return true;
                });
                return (
                <div>
                  <div className="flex items-center justify-between mb-3">
                    {visibleWfh.length > 0 && (
                      <div className="relative">
                        {!showWfhBulkDeleteConfirm ? (
                          <button
                            onClick={() => setShowWfhBulkDeleteConfirm(true)}
                            className="inline-flex items-center gap-2 text-xs font-medium text-red-500 hover:text-red-700 transition-colors"
                          >
                            Delete filtered ({visibleWfh.length})
                          </button>
                        ) : (
                          <div className="w-full bg-red-50 border border-red-200 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-3">
                            <p className="text-sm sm:text-base text-red-700 font-semibold">
                              This will remove these requests from your history only. Attendance and admin records are not affected.
                            </p>
                            <div className="flex items-center gap-2 sm:ml-auto">
                              <button
                                onClick={async () => {
                                  setWfhBulkDeleting(true);
                                  try {
                                    const ids = visibleWfh.map((r) => r.id!).filter(Boolean);
                                    await fetch("/api/work-from-home", {
                                      method: "PATCH",
                                      headers: { "Content-Type": "application/json" },
                                      body: JSON.stringify({ action: "employee_hide", wfhIds: ids }),
                                    });
                                    fetchWfh(currentUser.id);
                                  } finally {
                                    setWfhBulkDeleting(false);
                                    setShowWfhBulkDeleteConfirm(false);
                                  }
                                }}
                                disabled={wfhBulkDeleting}
                                className="text-xs bg-red-500 hover:bg-red-600 disabled:opacity-60 text-white px-3 py-1 rounded font-medium transition-colors"
                              >
                                {wfhBulkDeleting ? "Deleting..." : "Delete"}
                              </button>
                              <button
                                onClick={() => setShowWfhBulkDeleteConfirm(false)}
                                disabled={wfhBulkDeleting}
                                className="text-xs text-gray-600 hover:text-gray-800 px-2 py-1 rounded font-medium transition-colors"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="overflow-x-auto rounded-xl sm:rounded-2xl border border-gray-200 bg-white shadow-sm">
                  <table className="w-full text-xs sm:text-sm lg:text-base">
                    <thead>
                      <tr className="bg-gray-50 text-left text-gray-600 uppercase text-xs sm:text-sm lg:text-base tracking-wider font-semibold">
                        <th className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5">From</th>
                        <th className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5">To</th>
                        <th className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5">Days</th>
                        <th className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5">Reason</th>
                        <th className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5">Status</th>
                        <th className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {visibleWfh.map((req) => (
                        <tr
                          key={req.id}
                          className={`transition-colors ${
                            req.deletionRequested
                              ? "bg-red-50 line-through text-red-400"
                              : "hover:bg-gray-50"
                          } cursor-pointer`}
                          onClick={() => openEditWfh(req)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") openEditWfh(req);
                          }}
                          role="button"
                          tabIndex={0}
                        >
                          <td className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5">{req.fromDate}</td>
                          <td className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5">{req.toDate}</td>
                          <td className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5">
                            <span className={`font-semibold text-sm ${
                              req.deletionRequested ? "text-red-400" :
                              req.status === "approved" ? "text-green-600" :
                              req.status === "rejected" ? "text-red-600" :
                              "text-gray-600"
                            }`}>
                              {countWfhWorkingDays(
                                req.fromDate,
                                req.toDate,
                                policies?.bankHolidays ?? [],
                                policies?.companyHolidays ?? []
                              )}d
                            </span>
                          </td>
                          <td className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5 max-w-xs truncate">
                            {req.reason}
                          </td>
                          <td className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5">
                            {req.deletionRequested ? (
                              <span className={`inline-block px-2.5 py-1 rounded-full text-xs font-semibold ${
                                req.deletionStatus === "approved"
                                  ? "bg-green-100 text-green-700"
                                  : req.deletionStatus === "rejected"
                                  ? "bg-red-100 text-red-600"
                                  : req.deletionStatus === "overlap_leave"
                                  ? "bg-[#FFE5D6] text-[#B83D00]"
                                  : req.deletionStatus === "overlap_wfh"
                                  ? "bg-blue-100 text-blue-700"
                                  : "bg-yellow-100 text-yellow-700"
                              }`}>
                                {req.deletionStatus === "approved"
                                  ? "Deletion Approved"
                                  : req.deletionStatus === "rejected"
                                  ? "Deletion Rejected"
                                  : req.deletionStatus === "overlap_leave"
                                  ? "Leave Overlap"
                                  : req.deletionStatus === "overlap_wfh"
                                  ? "WFH Overlap"
                                  : "Deletion Pending"}
                              </span>
                            ) : (
                              <span
                                className={`inline-block px-2.5 sm:px-3 lg:px-4 py-1 sm:py-1.5 lg:py-2 rounded-full text-xs sm:text-sm lg:text-base font-semibold ${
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
                          <td className="px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5">
                            {!req.deletionRequested && (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setDeletingWfhId(req.id!);
                                }}
                                title="Request deletion"
                                className="text-gray-400 hover:text-red-500 transition-colors p-1 rounded"
                              >
                                <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                </svg>
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}

                      {visibleWfh.length === 0 && (
                        <tr>
                          <td
                            colSpan={6}
                            className="px-3 sm:px-5 lg:px-6 py-8 sm:py-10 lg:py-12 text-center text-gray-400 text-sm sm:text-base"
                          >
                            {wfhFilter === "all" ? "No WFH requests yet." : `No ${wfhFilter === "deleted" ? "deletion-requested" : wfhFilter} requests.`}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                  </div>
                  </div>
                );
              })()}
            </div>

            {/* Delete request modal */}
            {deletingWfhId && (
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
                <div className="bg-white rounded-2xl shadow-2xl p-6 sm:p-8 w-full max-w-md mx-4">
                  <h3 className="text-lg sm:text-xl font-bold text-gray-900 mb-1">Request Deletion</h3>
                  <p className="text-sm text-gray-500 mb-5">Please provide a reason for deleting this WFH request. An admin will review and confirm the deletion.</p>
                  <form onSubmit={handleRequestWfhDeletion} className="space-y-4">
                    <textarea
                      required
                      rows={3}
                      value={wfhDeleteReason}
                      onChange={(e) => setWfhDeleteReason(e.target.value)}
                      placeholder="Reason for deletion..."
                      className="w-full px-4 py-3 border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-400 text-sm resize-none"
                    />
                    <div className="flex gap-3">
                      <button
                        type="submit"
                        disabled={submittingWfhDelete}
                        className="flex-1 bg-red-500 hover:bg-red-600 disabled:opacity-60 text-white font-semibold py-2.5 rounded-xl transition-colors text-sm"
                      >
                        {submittingWfhDelete ? "Requesting..." : "Request Deletion"}
                      </button>
                      <button
                        type="button"
                        onClick={() => { setDeletingWfhId(null); setWfhDeleteReason(""); }}
                        className="flex-1 bg-gray-100 hover:bg-gray-200 text-gray-700 font-semibold py-2.5 rounded-xl transition-colors text-sm"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            )}

            {/* Modify WFH card/modal */}
            {editingWfh && (
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setEditingWfh(null)}>
                <div className="bg-white rounded-2xl shadow-2xl p-6 sm:p-8 w-full max-w-lg" onClick={(e) => e.stopPropagation()}>
                  <div className="flex items-start justify-between gap-4 mb-4">
                    <div>
                      <h3 className="text-lg sm:text-xl font-bold text-gray-900">Modify WFH</h3>
                      <p className="text-sm text-gray-500 mt-1">
                        This will be submitted to admin as a new request.
                      </p>
                    </div>
                    <button
                      onClick={() => setEditingWfh(null)}
                      className="text-gray-400 hover:text-gray-700 transition-colors"
                      aria-label="Close"
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" className="w-5 h-5" viewBox="0 0 20 20" fill="currentColor">
                        <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                      </svg>
                    </button>
                  </div>

                  <div className="bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 text-sm text-gray-700 mb-5">
                    <div className="flex flex-wrap gap-x-6 gap-y-1">
                      <span><span className="text-gray-500">Current:</span> {editingWfh.fromDate} → {editingWfh.toDate}</span>
                      <span><span className="text-gray-500">Status:</span> {editingWfh.deletionRequested ? "deletion requested" : editingWfh.status}</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-600 mb-1">From</label>
                      <input
                        type="date"
                        value={editWfhForm.fromDate}
                        onChange={(e) => setEditWfhForm((p) => ({ ...p, fromDate: e.target.value }))}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-600 mb-1">To</label>
                      <input
                        type="date"
                        value={editWfhForm.toDate}
                        onChange={(e) => setEditWfhForm((p) => ({ ...p, toDate: e.target.value }))}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                      />
                    </div>
                  </div>

                  {editWfhMsg && (
                    <div
                      className={`text-sm rounded-lg px-4 py-2.5 mb-4 ${
                        editWfhMsg.toLowerCase().includes("success")
                          ? "bg-green-50 border border-green-200 text-green-700"
                          : "bg-red-50 border border-red-200 text-red-600"
                      }`}
                    >
                      {editWfhMsg}
                    </div>
                  )}

                  <div className="flex items-center gap-3 justify-end">
                    <button
                      onClick={() => setEditingWfh(null)}
                      disabled={submittingEditWfh}
                      className="text-sm font-medium text-gray-600 hover:text-gray-800 disabled:opacity-60"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={submitWfhModification}
                      disabled={submittingEditWfh}
                      className="bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-60 text-white font-semibold px-5 py-2.5 rounded-lg transition-colors text-sm"
                    >
                      {submittingEditWfh ? "Submitting..." : "Make Modifications"}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Attendance tab removed — data shown on dashboard */}

        {/* ── Payslip Tab ─────────────────────────────────────────────────── */}
        {activeTab === "payslip" && (() => {
          const userKey = normalizeSalaryName(currentUser.name ?? "");
          const userCode = normalizeSalaryName(String(currentUser.employeeCode ?? currentUser.empCode ?? ""));
          const matchesEmployee = (record: PayslipRecord): boolean => {
            const recordName = normalizeSalaryName(record.employeeName ?? "");
            const recordId = String(record.employeeId ?? "").trim();
            const recordCode = normalizeSalaryName(String(record.employeeCode ?? ""));
            if (currentUser.id && recordId === String(currentUser.id).trim()) return true;
            if (userCode && userCode !== "—" && userCode !== "-" && recordCode === userCode) return true;
            if (recordName && userKey && recordName === userKey) return true;
            if (recordName && userKey && fuzzySalaryNameMatch(recordName, userKey)) return true;
            return false;
          };

          const recordsByMonth = payslipGroups
            .map((group) => {
              const record = group.records.find(matchesEmployee) ?? null;
              if (!record) return null;
              return {
                id: group.id,
                monthLabel: group.monthLabel,
                uploadedAt: group.generatedAt,
                record,
              };
            })
            .filter(Boolean) as Array<{ id: string; monthLabel: string; uploadedAt: string; record: PayslipRecord }>;

          recordsByMonth.sort((a, b) => {
            const ta = new Date("01 " + a.monthLabel).getTime();
            const tb = new Date("01 " + b.monthLabel).getTime();
            return tb - ta;
          });

          return (
            <div className="bg-white rounded-xl sm:rounded-2xl border border-gray-200 p-5 sm:p-6 lg:p-8 shadow-sm">
              <div className="mb-5">
                <h2 className="text-xl sm:text-2xl font-bold text-gray-800">My Payslips</h2>
                <p className="text-sm text-gray-500 mt-1">All available months appear as soon as payroll is generated.</p>
              </div>

              {recordsByMonth.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-10 text-center text-gray-400">
                  <svg className="w-12 h-12 mb-3 opacity-30" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                  </svg>
                  <p className="text-sm font-medium text-gray-500">No payslips found yet.</p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs sm:text-sm">
                    <thead>
                      <tr className="bg-gray-50 text-left text-gray-600">
                        <th className="px-3 sm:px-5 py-3 sm:py-4">Month</th>
                        <th className="px-3 sm:px-5 py-3 sm:py-4">Attendance</th>
                        <th className="px-3 sm:px-5 py-3 sm:py-4">Master Basic</th>
                        <th className="px-3 sm:px-5 py-3 sm:py-4">Earned Gross</th>
                        <th className="px-3 sm:px-5 py-3 sm:py-4">Deductions</th>
                        <th className="px-3 sm:px-5 py-3 sm:py-4">Net Salary</th>
                        <th className="px-3 sm:px-5 py-3 sm:py-4">Payslip</th>
                      </tr>
                    </thead>
                    <tbody>
                      {recordsByMonth.map((item) => {
                        const isExpanded = expandedCalcMonthId === item.id;
                        return (
                          <React.Fragment key={item.id}>
                            <tr className="border-t border-gray-100">
                              <td className="px-3 sm:px-5 py-3 sm:py-4">
                                <div className="font-semibold text-gray-800">{item.monthLabel}</div>
                                <div className="text-xs text-gray-400">Generated {item.uploadedAt ? new Date(item.uploadedAt).toLocaleString("en-IN") : "—"}</div>
                              </td>
                              <td className="px-3 sm:px-5 py-3 sm:py-4 text-gray-600 whitespace-nowrap">
                                {item.record.attendance?.presentDays ?? 0}P / {item.record.attendance?.totalWorkingDays ?? 0}D
                              </td>
                              <td className="px-3 sm:px-5 py-3 sm:py-4 text-gray-700 whitespace-nowrap">
                                ₹{(item.record.basicSalary ?? 0).toLocaleString("en-IN")}
                              </td>
                              <td className="px-3 sm:px-5 py-3 sm:py-4 text-gray-700 whitespace-nowrap">
                                ₹{(item.record.earnings?.grossSalary ?? 0).toLocaleString("en-IN")}
                              </td>
                              <td className="px-3 sm:px-5 py-3 sm:py-4 text-rose-600 whitespace-nowrap">
                                -₹{(item.record.deductions?.totalDeductions ?? 0).toLocaleString("en-IN")}
                              </td>
                              <td className="px-3 sm:px-5 py-3 sm:py-4 font-bold text-slate-900 whitespace-nowrap">₹{(item.record.netSalary ?? 0).toLocaleString("en-IN")}</td>
                              <td className="px-3 sm:px-5 py-3 sm:py-4">
                                <div className="flex flex-wrap items-center gap-3">
                                  <button
                                    onClick={() => setExpandedCalcMonthId(isExpanded ? null : item.id)}
                                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#FFF4EE] text-[#B83D00] hover:bg-[#FFE5D6] text-xs font-semibold transition-colors"
                                  >
                                    {isExpanded ? "Hide Breakdown" : "View Breakdown"}
                                  </button>
                                  <button
                                    onClick={() => viewPayslip(item.record)}
                                    className="inline-flex items-center gap-2 text-gray-600 hover:text-gray-800 text-sm font-medium"
                                  >
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M2.46 12S5.27 6.5 12 6.5 21.54 12 21.54 12 18.73 17.5 12 17.5 2.46 12 2.46 12z" />
                                      <circle cx="12" cy="12" r="3" strokeWidth={1.8} />
                                    </svg>
                                    View
                                  </button>
                                  <button
                                    onClick={() => downloadPayslip(item.record)}
                                    className="inline-flex items-center gap-2 text-[#FF5800] hover:text-[#B83D00] text-sm font-medium"
                                  >
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M12 3v12m0 0l4-4m-4 4l-4-4M5 20h14" />
                                    </svg>
                                    Download PDF
                                  </button>
                                </div>
                              </td>
                            </tr>
                            {isExpanded && (
                              <tr className="bg-slate-50/70 border-t border-[#FFAC80]/40">
                                <td colSpan={7} className="p-4 sm:p-5">
                                  <SalaryCalculationBreakdown
                                    monthLabel={item.monthLabel}
                                    payslip={item.record}
                                    salarySummary={salarySummary}
                                    compact
                                  />
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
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
              <HolidayCalendar
                bankHolidays={policies.bankHolidays || []}
                companyHolidays={policies.companyHolidays || []}
                isAdmin={false}
              />
            ) : (
              <p className="text-gray-400 text-sm">Failed to load policies.</p>
            )}
          </div>
        )}

        {/* ── Profile Settings Tab (OTP on Registered Email; Email locked to Admin) ── */}
        {activeTab === "profile" && (
          <div className="max-w-4xl mx-auto space-y-6 animate-enter">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-2xl sm:text-3xl font-bold text-[#121214]">Profile Settings</h2>
                <p className="text-xs sm:text-sm text-slate-500 mt-1">
                  Update your name, phone number, and profile photo. An OTP verification code will be sent to your registered email before saving changes.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleEmployeeReport("view")}
                  disabled={generatingReport}
                  className="px-3.5 py-2 rounded-xl bg-[#121214] hover:bg-[#1B1319] disabled:opacity-50 text-white text-xs font-bold transition-colors"
                >
                  {generatingReport ? "Opening…" : "View Report PDF"}
                </button>
                <button
                  type="button"
                  onClick={() => handleEmployeeReport("download")}
                  disabled={generatingReport}
                  className="px-3.5 py-2 rounded-xl bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-50 text-white text-xs font-bold transition-colors"
                >
                  Download PDF
                </button>
              </div>
            </div>

            {profileMsg && (
              <div
                className={`rounded-2xl border p-4 text-xs sm:text-sm font-medium ${
                  profileMsg.type === "success"
                    ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                    : "bg-rose-50 border-rose-200 text-rose-700"
                }`}
              >
                {profileMsg.text}
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Left 4 cols: Photo Card + Read-only Employment Info */}
              <div className="lg:col-span-5 space-y-6">
                <div className="hris-card p-6 flex flex-col items-center text-center">
                  {profileForm.photoUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={profileForm.photoUrl}
                      alt={profileForm.name || currentUser.name}
                      className="w-28 h-28 rounded-3xl object-cover border-4 border-[#FFF4EE] shadow-lg bg-white"
                    />
                  ) : (
                    <div className="w-28 h-28 rounded-3xl bg-gradient-to-br from-[#FF5800] to-[#1B1319] text-white font-extrabold text-3xl flex items-center justify-center shadow-lg">
                      {(profileForm.name || currentUser.name || "E")[0]?.toUpperCase()}
                    </div>
                  )}

                  <h3 className="text-lg font-extrabold text-[#121214] mt-4">
                    {profileForm.name || currentUser.name}
                  </h3>
                  <p className="text-xs font-semibold text-[#FF5800]">
                    {currentUser.designation || "Employee"} • {currentUser.department || "General"}
                  </p>
                  <p className="text-[11px] text-slate-400 mt-1">
                    Code: {currentUser.employeeCode || currentUser.empCode || "—"} • DOJ: {currentUser.dateOfJoining || currentUser.doj || "—"}
                  </p>

                  <div className="mt-4 flex flex-wrap justify-center gap-2">
                    <label className="px-4 py-2 rounded-xl bg-[#FFF4EE] hover:bg-[#FFE5D6] text-[#B83D00] text-xs font-bold cursor-pointer transition-colors">
                      Upload Profile Pic
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) handleProfilePhotoPick(file);
                          e.target.value = "";
                        }}
                      />
                    </label>
                    {profileForm.photoUrl && (
                      <button
                        type="button"
                        onClick={() => setProfileForm((prev) => ({ ...prev, photoUrl: "" }))}
                        className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 text-xs font-semibold transition-colors"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>

                <div className="hris-card p-5 space-y-2.5 text-xs">
                  <h4 className="font-bold uppercase tracking-wider text-slate-400 text-[11px]">
                    Employment &amp; Bank Reference
                  </h4>
                  <div className="flex justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Employee Code</span>
                    <span className="font-mono font-bold text-slate-800">
                      {currentUser.employeeCode || currentUser.empCode || "—"}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Date of Joining</span>
                    <span className="font-semibold text-slate-800">
                      {currentUser.dateOfJoining || currentUser.doj || "—"}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Bank Account</span>
                    <span className="font-mono font-semibold text-slate-800">
                      {currentUser.bankAccount || "—"}
                    </span>
                  </div>
                  <div className="flex justify-between py-1">
                    <span className="text-slate-500">IFSC Code</span>
                    <span className="font-mono font-semibold text-slate-800">
                      {currentUser.ifscCode || "—"}
                    </span>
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

              {/* Right 7 cols: Editable Name & Phone + Locked Email + OTP Save */}
              <div className="lg:col-span-7 space-y-6">
                <form onSubmit={handleVerifyAndSaveProfile} className="hris-card p-6 sm:p-7 space-y-5">
                  <div>
                    <h3 className="text-base sm:text-lg font-bold text-[#121214]">
                      Personal Information
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Changes require OTP verification sent to your registered email address.
                    </p>
                  </div>

                  {/* Locked Registered Email */}
                  <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <label className="text-xs font-bold text-slate-700">
                        Registered Email / Login ID
                      </label>
                      <span className="px-2 py-0.5 rounded-full bg-slate-200 text-slate-700 text-[10px] font-bold uppercase">
                        Locked (Admin Only)
                      </span>
                    </div>
                    <input
                      type="email"
                      value={currentUser.email}
                      disabled
                      readOnly
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white/70 text-sm text-slate-500 font-medium cursor-not-allowed"
                    />
                    <p className="text-[11px] text-slate-500 mt-1.5">
                      Email changes can only be performed by your HR Administrator, who will send a verification OTP to the new email ID.
                    </p>
                  </div>

                  {/* Full Name */}
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1.5">
                      Full Name
                    </label>
                    <input
                      type="text"
                      required
                      value={profileForm.name}
                      onChange={(e) =>
                        setProfileForm((prev) => ({ ...prev, name: e.target.value }))
                      }
                      placeholder="Enter your full name"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                    />
                  </div>

                  {/* Phone Number */}
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1.5">
                      Phone Number
                    </label>
                    <input
                      type="tel"
                      value={profileForm.phone}
                      onChange={(e) =>
                        setProfileForm((prev) => ({ ...prev, phone: e.target.value }))
                      }
                      placeholder="e.g. +91 98765 43210"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                    />
                  </div>

                  {/* Step 1 or Step 2 OTP Verification */}
                  {profileOtpStep === "edit" ? (
                    <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t border-slate-100">
                      <span className="text-[11px] text-slate-500">
                        OTP will be sent to <strong className="text-slate-700">{currentUser.email}</strong>
                      </span>
                      <button
                        type="button"
                        onClick={handleSendProfileOtp}
                        disabled={profileSaving}
                        className="px-5 py-2.5 rounded-xl bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-60 text-white text-xs sm:text-sm font-bold shadow-lg shadow-[#FF5800]/20 transition-all active:scale-95"
                      >
                        {profileSaving ? "Sending OTP..." : "Send Verification OTP to Save"}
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
                          value={profileOtpCode}
                          onChange={(e) => setProfileOtpCode(e.target.value)}
                          placeholder="Enter 6-digit OTP"
                          className="w-full px-3.5 py-2.5 rounded-xl border border-[#FFAC80] bg-white text-sm font-mono tracking-widest focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="submit"
                          disabled={profileSaving || !profileOtpCode.trim()}
                          className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs sm:text-sm font-bold transition-colors"
                        >
                          {profileSaving ? "Verifying & Saving..." : "Verify OTP & Save Profile"}
                        </button>
                        <button
                          type="button"
                          onClick={handleSendProfileOtp}
                          disabled={profileSaving}
                          className="px-3.5 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 transition-colors"
                        >
                          Resend OTP
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setProfileOtpStep("edit");
                            setProfileOtpCode("");
                          }}
                          className="px-3 py-2 text-xs font-semibold text-slate-500 hover:text-slate-700"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </form>

                {/* Password Change Card */}
                <ChangePasswordCard
                  expectedUserId={currentUser.id}
                  preferredRole="employee"
                />

                {/* Guarded Danger Zone entry inside Profile Settings */}
                <div className="mt-6 rounded-2xl border border-rose-200 bg-rose-50/70 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="text-xs text-rose-900">
                    <div className="font-bold text-rose-700">Danger Zone — Resignation</div>
                    <p className="text-rose-700/90 mt-0.5">
                      Submit a formal resignation request with email OTP verification and track HR approval status.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab("resignation")}
                    className="shrink-0 px-3.5 py-2 rounded-xl border border-rose-300 bg-white hover:bg-rose-600 text-rose-700 hover:text-white text-xs font-bold transition-colors"
                  >
                    Open Resignation Danger Zone →
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ── Documents, Offer Letter & Warning Letters Tab ───────────────── */}
        {activeTab === "documents" && currentUser && (
          <div className="max-w-5xl mx-auto space-y-6 animate-enter">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-xl sm:text-2xl font-bold text-[#121214]">
                  Documents, Offer Letter &amp; Notices
                </h2>
                <p className="text-xs sm:text-sm text-slate-500 mt-1">
                  View &amp; download your KYC documents (Aadhaar, PAN, Bank Copy), approve &amp; sign your Offer Letter, or acknowledge HR notices.
                </p>
              </div>
              <a
                href="/verify"
                target="_blank"
                rel="noopener noreferrer"
                className="shrink-0 px-3.5 py-2 rounded-xl bg-[#121214] hover:bg-[#FF5800] text-white text-xs font-bold transition-colors"
              >
                Verify Digital Signature Seal ↗
              </a>
            </div>

            <EmployeeDocumentsAndLettersPanel
              mode="employee"
              userId={currentUser.id}
              employeeName={currentUser.name}
              employeeEmail={currentUser.email}
              employeeCode={currentUser.employeeCode || currentUser.empCode}
            />
          </div>
        )}

        {/* ── Resignation Tab ───────────────────────────────────────────────── */}
        {activeTab === "resignation" && (
          <div className="space-y-6 animate-enter">
            <div>
              <h2 className="text-xl sm:text-2xl font-bold text-[#121214]">Resignation Portal</h2>
              <p className="text-xs sm:text-sm text-slate-500 mt-1">
                Submit a formal resignation request, track HR discussions/calls, and receive email updates at every step. Approved resignations transition to Ex-Employees automatically after the notice schedule.
              </p>
            </div>

            {resignationMsg && (
              <div
                className={`rounded-xl px-4 py-3 text-xs sm:text-sm font-medium border ${
                  resignationMsg.type === "success"
                    ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                    : "bg-rose-50 border-rose-200 text-rose-700"
                }`}
              >
                {resignationMsg.text}
              </div>
            )}

            {activeResignation && (
              <div
                className={`hris-card p-5 sm:p-6 border-2 ${
                  activeResignation.status === "approved"
                    ? "border-emerald-300 bg-emerald-50/40"
                    : activeResignation.status === "discussion"
                    ? "border-blue-300 bg-blue-50/40"
                    : "border-amber-300 bg-amber-50/40"
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                        Active Request
                      </span>
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-xs font-bold uppercase ${
                          activeResignation.status === "approved"
                            ? "bg-emerald-600 text-white"
                            : activeResignation.status === "discussion"
                            ? "bg-blue-600 text-white"
                            : "bg-amber-500 text-white"
                        }`}
                      >
                        {activeResignation.status === "discussion"
                          ? "Discussion / Call Scheduled"
                          : activeResignation.status}
                      </span>
                    </div>
                    <h3 className="text-base sm:text-lg font-bold text-[#121214]">
                      Reason: {activeResignation.reason}
                    </h3>
                    {activeResignation.details && (
                      <p className="text-xs sm:text-sm text-slate-600">{activeResignation.details}</p>
                    )}

                    {activeResignation.status === "discussion" && (
                      <div className="mt-3 rounded-xl bg-white border border-blue-200 p-3.5 text-xs sm:text-sm text-blue-950 space-y-1">
                        <div className="font-bold text-blue-700">HR Discussion / Call Update</div>
                        {activeResignation.discussionCallAt && (
                          <div>
                            <span className="text-slate-500">Scheduled Call / Time:</span>{" "}
                            <strong>{activeResignation.discussionCallAt}</strong>
                          </div>
                        )}
                        {activeResignation.discussionNote && (
                          <div>
                            <span className="text-slate-500">Message from Admin:</span>{" "}
                            {activeResignation.discussionNote}
                          </div>
                        )}
                      </div>
                    )}

                    {activeResignation.status === "approved" && (
                      <div className="mt-3 rounded-xl bg-white border border-emerald-200 p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs sm:text-sm">
                        <div>
                          <div className="text-slate-500 text-[11px] font-semibold uppercase">
                            Approved Last Working Date
                          </div>
                          <div className="font-bold text-[#121214] mt-0.5">
                            {formatResignationDateDisplay(activeResignation.lastWorkingDate)}
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500 text-[11px] font-semibold uppercase">
                            Auto Move to Ex-Employees
                          </div>
                          <div className="font-bold text-amber-700 mt-0.5">
                            {formatResignationDateDisplay(activeResignation.exEmployeeEffectiveDate)}
                          </div>
                        </div>
                        {activeResignation.adminNote && (
                          <div className="sm:col-span-2 text-xs text-slate-600 border-t border-slate-100 pt-2">
                            <span className="font-semibold">Admin Remarks:</span> {activeResignation.adminNote}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {(activeResignation.status === "pending" || activeResignation.status === "discussion") && (
                    <button
                      type="button"
                      disabled={withdrawingResignationId === activeResignation.id}
                      onClick={() => handleWithdrawResignation(activeResignation.id!)}
                      className="shrink-0 px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-bold text-slate-700 transition-colors disabled:opacity-60"
                    >
                      {withdrawingResignationId === activeResignation.id
                        ? "Withdrawing..."
                        : "Withdraw Request"}
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Submit Form — Danger Zone */}
              <div className="lg:col-span-5">
                <form
                  onSubmit={handleSubmitResignation}
                  className="rounded-3xl border-2 border-rose-200 bg-white overflow-hidden shadow-lg shadow-rose-950/5"
                >
                  <div className="bg-[#121214] px-5 py-4 border-b border-rose-500/30">
                    <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-500/20 text-rose-300 text-[10px] font-bold uppercase tracking-wider mb-1">
                      ⚠ Danger Zone
                    </div>
                    <h3 className="text-base font-bold text-white">Submit Resignation</h3>
                    <p className="text-xs text-slate-300 mt-0.5">
                      Protected by typed confirmation &amp; 6-digit email OTP verification.
                    </p>
                  </div>

                  <div className="p-5 sm:p-6 space-y-4">
                    <div className="rounded-xl bg-rose-50 border border-rose-200 p-3 text-xs text-rose-900 leading-relaxed">
                      <strong>High-Risk Action:</strong> Submitting notifies HR Admin and initiates formal offboarding. Once approved, your account transitions to <strong>Ex-Employees</strong> automatically after the notice period.
                    </div>

                    {activeResignation ? (
                      <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 text-xs text-slate-600">
                        You already have an active resignation request (
                        <strong className="capitalize">{activeResignation.status}</strong>). Track updates on the right or withdraw it if it is still pending/in discussion.
                      </div>
                    ) : (
                      <>
                        <div>
                          <label className="block text-xs font-bold text-slate-700 mb-1.5">
                            Email Subject <span className="text-rose-500">*</span>
                          </label>
                          <input
                            type="text"
                            required
                            disabled={resignationOtpStep === "verify"}
                            value={resignationForm.subject}
                            onChange={(e) =>
                              setResignationForm((p) => ({ ...p, subject: e.target.value }))
                            }
                            placeholder={`Formal Resignation — ${currentUser.name}`}
                            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-rose-500"
                          />
                        </div>

                        <div>
                          <label className="block text-xs font-bold text-slate-700 mb-1.5">
                            Primary Reason <span className="text-rose-500">*</span>
                          </label>
                          <select
                            disabled={resignationOtpStep === "verify"}
                            value={
                              [
                                "Career Growth / New Opportunity",
                                "Personal / Family Reasons",
                                "Relocation",
                                "Higher Education",
                                "Health Reasons",
                              ].includes(resignationForm.reason)
                                ? resignationForm.reason
                                : resignationForm.reason
                                ? "__custom__"
                                : ""
                            }
                            onChange={(e) => {
                              const val = e.target.value;
                              if (val === "__custom__") {
                                setResignationForm((p) => ({ ...p, reason: "Other — " }));
                              } else {
                                setResignationForm((p) => ({ ...p, reason: val }));
                              }
                            }}
                            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm bg-white disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-rose-500 mb-2"
                          >
                            <option value="">Select reason...</option>
                            <option value="Career Growth / New Opportunity">Career Growth / New Opportunity</option>
                            <option value="Personal / Family Reasons">Personal / Family Reasons</option>
                            <option value="Relocation">Relocation</option>
                            <option value="Higher Education">Higher Education</option>
                            <option value="Health Reasons">Health Reasons</option>
                            <option value="__custom__">Other (specify below)</option>
                          </select>
                          <input
                            type="text"
                            required
                            disabled={resignationOtpStep === "verify"}
                            value={resignationForm.reason}
                            onChange={(e) =>
                              setResignationForm((p) => ({ ...p, reason: e.target.value }))
                            }
                            placeholder="Reason for resignation..."
                            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-rose-500"
                          />
                        </div>

                        <div>
                          <label className="block text-xs font-bold text-slate-700 mb-1.5">
                            Preferred Last Working Date (Optional)
                          </label>
                          <input
                            type="date"
                            disabled={resignationOtpStep === "verify"}
                            value={resignationForm.requestedLastWorkingDate}
                            onChange={(e) =>
                              setResignationForm((p) => ({
                                ...p,
                                requestedLastWorkingDate: e.target.value,
                              }))
                            }
                            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-rose-500"
                          />
                          <p className="text-[11px] text-slate-400 mt-1">
                            Final relieving &amp; Ex-Employee transition date is confirmed by Admin on approval (default: after next month).
                          </p>
                        </div>

                        <div>
                          <div className="flex items-center justify-between gap-2 mb-1.5">
                            <label className="block text-xs font-bold text-slate-700">
                              Formal Resignation Letter / Message
                            </label>
                            {resignationOtpStep === "form" && (
                              <button
                                type="button"
                                onClick={() => {
                                  const roleText = currentUser.designation
                                    ? ` as ${currentUser.designation}`
                                    : "";
                                  const lastDayText = resignationForm.requestedLastWorkingDate
                                    ? `, with my preferred last working day being ${resignationForm.requestedLastWorkingDate}`
                                    : "";
                                  setResignationForm((p) => ({
                                    ...p,
                                    subject: p.subject.trim() || `Formal Resignation — ${currentUser.name}`,
                                    details:
                                      `Dear HR & Management Team,\n\n` +
                                      `Please accept this letter as formal notification of my resignation from my position${roleText} at Droxcare${lastDayText}.\n\n` +
                                      `I am truly grateful for the guidance, opportunities, and support extended to me during my time here. I will ensure a complete and smooth handover of all my ongoing responsibilities.\n\n` +
                                      `Thank you and best regards,\n${currentUser.name}`,
                                  }));
                                }}
                                className="text-[11px] font-semibold text-[#FF5800] hover:text-[#B83D00] underline"
                              >
                                Fill Formal Letter Template
                              </button>
                            )}
                          </div>
                          <textarea
                            rows={5}
                            disabled={resignationOtpStep === "verify"}
                            value={resignationForm.details}
                            onChange={(e) =>
                              setResignationForm((p) => ({ ...p, details: e.target.value }))
                            }
                            placeholder="Write your formal resignation letter and handover details..."
                            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm resize-y disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-rose-500"
                          />
                        </div>

                        <div>
                          <label className="block text-xs font-bold text-rose-700 mb-1.5">
                            Type <span className="font-mono bg-rose-100 px-1.5 py-0.5 rounded">RESIGN</span> to confirm
                          </label>
                          <input
                            type="text"
                            required
                            disabled={resignationOtpStep === "verify"}
                            placeholder="RESIGN"
                            value={resignationConfirmText}
                            onChange={(e) => setResignationConfirmText(e.target.value)}
                            className="w-full px-3.5 py-2.5 rounded-xl border border-rose-200 text-sm font-mono uppercase disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-rose-500"
                          />
                        </div>

                        {resignationOtpStep === "form" ? (
                          <button
                            type="button"
                            onClick={handleSendResignationOtp}
                            disabled={
                              submittingResignation ||
                              !resignationForm.subject.trim() ||
                              !resignationForm.reason.trim() ||
                              resignationConfirmText.trim().toUpperCase() !== "RESIGN"
                            }
                            className="w-full py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-45 text-white text-sm font-bold shadow-lg shadow-rose-900/15 transition-all active:scale-95"
                          >
                            {submittingResignation
                              ? "Sending Verification OTP..."
                              : "Send Verification OTP to Registered Email"}
                          </button>
                        ) : (
                          <div className="rounded-2xl border border-rose-300 bg-rose-50/70 p-4 space-y-3">
                            <div>
                              <label className="block text-xs font-bold text-rose-800 mb-1">
                                Enter 6-Digit OTP Sent to {currentUser.email}
                              </label>
                              <input
                                type="text"
                                required
                                maxLength={6}
                                value={resignationOtpCode}
                                onChange={(e) => setResignationOtpCode(e.target.value)}
                                placeholder="6-digit OTP"
                                className="w-full px-3.5 py-2.5 rounded-xl border border-rose-300 bg-white text-sm font-mono tracking-widest focus:outline-none focus:ring-2 focus:ring-rose-500"
                              />
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="submit"
                                disabled={submittingResignation || !resignationOtpCode.trim()}
                                className="flex-1 py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs sm:text-sm font-bold transition-colors"
                              >
                                {submittingResignation ? "Verifying & Submitting..." : "Verify OTP & Submit Resignation"}
                              </button>
                              <button
                                type="button"
                                onClick={handleSendResignationOtp}
                                disabled={submittingResignation}
                                className="px-3 py-2 rounded-xl bg-white border border-rose-200 hover:bg-rose-50 text-xs font-semibold text-rose-700"
                              >
                                Resend
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setResignationOtpStep("form");
                                  setResignationOtpCode("");
                                }}
                                disabled={submittingResignation}
                                className="px-3 py-2 text-xs font-semibold text-slate-500 hover:text-slate-700"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </form>
              </div>

              {/* Request History & Status Timeline */}
              <div className="lg:col-span-7">
                <div className="hris-card p-5 sm:p-6 space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-base font-bold text-[#121214]">
                      Request History &amp; Status Updates
                    </h3>
                    <button
                      type="button"
                      onClick={fetchResignations}
                      className="text-xs font-semibold text-[#FF5800] hover:text-[#B83D00]"
                    >
                      Refresh
                    </button>
                  </div>

                  {loadingResignations ? (
                    <p className="text-sm text-slate-400 py-6 text-center">Loading requests...</p>
                  ) : myResignations.length === 0 ? (
                    <div className="rounded-xl bg-slate-50 border border-slate-200 p-8 text-center text-xs sm:text-sm text-slate-400">
                      You have not submitted any resignation requests.
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {myResignations.map((req) => (
                        <div
                          key={req.id}
                          className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <div className="text-sm font-bold text-[#121214]">
                                {req.subject || req.reason}
                              </div>
                              <div className="text-xs font-semibold text-rose-700 mt-0.5">
                                Reason: {req.reason}
                              </div>
                              <div className="text-[11px] text-slate-400 mt-0.5">
                                Submitted on {formatResignationDateDisplay(req.submittedOn)}
                                {req.requestedLastWorkingDate
                                  ? ` • Preferred Last Day: ${formatResignationDateDisplay(req.requestedLastWorkingDate)}`
                                  : ""}
                              </div>
                              {req.adminEmailSent !== undefined && (
                                <div className="text-[11px] text-emerald-700 font-semibold mt-0.5">
                                  ✓ Sent Successfully to HR Admin{req.employeeCopySent ? " • Copy sent to your email" : ""}
                                </div>
                              )}
                            </div>
                            <span
                              className={`px-2.5 py-1 rounded-full text-[11px] font-bold uppercase ${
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
                          </div>

                          {req.details && (
                            <div className="rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5 text-xs text-slate-700 whitespace-pre-line">
                              {req.details}
                            </div>
                          )}

                          {req.adminNote && (
                            <div className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-700">
                              <span className="font-semibold">Admin Remarks:</span> {req.adminNote}
                            </div>
                          )}

                          {Array.isArray(req.history) && req.history.length > 0 && (
                            <div className="border-t border-slate-100 pt-2.5 space-y-1.5">
                              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                                Status Timeline
                              </div>
                              {req.history.map((h, idx) => (
                                <div key={idx} className="flex items-start gap-2 text-xs text-slate-600">
                                  <span className="w-1.5 h-1.5 rounded-full bg-[#FF5800] mt-1.5 shrink-0" />
                                  <div className="flex-1">
                                    <span className="font-semibold capitalize text-slate-800">
                                      {h.status.replace(/_/g, " ")}
                                    </span>
                                    {h.actorName ? ` • ${h.actorName}` : ""}
                                    {h.note ? `: ${h.note}` : ""}
                                    <span className="text-[10px] text-slate-400 ml-1.5">
                                      ({new Date(h.at).toLocaleString("en-IN")})
                                    </span>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </main>
      </div>
    </div>
  );
}

// ─── Helper components & functions ───────────────────────────────────────────

type ColorKey = "indigo" | "blue" | "orange" | "green" | "red";

const colorMap: Record<ColorKey, string> = {
  indigo: "bg-[#FFF4EE] border-[#FFAC80]/40 text-[#B83D00]",
  blue: "bg-blue-50 border-blue-100 text-blue-700",
  orange: "bg-orange-50 border-orange-100 text-orange-700",
  green: "bg-green-50 border-green-100 text-green-700",
  red: "bg-red-50 border-red-100 text-red-600",
};

function StatCard({
  label,
  value,
  color,
}: {
  label: string;
  value: string;
  color: ColorKey;
}) {
  return (
    <div className="hris-card hris-card-interactive p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          {label}
        </p>
        <span className={`w-2.5 h-2.5 rounded-full border ${colorMap[color]}`} />
      </div>
      <p className="text-xl sm:text-2xl font-extrabold text-slate-800 mt-2">{value}</p>
    </div>
  );
}

function countLeaveDays(fromDate: string, toDate: string): number {
  const [safeFrom, safeTo] = fromDate <= toDate ? [fromDate, toDate] : [toDate, fromDate];
  const start = new Date(safeFrom);
  const end = new Date(safeTo);
  return Math.max(1, Math.floor((end.getTime() - start.getTime()) / 86_400_000) + 1);
}

function calcHours(punchIn: string, punchOut: string): string {
  try {
    const [inH, inM] = punchIn.split(":").map(Number);
    const [outH, outM] = punchOut.split(":").map(Number);
    const totalMin = outH * 60 + outM - (inH * 60 + inM);
    if (totalMin <= 0) return "—";
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return `${h}h ${m}m`;
  } catch {
    return "—";
  }
}

function countWfhWorkingDays(
  fromDate: string,
  toDate: string,
  bankHolidays: string[],
  companyHolidays: string[]
): number {
  const [safeFrom, safeTo] = fromDate <= toDate ? [fromDate, toDate] : [toDate, fromDate];
  const end = new Date(safeTo + "T00:00:00");
  const current = new Date(safeFrom + "T00:00:00");
  let total = 0;
  while (current <= end) {
    const yyyy = current.getFullYear();
    const mm = String(current.getMonth() + 1).padStart(2, "0");
    const dd = String(current.getDate()).padStart(2, "0");
    const dateStr = `${yyyy}-${mm}-${dd}`;
    const isBank = bankHolidays.includes(dateStr) || isPredefinedBankHoliday(dateStr);
    const isCompany = companyHolidays.includes(dateStr);
    if (!isBank && !isCompany) total += 1;
    current.setDate(current.getDate() + 1);
  }
  return total;
}

function countLeaveWorkingDays(
  fromDate: string,
  toDate: string,
  bankHolidays: string[],
  companyHolidays: string[]
): number {
  return countWfhWorkingDays(fromDate, toDate, bankHolidays, companyHolidays);
}

function rangesOverlap(aFrom: string, aTo: string, bFrom: string, bTo: string): boolean {
  const [safeAFrom, safeATo] = aFrom <= aTo ? [aFrom, aTo] : [aTo, aFrom];
  const [safeBFrom, safeBTo] = bFrom <= bTo ? [bFrom, bTo] : [bTo, bFrom];
  return safeAFrom <= safeBTo && safeBFrom <= safeATo;
}

function overlapRange(aFrom: string, aTo: string, bFrom: string, bTo: string): [string, string] | null {
  const [safeAFrom, safeATo] = aFrom <= aTo ? [aFrom, aTo] : [aTo, aFrom];
  const [safeBFrom, safeBTo] = bFrom <= bTo ? [bFrom, bTo] : [bTo, bFrom];
  const start = safeAFrom > safeBFrom ? safeAFrom : safeBFrom;
  const end = safeATo < safeBTo ? safeATo : safeBTo;
  return start <= end ? [start, end] : null;
}

function formatOverlapRange(fromDate: string, toDate: string): string {
  return fromDate === toDate ? fromDate : `${fromDate} to ${toDate}`;
}

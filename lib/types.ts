export interface User {
  id: string;
  name: string;
  email: string;
  phone?: string;
  password: string;
  role: "admin" | "employee";
  totalLeaves: number;
  leavesTaken: number;
  absentDays: number;
  salary: number;
  deductions?: { amount: number; reason: string }[];
  dateOfJoining?: string;
  doj?: string;
  designation?: string;
  department?: string;
  bankAccount?: string;
  ifscCode?: string;
  employeeCode?: string;
  empCode?: string;
  basicSalary?: number;
  basic?: number;
  hra?: number;
  otherAllowances?: number;
  other?: number;
  isExEmployee?: boolean;
  exEmployeeAt?: string;
  exEmployeeReason?: string;
  photoUrl?: string;
}

export interface Attendance {
  id?: string;
  userId: string;
  date: string;
  punchIn: string;
  punchOut: string;
}

export interface LeaveRequest {
  id?: string;
  userId: string;
  fromDate: string;
  toDate: string;
  reason: string;
  status: "pending" | "approved" | "rejected";
  postedOn?: string;
  deletionRequested?: boolean;
  deleteReason?: string;
  deletionStatus?: "pending" | "approved" | "rejected" | "overlap_leave" | "overlap_wfh";
  year?: number;
  leaveType?: "SL" | "PL" | "CL" | "UL";
  unpaidDays?: number;
  appliedLeaves?: number;
  appliedAbsent?: number;
  adminHidden?: boolean;
  employeeHidden?: boolean;
}

export interface WfhRequest {
  id?: string;
  userId: string;
  fromDate: string;
  toDate: string;
  reason: string;
  status: "pending" | "approved" | "rejected";
  postedOn?: string;
  deletionRequested?: boolean;
  deleteReason?: string;
  deletionStatus?: "pending" | "approved" | "rejected" | "overlap_leave" | "overlap_wfh";
  year?: number;
  appliedPresent?: number;
  adminHidden?: boolean;
  employeeHidden?: boolean;
}

export interface Policies {
  bankHolidays: string[];
  companyHolidays: string[];
  companyHolidayTitles?: Record<string, string>;
  annualLeaves?: number;
  sickLeaves?: number;
  casualLeaves?: number;
  paidLeaves?: number;
  hraRate?: number;
  daRate?: number;
  allowanceRate?: number;
  pfRate?: number;
  taxRate?: number;
  lastResetYear?: number;
  [key: string]: unknown;
}

export interface AttendanceLog {
  id?: string;
  editorId: string;
  editorName: string;
  employeeCode: string;
  employeeName: string;
  monthLabel: string;
  date: string;
  field: string;
  fromState: string;
  toState: string;
  changeType: "summary" | "daily";
  createdAt: string;
}

// ============ NEW TYPES FOR PAYROLL UPGRADE ============

export interface PayrollRecord {
  id?: string;
  userId: string;
  userName: string;
  userEmail: string;
  monthLabel: string; // e.g., "Jan 2026"
  baseSalary: number;
  presentDays: number;
  leaveDays: number; // approved leaves
  absentDays: number;
  workingDays: number; // total working days in month
  perDaySalary: number;
  deductions: number; // total deductions (absent + statutory)
  netSalary: number; // gross salary - deductions
  generatedAt: string; // ISO date
  generatedBy: "system" | "manual";
  notes?: string;
  joiningDate?: string;
  designation?: string;
  department?: string;
}

export interface EmailApprovalToken {
  id?: string;
  token: string; // unique secure token
  leaveRequestId: string;
  userId: string;
  userEmail: string;
  createdAt: string; // ISO date
  expiresAt: string; // ISO date (7 days from creation)
  isUsed: boolean;
  usedAt?: string;
  action?: "approve" | "reject"; // what was done
}

export interface LeaveRequestWithNotification extends LeaveRequest {
  emailNotified?: boolean;
  emailNotifiedAt?: string;
}

export type ResignationStatus =
  | "pending"
  | "discussion"
  | "approved"
  | "rejected"
  | "withdrawn";

export interface ResignationHistoryEntry {
  status: ResignationStatus | "auto_ex_employee";
  note?: string;
  actorName?: string;
  at: string;
}

export interface ResignationRequest {
  id?: string;
  userId: string;
  userName?: string;
  userEmail?: string;
  employeeCode?: string;
  designation?: string;
  department?: string;
  subject?: string;
  reason: string;
  details?: string;
  requestedLastWorkingDate?: string;
  status: ResignationStatus;
  submittedOn: string;
  createdAt: string;
  updatedAt: string;
  adminEmailSent?: boolean;
  employeeCopySent?: boolean;
  discussionNote?: string;
  discussionCallAt?: string;
  adminNote?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  approvedAt?: string;
  lastWorkingDate?: string;
  exEmployeeEffectiveDate?: string;
  autoMovedToExEmployee?: boolean;
  autoMovedAt?: string;
  history?: ResignationHistoryEntry[];
}

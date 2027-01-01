export type EmploymentType = "employee" | "intern";

export interface User {
  id: string;
  name: string;
  email: string;
  phone?: string;
  password: string;
  role: "admin" | "employee";
  employmentType?: EmploymentType;
  stipend?: number;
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
  temporaryEmployeeId?: string;
  address?: string;
  officeLocation?: string;
  basicSalary?: number;
  basic?: number;
  hra?: number;
  otherAllowances?: number;
  other?: number;
  isExEmployee?: boolean;
  exEmployeeAt?: string;
  exEmployeeReason?: string;
  offerSigned?: boolean;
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
  quotaByYear?: Record<string, { workingDays: number; appliedLeaves: number; appliedAbsent: number }>;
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

export type EmployeeDocumentType = "aadhaar" | "pan" | "bankCopy" | "other";

export interface EmployeeDocumentRecord {
  id?: string;
  userId: string;
  employeeName: string;
  employeeCode?: string;
  docType: EmployeeDocumentType;
  title: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  dataUrl?: string;
  uploadedBy: string;
  uploadedAt: string;
}

export interface DigitalSignatureConfig {
  id?: string;
  signatureId: string;
  signatoryName: string;
  signatoryTitle: string;
  signatureDataUrl: string;
  updatedAt: string;
  updatedBy: string;
}

export type OfferLetterStatus =
  | "pending_signature"
  | "candidate_accepted"
  | "signed"
  | "approved"
  | "revoked";

export interface OfferLetterRecord {
  id?: string;
  userId?: string;
  isPendingCandidate?: boolean;
  temporaryEmployeeId?: string;
  refNumber?: string;
  employeeName: string;
  employeeEmail: string;
  candidateAddress?: string;
  officeLocation?: string;
  employeeCode?: string;
  designation?: string;
  department?: string;
  dateOfJoining?: string;
  employmentType?: EmploymentType;
  stipend?: number;
  basicSalary: number;
  hra: number;
  otherAllowances: number;
  grossSalary: number;
  annualCtc: number;
  probationMonths?: number;
  workingDaysValidity?: number;
  expiresAt?: string;
  pendingRole?: "employee" | "admin";
  pendingTotalLeaves?: number;
  pendingBankAccount?: string;
  pendingIfscCode?: string;
  customClauses?: string;
  status: OfferLetterStatus;
  verificationCode: string;
  sealHash: string;
  signToken: string;
  adminApprovedBy: string;
  adminApprovedAt: string;
  adminFinalApproved?: boolean;
  adminFinalApprovedBy?: string;
  adminFinalApprovedAt?: string;
  adminSignatoryName?: string;
  adminSignatoryTitle?: string;
  adminSignatureUrl?: string;
  adminSignatureCode?: string;
  employeeSignatureName?: string;
  employeeSignatureDataUrl?: string;
  employeeSignedAt?: string;
  emailSent?: boolean;
  emailSentAt?: string;
  emailError?: string;
  pendingPasswordEnc?: string;
  credentialsEmailSent?: boolean;
  createdAt: string;
  updatedAt: string;
}

export type WarningLevel =
  | "Verbal Warning Record"
  | "First Written Warning"
  | "Second Written Warning"
  | "Final Written Warning"
  | "Show-Cause Notice";

export interface WarningLetterRecord {
  id?: string;
  userId: string;
  employeeName: string;
  employeeEmail: string;
  employeeCode?: string;
  designation?: string;
  department?: string;
  warningLevel: WarningLevel;
  subject: string;
  incidentDate: string;
  reason: string;
  correctiveAction?: string;
  deadlineDate?: string;
  verificationCode: string;
  sealHash: string;
  adminSignatoryName?: string;
  adminSignatoryTitle?: string;
  adminSignatureUrl?: string;
  adminSignatureCode?: string;
  issuedBy: string;
  issuedAt: string;
  acknowledgedByEmployee?: boolean;
  acknowledgedAt?: string;
  emailSent?: boolean;
  emailSentAt?: string;
  emailError?: string;
}

export type BiometricPunchSource =
  | "etimetracklite-parallel"
  | "etimetracklite-agent"
  | "essl-webhook"
  | "manual-test";

export interface BiometricPunchRecord {
  id?: string;
  dedupKey: string;
  employeeCode: string;
  employeeName: string;
  userId?: string;
  punchDate: string; // YYYY-MM-DD (IST)
  punchTime: string; // HH:mm:ss (IST)
  punchTimestamp: string; // YYYY-MM-DD HH:mm:ss
  verificationMode: string; // "Face" | "Fingerprint" | "Card" | ...
  direction: string; // "in" | "out" | "auto"
  deviceId?: string;
  deviceName?: string;
  rawLogId?: string;
  source: BiometricPunchSource;
  scanOrder?: number; // 1 for 1st face scan of day, 2, 3...
  isFirstInForDay?: boolean;
  countedForAttendance?: boolean;
  receivedAt: string;
}

export interface BiometricDailySummaryRow {
  employeeCode: string;
  employeeName: string;
  userId?: string;
  punchDate: string;
  monthLabel: string;
  firstInTime: string; // HH:mm:ss
  lastScanTime: string; // HH:mm:ss
  totalScans: number;
  allScanTimes: string[];
  verificationMode: string;
  deviceId?: string;
  attendanceStatus: "present" | "holiday" | "leave" | "wfh";
}

export interface BiometricSyncConfig {
  enabled: boolean;
  syncSecret: string;
  parallelDbType: "mssql" | "mysql";
  serverName: string;
  databaseName: string;
  tableName: string;
  sqlUsername: string;
  useWindowsAuth?: boolean;
  pollIntervalSeconds: number;
  allowedDeviceSerials?: string;
  firstInOnly: boolean;
  lastSyncAt?: string;
  lastPunchAt?: string;
  totalPunchesSynced?: number;
  knownDevices?: string[];
  updatedAt?: string;
}

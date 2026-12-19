export interface AttendanceRecord {
  employeeCode: string;
  employeeName: string;
  present: number;
  leaves: number;
  absent: number;
  balance: number;
  onTimeDays?: number;
  lateYellowDays?: number;
  lateRedDays?: number;
  wfhDays?: number;
  daily?: AttendanceDayEntry[];
}

export interface AttendanceDayEntry {
  date: string;
  time: string;
  status: "present" | "absent" | "holiday" | "leave" | "wfh" | "halfday";
  leaveType?: "SL" | "PL" | "CL";
  isManual?: boolean;
  lateFlag?: "on_time" | "late_yellow" | "late_red";
  lateMinutes?: number;
}

export interface MonthlyAttendanceData {
  /** e.g. "Jan 2026" */
  monthLabel: string;
  /** raw string from row 3, e.g. "Jan 01 2026 To Jan 31 2026" */
  rawRange: string;
  fileName: string;
  records: AttendanceRecord[];
}

export interface YearHistoryEntry {
  year: number;
  months: MonthlyAttendanceData[];
}

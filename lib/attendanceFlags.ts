import type { AttendanceDayEntry } from "@/types/attendance";

export type LateFlagLevel = "on_time" | "late_yellow" | "late_red" | "none";

/** 10:30 AM = 630 minutes since midnight */
export const LATE_YELLOW_THRESHOLD_MINUTES = 10 * 60 + 30;
/** 11:00 AM = 660 minutes since midnight */
export const LATE_RED_THRESHOLD_MINUTES = 11 * 60;

/**
 * Parse a punch-in / arrival time string into minutes since midnight.
 * Handles formats like:
 * - "09:45", "10:35:12", "14:20"
 * - "10:35 AM", "11:05 pm"
 * - "10:35 - 18:30", "10:35/19:00", "10:35 to 18:30"
 * - "10.45"
 */
export function parsePunchInMinutes(rawTime?: string | null): number | null {
  const s = String(rawTime ?? "").trim();
  if (!s) return null;

  const upper = s.toUpperCase();
  if (
    upper === "-" ||
    upper === "—" ||
    upper === "WFH" ||
    upper === "A" ||
    upper === "AB" ||
    upper === "ABSENT" ||
    upper === "L" ||
    upper === "LV" ||
    upper === "LEAVE" ||
    upper === "WO" ||
    upper === "W/O" ||
    upper === "OFF" ||
    upper === "H" ||
    upper === "HOLIDAY"
  ) {
    return null;
  }

  // Extract first time token (supports range strings like "10:42 - 19:10" or "10:42/19:10")
  const match = s.match(/(\d{1,2})\s*[:.]\s*(\d{2})(?::\d{2})?\s*(AM|PM)?/i);
  if (!match) return null;

  let hours = Number.parseInt(match[1], 10);
  const minutes = Number.parseInt(match[2], 10);
  const meridiem = match[3]?.toUpperCase();

  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || minutes < 0 || minutes > 59) {
    return null;
  }

  if (meridiem === "PM" && hours < 12) hours += 12;
  if (meridiem === "AM" && hours === 12) hours = 0;

  if (hours < 0 || hours > 23) return null;
  return hours * 60 + minutes;
}

/**
 * Format a punch-in time nicely as "10:35 AM" when parseable, else returns trimmed raw text.
 */
export function formatPunchInTime(rawTime?: string | null): string {
  const mins = parsePunchInMinutes(rawTime);
  if (mins === null) return String(rawTime ?? "").trim() || "—";
  const h24 = Math.floor(mins / 60);
  const m = mins % 60;
  const suffix = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, "0")}:${String(m).padStart(2, "0")} ${suffix}`;
}

/**
 * Return how many minutes past 10:30 AM an employee punched in (0 if on time or unparseable).
 */
export function getLateMinutes(rawTime?: string | null): number {
  const mins = parsePunchInMinutes(rawTime);
  if (mins === null || mins <= LATE_YELLOW_THRESHOLD_MINUTES) return 0;
  return mins - LATE_YELLOW_THRESHOLD_MINUTES;
}

/**
 * Classify a daily attendance entry:
 * - After 11:00 AM (> 660 mins) => "late_red"
 * - After 10:30 AM (> 630 mins) => "late_yellow"
 * - On or before 10:30 AM       => "on_time"
 * - Non-punch statuses (absent, leave, holiday, wfh) or no time => "none"
 */
export function getLateFlag(entry: { status?: string; time?: string }): LateFlagLevel {
  const status = String(entry.status ?? "").toLowerCase();
  if (status !== "present" && status !== "halfday") return "none";

  const mins = parsePunchInMinutes(entry.time);
  if (mins === null) return "none";

  if (mins > LATE_RED_THRESHOLD_MINUTES) return "late_red";
  if (mins > LATE_YELLOW_THRESHOLD_MINUTES) return "late_yellow";
  return "on_time";
}

export function getLateFlagMeta(flag: LateFlagLevel): {
  label: string;
  shortLabel: string;
  badgeClass: string;
  dotClass: string;
  hex: string;
} {
  switch (flag) {
    case "late_red":
      return {
        label: "Late (> 11:00 AM)",
        shortLabel: ">11:00",
        badgeClass: "bg-red-100 text-red-700 border border-red-200",
        dotClass: "bg-red-500",
        hex: "#EF4444",
      };
    case "late_yellow":
      return {
        label: "Late (> 10:30 AM)",
        shortLabel: ">10:30",
        badgeClass: "bg-yellow-100 text-yellow-800 border border-yellow-300",
        dotClass: "bg-yellow-500",
        hex: "#EAB308",
      };
    case "on_time":
      return {
        label: "On Time (<= 10:30)",
        shortLabel: "On Time",
        badgeClass: "bg-emerald-100 text-emerald-700 border border-emerald-200",
        dotClass: "bg-emerald-500",
        hex: "#10B981",
      };
    default:
      return {
        label: "—",
        shortLabel: "—",
        badgeClass: "bg-slate-100 text-slate-500 border border-slate-200",
        dotClass: "bg-slate-300",
        hex: "#94A3B8",
      };
  }
}

/**
 * Annotate a daily attendance array with persistent `lateFlag` and `lateMinutes` values.
 */
export function annotateDailyWithFlags(daily?: AttendanceDayEntry[]): AttendanceDayEntry[] | undefined {
  if (!Array.isArray(daily)) return undefined;
  return daily.map((entry) => {
    const flag = getLateFlag(entry);
    const lateMinutes = flag === "late_yellow" || flag === "late_red" ? getLateMinutes(entry.time) : 0;
    if (flag === "none") {
      const { lateFlag: _f, lateMinutes: _m, ...rest } = entry;
      return rest;
    }
    return {
      ...entry,
      lateFlag: flag,
      lateMinutes,
    };
  });
}

export interface FlaggedLateEntry {
  date: string;
  time: string;
  formattedTime: string;
  flag: "late_yellow" | "late_red";
  lateMinutes: number;
  status: AttendanceDayEntry["status"];
}

export interface AttendanceFlagSummary {
  onTimeDays: number;
  lateYellowDays: number;
  lateRedDays: number;
  untrackedPresentDays: number;
  wfhDays: number;
  leaveDays: number;
  absentDays: number;
  halfDays: number;
  holidayDays: number;
  totalFlaggedDays: number;
  totalBarDays: number;
  presentTotal: number;
  attendanceRate: number;
  punctualityRate: number;
  flaggedEntries: FlaggedLateEntry[];
}

export function computeAttendanceFlagSummary(record: {
  present: number;
  absent: number;
  leaves: number;
  daily?: AttendanceDayEntry[];
}): AttendanceFlagSummary {
  let onTimeDays = 0;
  let lateYellowDays = 0;
  let lateRedDays = 0;
  let untrackedPresentDays = 0;
  let wfhDays = 0;
  let leaveDays = 0;
  let absentDays = 0;
  let halfDays = 0;
  let holidayDays = 0;
  const flaggedEntries: FlaggedLateEntry[] = [];

  const daily = Array.isArray(record.daily) ? record.daily : [];

  if (daily.length > 0) {
    for (const d of daily) {
      const st = d.status;
      if (st === "holiday") {
        holidayDays += 1;
        continue;
      }
      if (st === "wfh") {
        wfhDays += 1;
        continue;
      }
      if (st === "leave") {
        leaveDays += 1;
        continue;
      }
      if (st === "absent") {
        absentDays += 1;
        continue;
      }
      if (st === "halfday") {
        halfDays += 1;
      }

      const flag = d.lateFlag || getLateFlag(d);
      if (flag === "late_red") {
        lateRedDays += 1;
        flaggedEntries.push({
          date: d.date,
          time: d.time,
          formattedTime: formatPunchInTime(d.time),
          flag: "late_red",
          lateMinutes: d.lateMinutes ?? getLateMinutes(d.time),
          status: st,
        });
      } else if (flag === "late_yellow") {
        lateYellowDays += 1;
        flaggedEntries.push({
          date: d.date,
          time: d.time,
          formattedTime: formatPunchInTime(d.time),
          flag: "late_yellow",
          lateMinutes: d.lateMinutes ?? getLateMinutes(d.time),
          status: st,
        });
      } else if (flag === "on_time") {
        onTimeDays += 1;
      } else if (st === "present") {
        untrackedPresentDays += 1;
      }
    }
  } else {
    onTimeDays = Math.max(0, Number(record.present) || 0);
    absentDays = Math.max(0, Number(record.absent) || 0);
    leaveDays = Math.max(0, Number(record.leaves) || 0);
  }

  flaggedEntries.sort((a, b) => a.date.localeCompare(b.date));

  const effectivePresent = Math.max(0, Number(record.present) || 0);
  const effectiveAbsent = Math.max(0, Number(record.absent) || 0);
  const effectiveLeaves = Math.max(0, Number(record.leaves) || 0);
  const totalSummaryDays = effectivePresent + effectiveAbsent + effectiveLeaves;
  const attendanceRate = totalSummaryDays > 0 ? Math.round((effectivePresent / totalSummaryDays) * 100) : 0;

  const timedPunches = onTimeDays + lateYellowDays + lateRedDays;
  const punctualityRate = timedPunches > 0 ? Math.round((onTimeDays / timedPunches) * 100) : 100;

  const totalBarDays =
    onTimeDays + lateYellowDays + lateRedDays + untrackedPresentDays + wfhDays + leaveDays + absentDays;

  return {
    onTimeDays,
    lateYellowDays,
    lateRedDays,
    untrackedPresentDays,
    wfhDays,
    leaveDays: daily.length > 0 ? leaveDays : effectiveLeaves,
    absentDays: daily.length > 0 ? absentDays : effectiveAbsent,
    halfDays,
    holidayDays,
    totalFlaggedDays: lateYellowDays + lateRedDays,
    totalBarDays,
    presentTotal: effectivePresent,
    attendanceRate,
    punctualityRate,
    flaggedEntries,
  };
}

export function formatMinutesLate(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m === 0) return "On Time";
  if (m < 60) return `+${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem > 0 ? `+${h}h ${rem}m` : `+${h}h`;
}

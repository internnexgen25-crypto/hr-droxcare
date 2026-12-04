import crypto from "crypto";
import type {
  BiometricDailySummaryRow,
  BiometricPunchRecord,
  BiometricPunchSource,
  User,
} from "@/lib/types";
import type { AttendanceDayEntry, AttendanceRecord } from "@/types/attendance";
import { computeCountsFromDaily, normalizeAttendanceName } from "@/lib/attendanceCount";

const MONTH_SHORT_NAMES = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/**
 * Normalizes an employee code for resilient matching against eTimeTrackLite
 * (handles spaces, case, and leading zeros like "0032" -> "32").
 */
export function normalizeBiometricCode(raw: unknown): string {
  const s = String(raw ?? "").trim();
  if (!s || s === "-" || s === "—" || s.toLowerCase() === "null" || s.toLowerCase() === "undefined") {
    return "";
  }
  const upper = s.toUpperCase();
  if (/^0+\d+$/.test(upper)) {
    return upper.replace(/^0+/, "");
  }
  return upper;
}

/**
 * Formats YYYY-MM-DD into the portal's monthLabel format (e.g. "Dec 2026").
 */
export function monthLabelFromDate(dateStr: string): string {
  const m = String(dateStr ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return "";
  const year = m[1];
  const monthIdx = Number(m[2]) - 1;
  if (monthIdx < 0 || monthIdx > 11) return "";
  return `${MONTH_SHORT_NAMES[monthIdx]} ${year}`;
}

/**
 * Returns today's date string (YYYY-MM-DD) in IST (Asia/Kolkata).
 */
export function getTodayIstDate(): string {
  const now = new Date();
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, "0");
  const d = String(ist.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function pad2(n: number): string {
  return String(Math.max(0, Math.trunc(n))).padStart(2, "0");
}

function toIstPartsFromUtcDate(d: Date): { punchDate: string; punchTime: string } {
  const istMs = d.getTime() + 330 * 60 * 1000;
  const ist = new Date(istMs);
  const y = ist.getUTCFullYear();
  const m = pad2(ist.getUTCMonth() + 1);
  const day = pad2(ist.getUTCDate());
  const hh = pad2(ist.getUTCHours());
  const mm = pad2(ist.getUTCMinutes());
  const ss = pad2(ist.getUTCSeconds());
  return {
    punchDate: `${y}-${m}-${day}`,
    punchTime: `${hh}:${mm}:${ss}`,
  };
}

/**
 * Parses timestamps from eSSL / eTimeTrackLite / SQL Server / MySQL / ISO into IST date & time.
 * Local clock strings without explicit timezone suffix ("2026-12-04 09:32:15", "04-12-2026 09:32:15 AM")
 * are treated as local office IST time (standard for eSSL machines in India).
 * Explicit UTC / offset ISO strings ("2026-12-04T04:02:15Z", "...+05:30") are converted accurately to IST.
 */
export function parseBiometricTimestampIst(
  rawDateTime: unknown,
  rawSeparateTime?: unknown
): { punchDate: string; punchTime: string; punchTimestamp: string } | null {
  let raw = String(rawDateTime ?? "").trim();
  const sepTime = String(rawSeparateTime ?? "").trim();

  if (!raw && !sepTime) return null;

  // Combine separate date + time if provided
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw) && sepTime) {
    raw = `${raw} ${sepTime}`;
  } else if (/^\d{1,2}[-\/]\d{1,2}[-\/]\d{4}$/.test(raw) && sepTime) {
    raw = `${raw} ${sepTime}`;
  }

  // ISO with explicit Z or timezone offset -> convert instant to IST
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
      const ist = toIstPartsFromUtcDate(parsed);
      return {
        ...ist,
        punchTimestamp: `${ist.punchDate} ${ist.punchTime}`,
      };
    }
  }

  // YYYY-MM-DD[ T]HH:mm(:ss)?(\.\d+)?( AM|PM)?
  const isoLocal = raw.match(
    /^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(?:\s*(AM|PM))?)?$/i
  );
  if (isoLocal) {
    const year = Number(isoLocal[1]);
    const month = Number(isoLocal[2]);
    const day = Number(isoLocal[3]);
    let hh = Number(isoLocal[4] ?? 0);
    const mm = Number(isoLocal[5] ?? 0);
    const ss = Number(isoLocal[6] ?? 0);
    const ampm = isoLocal[7]?.toUpperCase();
    if (ampm === "PM" && hh < 12) hh += 12;
    if (ampm === "AM" && hh === 12) hh = 0;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && hh <= 23 && mm <= 59 && ss <= 59) {
      const punchDate = `${year}-${pad2(month)}-${pad2(day)}`;
      const punchTime = `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`;
      return { punchDate, punchTime, punchTimestamp: `${punchDate} ${punchTime}` };
    }
  }

  // DD-MM-YYYY or DD/MM/YYYY with optional HH:mm(:ss)? (standard Indian eTimeTrackLite format)
  const dmyLocal = raw.match(
    /^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?)?$/i
  );
  if (dmyLocal) {
    const day = Number(dmyLocal[1]);
    const month = Number(dmyLocal[2]);
    const year = Number(dmyLocal[3]);
    let hh = Number(dmyLocal[4] ?? 0);
    const mm = Number(dmyLocal[5] ?? 0);
    const ss = Number(dmyLocal[6] ?? 0);
    const ampm = dmyLocal[7]?.toUpperCase();
    if (ampm === "PM" && hh < 12) hh += 12;
    if (ampm === "AM" && hh === 12) hh = 0;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && hh <= 23 && mm <= 59 && ss <= 59) {
      const punchDate = `${year}-${pad2(month)}-${pad2(day)}`;
      const punchTime = `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`;
      return { punchDate, punchTime, punchTimestamp: `${punchDate} ${punchTime}` };
    }
  }

  // Fallback Date parse
  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) {
    const ist = toIstPartsFromUtcDate(parsed);
    return {
      ...ist,
      punchTimestamp: `${ist.punchDate} ${ist.punchTime}`,
    };
  }

  return null;
}

/**
 * Translates eSSL numeric / short VerificationMode codes to readable names.
 */
export function resolveVerificationMode(raw: unknown): string {
  const s = String(raw ?? "").trim();
  if (!s) return "Face";
  const lower = s.toLowerCase();
  if (lower === "15" || lower === "20" || lower.includes("face") || lower === "f") return "Face";
  if (lower === "1" || lower.includes("finger") || lower === "fp") return "Fingerprint";
  if (lower === "2" || lower === "4" || lower.includes("card") || lower.includes("rfid")) return "Card";
  if (lower === "3" || lower.includes("pass") || lower.includes("pin")) return "PIN / Password";
  if (lower === "25" || lower.includes("palm")) return "Palm";
  return s;
}

export function resolveDirection(raw: unknown): string {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s || s === "255") return "auto";
  if (s === "0" || s === "in" || s === "check-in" || s === "checkin" || s === "i") return "in";
  if (s === "1" || s === "out" || s === "check-out" || s === "checkout" || s === "o") return "out";
  return s;
}

export function buildPunchDedupKey(params: {
  employeeCode: string;
  employeeName: string;
  punchDate: string;
  punchTime: string;
  deviceId?: string;
}): string {
  const identity = normalizeBiometricCode(params.employeeCode) || normalizeAttendanceName(params.employeeName);
  const raw = `${identity}|${params.punchDate}|${params.punchTime}|${String(params.deviceId ?? "").trim().toUpperCase()}`;
  return crypto.createHash("sha256").update(raw).digest("hex").slice(0, 24);
}

/**
 * Matches a punch to a portal User using normalized Employee Code first, then Name.
 */
export function matchPunchToUser(
  employeeCode: string,
  employeeName: string,
  users: Array<Pick<User, "id" | "name" | "employeeCode" | "empCode" | "isExEmployee">>
): Pick<User, "id" | "name" | "employeeCode" | "empCode" | "isExEmployee"> | null {
  const normCode = normalizeBiometricCode(employeeCode);
  if (normCode) {
    const activeByCode = users.find(
      (u) => !u.isExEmployee && normalizeBiometricCode(u.employeeCode ?? u.empCode) === normCode
    );
    if (activeByCode) return activeByCode;
    const anyByCode = users.find(
      (u) => normalizeBiometricCode(u.employeeCode ?? u.empCode) === normCode
    );
    if (anyByCode) return anyByCode;
  }

  const normName = normalizeAttendanceName(employeeName);
  if (normName) {
    const activeByName = users.find(
      (u) => !u.isExEmployee && normalizeAttendanceName(u.name ?? "") === normName
    );
    if (activeByName) return activeByName;
    const anyByName = users.find(
      (u) => normalizeAttendanceName(u.name ?? "") === normName
    );
    if (anyByName) return anyByName;
  }

  return null;
}

/**
 * Accepts flexible payloads from eTimeTrackLite Parallel Export / Webhook / Sync Agent
 * and normalizes them into structured BiometricPunchRecord objects.
 */
export function normalizeIncomingPunches(
  payload: unknown,
  defaultSource: BiometricPunchSource = "etimetracklite-parallel"
): BiometricPunchRecord[] {
  let rawItems: unknown[] = [];
  if (Array.isArray(payload)) {
    rawItems = payload;
  } else if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    if (Array.isArray(obj.punches)) rawItems = obj.punches;
    else if (Array.isArray(obj.logs)) rawItems = obj.logs;
    else if (Array.isArray(obj.records)) rawItems = obj.records;
    else if (Array.isArray(obj.data)) rawItems = obj.data;
    else rawItems = [obj];
  }

  const nowIso = new Date().toISOString();
  const normalized: BiometricPunchRecord[] = [];

  for (const item of rawItems) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;

    const rawCode =
      row.employeeCode ??
      row.EmployeeCode ??
      row.EmpCode ??
      row.empCode ??
      row.UserId ??
      row.userId ??
      row.EnrollNumber ??
      row.enrollNumber ??
      row.PIN ??
      row.pin ??
      row.emp_code ??
      "";
    const employeeCode = String(rawCode).trim();

    const rawName =
      row.employeeName ??
      row.EmployeeName ??
      row.EmpName ??
      row.Name ??
      row.name ??
      row.UserName ??
      "";
    const employeeName = String(rawName).trim();

    if (!employeeCode && !employeeName) continue;

    const rawDate =
      row.punchTimestamp ??
      row.LogDate ??
      row.logDate ??
      row.PunchDateTime ??
      row.punchDateTime ??
      row.AttTime ??
      row.attTime ??
      row.timestamp ??
      row.Timestamp ??
      row.punchDate ??
      row.PunchDate ??
      "";
    const rawTime = row.punchTime ?? row.PunchTime ?? row.LogTime ?? row.logTime ?? "";

    const parsedTs = parseBiometricTimestampIst(rawDate, rawTime);
    if (!parsedTs) continue;

    const deviceId = String(
      row.deviceId ??
        row.DeviceId ??
        row.DeviceID ??
        row.SerialNumber ??
        row.serialNumber ??
        row.SN ??
        row.sn ??
        row.TerminalID ??
        ""
    ).trim();

    const deviceName = String(
      row.deviceName ?? row.DeviceName ?? row.DeviceSName ?? row.TerminalName ?? ""
    ).trim();

    const verificationMode = resolveVerificationMode(
      row.verificationMode ?? row.VerificationMode ?? row.VerifyMode ?? row.AttType ?? row.C1
    );
    const direction = resolveDirection(row.direction ?? row.Direction ?? row.InOutMode ?? row.C2);
    const rawLogId = String(row.rawLogId ?? row.DeviceLogId ?? row.LogId ?? row.id ?? "").trim() || undefined;
    const source = (String(row.source ?? "").trim() || defaultSource) as BiometricPunchSource;

    const dedupKey = buildPunchDedupKey({
      employeeCode,
      employeeName,
      punchDate: parsedTs.punchDate,
      punchTime: parsedTs.punchTime,
      deviceId,
    });

    normalized.push({
      dedupKey,
      employeeCode: employeeCode || "—",
      employeeName: employeeName || `Emp ${employeeCode}`,
      punchDate: parsedTs.punchDate,
      punchTime: parsedTs.punchTime,
      punchTimestamp: parsedTs.punchTimestamp,
      verificationMode,
      direction,
      ...(deviceId ? { deviceId } : {}),
      ...(deviceName ? { deviceName } : {}),
      ...(rawLogId ? { rawLogId } : {}),
      source,
      receivedAt: nowIso,
    });
  }

  return normalized;
}

export function getPunchIdentityKey(p: Pick<BiometricPunchRecord, "employeeCode" | "employeeName" | "userId">): string {
  if (p.userId) return `uid:${p.userId}`;
  const normCode = normalizeBiometricCode(p.employeeCode);
  if (normCode) return `code:${normCode}`;
  return `name:${normalizeAttendanceName(p.employeeName)}`;
}

/**
 * Core First-Face Rule:
 * Sorts all punches for a day chronologically per employee, annotating:
 * - scanOrder: 1, 2, 3...
 * - isFirstInForDay: true ONLY for scan #1 (earliest punch of the day)
 * - countedForAttendance: true ONLY for scan #1; subsequent scans remain visible in logs only!
 */
export function annotateDayPunchesFirstFaceOnly(
  punches: BiometricPunchRecord[]
): BiometricPunchRecord[] {
  const groups = new Map<string, BiometricPunchRecord[]>();
  for (const p of punches) {
    const key = `${p.punchDate}|${getPunchIdentityKey(p)}`;
    const list = groups.get(key) ?? [];
    list.push({ ...p });
    groups.set(key, list);
  }

  const annotated: BiometricPunchRecord[] = [];
  for (const group of groups.values()) {
    group.sort((a, b) => a.punchTime.localeCompare(b.punchTime));
    group.forEach((p, idx) => {
      annotated.push({
        ...p,
        scanOrder: idx + 1,
        isFirstInForDay: idx === 0,
        countedForAttendance: idx === 0,
      });
    });
  }

  annotated.sort((a, b) => b.punchTimestamp.localeCompare(a.punchTimestamp));
  return annotated;
}

/**
 * Builds the end-of-day Daily Attendance Summary per (employee, date)
 * showing 1st In (attendance-counted), Last Scan, and all scan times.
 */
export function buildDailyBiometricSummaries(
  punches: BiometricPunchRecord[]
): BiometricDailySummaryRow[] {
  const annotated = annotateDayPunchesFirstFaceOnly(punches);
  const groups = new Map<string, BiometricPunchRecord[]>();

  for (const p of annotated) {
    const key = `${p.punchDate}|${getPunchIdentityKey(p)}`;
    const list = groups.get(key) ?? [];
    list.push(p);
    groups.set(key, list);
  }

  const rows: BiometricDailySummaryRow[] = [];
  for (const list of groups.values()) {
    const asc = [...list].sort((a, b) => a.punchTime.localeCompare(b.punchTime));
    const first = asc[0];
    const last = asc[asc.length - 1];
    rows.push({
      employeeCode: first.employeeCode,
      employeeName: first.employeeName,
      ...(first.userId ? { userId: first.userId } : {}),
      punchDate: first.punchDate,
      monthLabel: monthLabelFromDate(first.punchDate),
      firstInTime: first.punchTime,
      lastScanTime: last.punchTime,
      totalScans: asc.length,
      allScanTimes: asc.map((p) => p.punchTime),
      verificationMode: first.verificationMode,
      ...(first.deviceId ? { deviceId: first.deviceId } : {}),
      attendanceStatus: "present",
    });
  }

  rows.sort((a, b) => {
    const dateCmp = b.punchDate.localeCompare(a.punchDate);
    if (dateCmp !== 0) return dateCmp;
    return a.employeeName.localeCompare(b.employeeName);
  });

  return rows;
}

/**
 * Applies ONLY the 1st face scan of each day to a month's AttendanceRecord[]
 * and recomputes monthly present / absent / leaves totals cleanly.
 * Subsequent face scans on the same day never double-count or overwrite the 1st-in time.
 */
export function applyBiometricFirstInToMonthRecords(params: {
  monthLabel: string;
  existingRecords: AttendanceRecord[];
  dayPunches: BiometricPunchRecord[];
  bankHolidays?: string[];
  companyHolidays?: string[];
  defaultLeaveBalance?: number;
}): { records: AttendanceRecord[]; daysMarked: number } {
  const {
    monthLabel,
    existingRecords,
    dayPunches,
    bankHolidays = [],
    companyHolidays = [],
    defaultLeaveBalance = 22,
  } = params;

  const summaries = buildDailyBiometricSummaries(dayPunches).filter(
    (s) => s.monthLabel === monthLabel
  );

  const records = existingRecords.map((r) => ({
    ...r,
    daily: Array.isArray(r.daily) ? [...r.daily] : [],
  }));

  let daysMarked = 0;

  for (const summary of summaries) {
    const normCode = normalizeBiometricCode(summary.employeeCode);
    const normName = normalizeAttendanceName(summary.employeeName);

    let record = records.find((r) => {
      const rCode = normalizeBiometricCode(r.employeeCode);
      if (normCode && rCode && normCode === rCode) return true;
      return Boolean(normName && normalizeAttendanceName(r.employeeName) === normName);
    });

    if (!record) {
      record = {
        employeeCode: summary.employeeCode || "—",
        employeeName: summary.employeeName,
        present: 0,
        absent: 0,
        leaves: 0,
        balance: defaultLeaveBalance,
        daily: [],
      };
      records.push(record);
    }

    const daily: AttendanceDayEntry[] = Array.isArray(record.daily) ? [...record.daily] : [];
    const byDate = new Map(daily.map((d) => [d.date, d]));
    const existingEntry = byDate.get(summary.punchDate);

    // Do not overwrite manual Admin overrides or already-approved leave/WFH unless explicitly Absent
    if (existingEntry?.isManual) {
      continue;
    }

    const firstHhMm = summary.firstInTime.slice(0, 5);
    byDate.set(summary.punchDate, {
      ...(existingEntry ?? {}),
      date: summary.punchDate,
      time: firstHhMm,
      status: "present",
    });

    record.daily = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
    daysMarked += 1;
  }

  const finalRecords = records.map((r) => {
    if (Array.isArray(r.daily) && r.daily.length > 0) {
      const counts = computeCountsFromDaily({
        daily: r.daily,
        monthLabel,
        bankHolidays,
        companyHolidays,
      });
      return {
        ...r,
        present: counts.present,
        absent: counts.absent,
        leaves: counts.leaves,
      };
    }
    return r;
  });

  return { records: finalRecords, daysMarked };
}

/**
 * Parses standard eSSL / ZKTeco ADMS HTTP Push (`POST /iclock/cdata?table=ATTLOG&SN=...`)
 * tab-separated attendance lines:
 *   Format A (standard ATTLOG): PIN\tYYYY-MM-DD HH:mm:ss\tStatus\tVerify\tWorkCode\tReserved1\tReserved2
 *   Format B (key=value lines): PIN=32\tTIME=2026-12-04 13:38:05\tSTATUS=0\tVERIFY=15
 */
export function parseEsslAdmsAttLog(
  rawBody: string,
  serialNumber = ""
): BiometricPunchRecord[] {
  const sn = String(serialNumber ?? "").trim();
  const lines = String(rawBody ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const items: Array<Record<string, string>> = [];
  for (const line of lines) {
    // Skip ADMS protocol headers/footers like OPLOG / BIODATA / ATTPHOTO
    if (/^(?:OPLOG|USER|FP|FACE|BIODATA|USERPIC|ATTPHOTO)\b/i.test(line)) {
      continue;
    }

    const parts = line.split("\t");
    if (parts.some((p) => p.includes("="))) {
      const kv: Record<string, string> = {};
      for (const part of parts) {
        const eqIdx = part.indexOf("=");
        if (eqIdx > 0) {
          kv[part.slice(0, eqIdx).trim().toUpperCase()] = part.slice(eqIdx + 1).trim();
        }
      }
      const pin = kv.PIN || kv.USERID || kv.EMPCODE || "";
      const timeStr = kv.TIME || kv.DATETIME || kv.LOGDATE || "";
      if (pin && timeStr) {
        items.push({
          employeeCode: pin,
          logDate: timeStr,
          direction: kv.STATUS || kv.STATE || "auto",
          verificationMode: kv.VERIFY || kv.VERIFYMODE || "15",
          deviceId: sn,
          source: "essl-webhook",
        });
      }
      continue;
    }

    if (parts.length >= 2) {
      const pin = parts[0].trim();
      const timeStr = parts[1].trim();
      if (!pin || !timeStr) continue;
      items.push({
        employeeCode: pin,
        logDate: timeStr,
        direction: (parts[2] ?? "auto").trim(),
        verificationMode: (parts[3] ?? "15").trim() || "15",
        deviceId: sn,
        source: "essl-webhook",
      });
    }
  }

  return normalizeIncomingPunches(items, "essl-webhook");
}

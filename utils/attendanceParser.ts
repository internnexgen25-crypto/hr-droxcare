import * as XLSX from "xlsx";
import { AttendanceDayEntry, AttendanceRecord, MonthlyAttendanceData } from "@/types/attendance";
import { isPredefinedBankHoliday } from "@/lib/bankHolidays";
import {
  AttendanceUserCandidate,
  computeCountsFromDaily,
  isValidAttendanceEmployeeRow,
  matchAttendanceRecordToUser,
  normalizeAttendanceName,
  normalizeEmployeeCodeKey,
  resolveCanonicalDisplayName,
} from "@/lib/attendanceCount";
import { annotateDailyWithFlags, computeAttendanceFlagSummary } from "@/lib/attendanceFlags";

// The parser dynamically locates summary columns by reading the header row (row index 9).
// This makes it robust against months with different day counts (28 / 29 / 30 / 31 days).
//
// Fixed columns (always the same regardless of month length):
// Col 2  = Employee Code
// Col 4  = Employee Name
//
// Dynamic columns (located by header label in row 9):
// "P"  or "Present"  → present days
// "A"  or "Absent"   → absent days
// "L"  or "Leave"    → leaves taken
// "Balance"          → leave balance

/** Converts "Jan 01 2026 To Jan 31 2026" → "Jan 2026" */
function extractMonthLabel(rawRange: string): string {
  const match = rawRange.match(/([A-Za-z]+)\s+\d+\s+(\d{4})/);
  if (match) return `${match[1]} ${match[2]}`;
  return rawRange.trim() || "Unknown";
}

function findRawRange(rows: any[][]): string {
  for (let i = 0; i < Math.min(rows.length, 12); i++) {
    const row = rows[i] ?? [];
    for (const cell of row) {
      const value = String(cell ?? "").trim();
      if (value && /\bto\b/i.test(value) && /\d{4}/.test(value)) {
        return value;
      }
    }
  }
  return "";
}

function monthNameToIndex(monthName: string): number {
  const normalized = monthName.trim().toLowerCase();
  const months = [
    "jan", "feb", "mar", "apr", "may", "jun",
    "jul", "aug", "sep", "oct", "nov", "dec",
  ];
  return months.indexOf(normalized.slice(0, 3));
}

function extractMonthInfo(rawRange: string, monthLabel: string): { year: number; monthIndex: number } | null {
  const rangeMatch = rawRange.match(/([A-Za-z]+)\s+\d+\s+(\d{4})/);
  if (rangeMatch) {
    const monthIndex = monthNameToIndex(rangeMatch[1]);
    const year = Number(rangeMatch[2]);
    if (monthIndex >= 0 && Number.isFinite(year)) return { year, monthIndex };
  }
  const parsed = new Date(`01 ${monthLabel}`);
  if (!Number.isNaN(parsed.getTime())) {
    return { year: parsed.getFullYear(), monthIndex: parsed.getMonth() };
  }
  return null;
}

function formatDateKey(year: number, monthIndex: number, day: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function normalizeTimeValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number" && Number.isFinite(value)) {
    const formatted = XLSX.SSF.format("hh:mm", value);
    if (typeof formatted === "string" && formatted.trim() !== "") return formatted.trim();
  }
  return String(value).trim();
}

function parseDayFromHeader(cell: unknown, targetMonthIndex: number | null): number | null {
  if (cell === null || cell === undefined) return null;
  if (typeof cell === "number" && Number.isFinite(cell)) {
    const day = Math.trunc(cell);
    if (day >= 1 && day <= 31) return day;
    return null;
  }
  const raw = String(cell).trim();
  if (!raw) return null;
  const dayMonthMatch = raw.match(/^(\d{1,2})\s*[-\/]\s*([A-Za-z]{3,})/);
  if (dayMonthMatch) {
    const day = Number(dayMonthMatch[1]);
    const monthIndex = monthNameToIndex(dayMonthMatch[2]);
    if (day >= 1 && day <= 31) {
      if (targetMonthIndex === null || monthIndex === targetMonthIndex) return day;
    }
  }
  const simpleMatch = raw.match(/^(0?[1-9]|[12]\d|3[01])$/);
  if (simpleMatch) return Number(simpleMatch[0]);
  if (raw.includes("/") || raw.includes("-")) {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
      if (targetMonthIndex === null || parsed.getMonth() === targetMonthIndex) {
        return parsed.getDate();
      }
    }
  }
  if (targetMonthIndex !== null) {
    const monthNames = [
      "jan", "feb", "mar", "apr", "may", "jun",
      "jul", "aug", "sep", "oct", "nov", "dec",
    ];
    const monthToken = monthNames[targetMonthIndex];
    if (raw.toLowerCase().includes(monthToken)) {
      const dayMatch = raw.match(/\b(0?[1-9]|[12]\d|3[01])\b/);
      if (dayMatch) return Number(dayMatch[0]);
    }
  }
  return null;
}

function looksLikeEmployeeRow(row: any[], empCodeCol: number, empNameCol: number): boolean {
  const code = String(row[empCodeCol] ?? "").trim();
  const name = String(row[empNameCol] ?? "").trim();
  if (!code || !name) return false;
  const lowerCode = code.toLowerCase();
  if (lowerCode.includes("emp") || lowerCode.includes("code")) return false;
  return true;
}

function findDataStartIndex(rows: any[][], startIndex: number, empCodeCol: number, empNameCol: number): number {
  for (let i = startIndex; i < Math.min(rows.length, startIndex + 12); i++) {
    if (looksLikeEmployeeRow(rows[i] ?? [], empCodeCol, empNameCol)) return i;
  }
  return startIndex;
}

function buildDayColumns(headerRow: any[], targetMonthIndex: number | null): Array<{ day: number; col: number }> {
  const columns: Array<{ day: number; col: number }> = [];
  for (let i = 0; i < headerRow.length; i++) {
    const day = parseDayFromHeader(headerRow[i], targetMonthIndex);
    if (day !== null) columns.push({ day, col: i });
  }
  columns.sort((a, b) => a.day - b.day || a.col - b.col);
  const seen = new Set<number>();
  return columns.filter((c) => {
    if (seen.has(c.day)) return false;
    seen.add(c.day);
    return true;
  });
}

/** Find the first column index whose header matches any of the given labels (case-insensitive). */
function findCol(headerRow: any[], ...labels: string[]): number {
  const lower = labels.map((l) => l.toLowerCase().trim());
  for (let i = 0; i < headerRow.length; i++) {
    const cell = String(headerRow[i] ?? "").toLowerCase().trim();
    if (lower.includes(cell)) return i;
  }
  return -1;
}

function scoreHeaderRow(row: any[]): number {
  const labels = ["emp. code", "emp code", "name", "p", "present", "a", "absent", "l", "leave", "balance"];
  const lowerRow = row.map((cell) => String(cell ?? "").toLowerCase().trim());
  return labels.reduce((score, label) => (lowerRow.includes(label) ? score + 1 : score), 0);
}

function findHeaderRowIndex(rows: any[][], maxScan = 20): number {
  let bestIndex = 9;
  let bestScore = -1;
  for (let i = 0; i < Math.min(rows.length, maxScan); i++) {
    const score = scoreHeaderRow(rows[i] ?? []);
    if (score > bestScore) {
      bestScore = score;
      bestIndex = i;
    }
  }
  return bestIndex;
}

function findDateRowIndex(rows: any[][], startIndex: number, monthIndex: number | null): number {
  let bestIndex = startIndex + 1;
  let bestCount = -1;
  for (let i = startIndex + 1; i < Math.min(rows.length, startIndex + 7); i++) {
    const count = buildDayColumns(rows[i] ?? [], monthIndex).length;
    if (count > bestCount) {
      bestCount = count;
      bestIndex = i;
    }
  }
  return bestIndex;
}

export function parseAttendanceFile(
  file: File,
  options?: {
    bankHolidays?: string[];
    companyHolidays?: string[];
    approvedLeaves?: Array<{ employeeName: string; fromDate: string; toDate: string }>;
    approvedWfhs?: Array<{ employeeName: string; fromDate: string; toDate: string }>;
    manualOverrides?: Array<{ monthLabel: string; employeeName: string; daily: AttendanceDayEntry[] }>;
    knownUsers?: AttendanceUserCandidate[];
  }
): Promise<Omit<MonthlyAttendanceData, "fileName">> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = (event) => {
      try {
        const data = event.target?.result;
        const workbook = XLSX.read(data, { type: "binary" });

        const sheetName = workbook.SheetNames[0];
        const sheet = workbook.Sheets[sheetName];

        // header:1 → every row is a raw array, column access by index
        // Row index 2  = date range row  (Excel row 3)
        // Row index 9  = column header row (Excel row 10)
        // Row index 10 = employee data start (Excel row 11)
        const allRows: any[][] = XLSX.utils.sheet_to_json(sheet, {
          header: 1,
          defval: "",
        });

        // Extract the date range from the first matching row
        const rawRange = findRawRange(allRows);
        const monthLabel = extractMonthLabel(rawRange);
        const monthInfo = extractMonthInfo(rawRange, monthLabel);

        // Dynamically resolve summary column indices from the header row
        const headerRowIndex = findHeaderRowIndex(allRows);
        const headerRow = allRows[headerRowIndex] ?? [];
        const dateRowIndex = findDateRowIndex(allRows, headerRowIndex, monthInfo?.monthIndex ?? null);
        const dateRow = allRows[dateRowIndex] ?? [];

        const colEmpCode = findCol(headerRow, "emp. code", "emp code", "empcode", "code");
        const colEmpName = findCol(headerRow, "name", "emp name", "employee name");
        const empCodeCol = colEmpCode !== -1 ? colEmpCode : 2;
        const empNameCol = colEmpName !== -1 ? colEmpName : 4;
        const colPresent  = findCol(headerRow, "p", "present");
        const colAbsent   = findCol(headerRow, "a", "absent");
        const colLeaves   = findCol(headerRow, "l", "leave", "leaves");
        const colBalance  = findCol(headerRow, "balance");
        // Fallback to hardcoded offsets (31-day month) if header detection fails
        const pCol  = colPresent  !== -1 ? colPresent  : 39;
        const aCol  = colAbsent   !== -1 ? colAbsent   : 41;
        const lCol  = colLeaves   !== -1 ? colLeaves   : 42;
        const bCol  = colBalance  !== -1 ? colBalance  : 44;

        const fallbackHeaderRow = allRows[headerRowIndex - 1] ?? [];
        const dayColumnsFromDates = buildDayColumns(dateRow, monthInfo?.monthIndex ?? null);
        const dayColumnsFromHeader = buildDayColumns(headerRow, monthInfo?.monthIndex ?? null);
        const dayColumnsFromFallback = buildDayColumns(fallbackHeaderRow, monthInfo?.monthIndex ?? null);
        const resolvedDayColumns = dayColumnsFromHeader.length >= dayColumnsFromDates.length
          ? dayColumnsFromHeader.length > 0
            ? dayColumnsFromHeader
            : dayColumnsFromFallback
          : dayColumnsFromDates;

        const headerHasDays = dayColumnsFromHeader.length > 0;
        const rawStartIndex = headerHasDays ? headerRowIndex + 1 : dateRowIndex + 1;
        const dataStartIndex = findDataStartIndex(allRows, rawStartIndex, empCodeCol, empNameCol);
        const dataRows = allRows.slice(dataStartIndex);
        const bankHolidays = new Set(options?.bankHolidays ?? []);
        const companyHolidays = new Set(options?.companyHolidays ?? []);
        const approvedLeaves = options?.approvedLeaves ?? [];
        const approvedWfhs = options?.approvedWfhs ?? [];
        const manualOverrides = options?.manualOverrides ?? [];
        const knownUsers = options?.knownUsers ?? [];
        const daysInMonth = monthInfo
          ? new Date(monthInfo.year, monthInfo.monthIndex + 1, 0).getDate()
          : 31;

        const records: AttendanceRecord[] = dataRows
          .map((row) => {
            if (row[empCodeCol] === "" || row[empCodeCol] === null || row[empCodeCol] === undefined) {
              return null;
            }
            const rawCode = String(row[empCodeCol]).trim();
            const rawName = String(row[empNameCol] ?? "").trim();
            const matchedUser =
              knownUsers.length > 0
                ? matchAttendanceRecordToUser({ employeeCode: rawCode, employeeName: rawName }, knownUsers)
                : null;
            if (!matchedUser && !isValidAttendanceEmployeeRow({ employeeCode: rawCode, employeeName: rawName })) {
              return null;
            }
            const employeeCode =
              (matchedUser
                ? normalizeEmployeeCodeKey(matchedUser.employeeCode ?? matchedUser.empCode)
                : "") || rawCode;
            const employeeName = matchedUser
              ? resolveCanonicalDisplayName(String(matchedUser.name || rawName))
              : resolveCanonicalDisplayName(rawName);
            return { row, employeeCode, employeeName, rawName };
          })
          .filter((item): item is { row: any[]; employeeCode: string; employeeName: string; rawName: string } => item !== null)
          .map(({ row, employeeCode, employeeName, rawName }) => {
            const normalizedEmpName = normalizeAttendanceName(employeeName);
            const normalizedRawName = normalizeAttendanceName(rawName);

            const manualRecord = manualOverrides.find((m) => {
              const mNorm = normalizeAttendanceName(m.employeeName);
              return (
                m.monthLabel === monthLabel &&
                (mNorm === normalizedEmpName || (normalizedRawName && mNorm === normalizedRawName))
              );
            });

            const daily: AttendanceDayEntry[] = [];

            if (monthInfo && resolvedDayColumns.length > 0) {
              for (const { day, col } of resolvedDayColumns) {
                if (day > daysInMonth) continue;
                const dateStr = formatDateKey(monthInfo.year, monthInfo.monthIndex, day);

                // 0. Priority: Manual Admin Overrides
                const manualDay = manualRecord?.daily.find((d) => d.date === dateStr && d.isManual);
                if (manualDay) {
                  daily.push({ ...manualDay });
                  continue;
                }

                // 1. Priority: Approved Leave/WFH from system
                const isApprovedLeave = approvedLeaves.some(
                  (l) =>
                    normalizeAttendanceName(l.employeeName) === normalizedEmpName &&
                    dateStr >= l.fromDate &&
                    dateStr <= l.toDate
                );
                const isApprovedWfh = approvedWfhs.some(
                  (w) =>
                    normalizeAttendanceName(w.employeeName) === normalizedEmpName &&
                    dateStr >= w.fromDate &&
                    dateStr <= w.toDate
                );

                if (isApprovedLeave) {
                  daily.push({ date: dateStr, time: "", status: "leave" });
                  continue;
                }
                if (isApprovedWfh) {
                  daily.push({ date: dateStr, time: "WFH", status: "wfh" });
                  continue;
                }

                // 2. Holidays
                const isHoliday =
                  isPredefinedBankHoliday(dateStr) ||
                  bankHolidays.has(dateStr) ||
                  companyHolidays.has(dateStr);

                if (isHoliday) {
                  daily.push({ date: dateStr, time: "", status: "holiday" });
                  continue;
                }

                // 3. Raw Excel status (handle explicit tokens + punch times)
                const timeValue = normalizeTimeValue(row[col]);
                const normalizedTime = timeValue.replace(/\s+/g, " ").trim();
                const upperToken = normalizedTime.toUpperCase();
                const isBlank =
                  normalizedTime === "" ||
                  normalizedTime === "-" ||
                  normalizedTime === "—" ||
                  upperToken === "A" ||
                  upperToken === "AB" ||
                  upperToken === "ABSENT";

                if (isBlank) {
                  daily.push({ date: dateStr, time: "", status: "absent" });
                } else if (upperToken === "L" || upperToken === "LV" || upperToken === "LEAVE") {
                  daily.push({ date: dateStr, time: "", status: "leave" });
                } else if (upperToken === "HD" || upperToken === "HALF" || upperToken === "HALFDAY" || upperToken === "HALF DAY") {
                  daily.push({ date: dateStr, time: normalizedTime, status: "halfday" });
                } else if (upperToken === "WFH") {
                  daily.push({ date: dateStr, time: "WFH", status: "wfh" });
                } else if (upperToken === "WO" || upperToken === "W/O" || upperToken === "OFF" || upperToken === "H" || upperToken === "HOLIDAY") {
                  daily.push({ date: dateStr, time: "", status: "holiday" });
                } else {
                  daily.push({ date: dateStr, time: normalizedTime, status: "present" });
                }
              }
            }

            const presentTally = Number(row[pCol] || 0);
            const absentTally = Number(row[aCol] || 0);
            const leaveTally = Number(row[lCol] || 0);

            const useCalculatedTotals = daily.length > 0;
            const computed = useCalculatedTotals
              ? computeCountsFromDaily({
                  daily,
                  monthLabel,
                  bankHolidays,
                  companyHolidays,
                })
              : {
                  present: presentTally,
                  absent: absentTally,
                  leaves: leaveTally,
                };

            const annotatedDaily = daily.length > 0 ? annotateDailyWithFlags(daily) : undefined;
            const flagSummary = computeAttendanceFlagSummary({
              present: computed.present,
              absent: computed.absent,
              leaves: computed.leaves,
              daily: annotatedDaily,
            });

            return {
              employeeCode,
              employeeName,
              present: computed.present,
              absent: computed.absent,
              leaves: computed.leaves,
              balance: Number(row[bCol] || 0),
              onTimeDays: flagSummary.onTimeDays,
              lateYellowDays: flagSummary.lateYellowDays,
              lateRedDays: flagSummary.lateRedDays,
              wfhDays: flagSummary.wfhDays,
              daily: annotatedDaily,
            };
          });

        resolve({ monthLabel, rawRange, records });
      } catch (error) {
        reject(error);
      }
    };

    reader.onerror = reject;
    reader.readAsBinaryString(file);
  });
}

import crypto from "crypto";
import { getCollection, getDoc, updateDoc } from "@/lib/localdb";
import type {
  BiometricDailySummaryRow,
  BiometricPunchRecord,
  BiometricPunchSource,
  BiometricSyncConfig,
  User,
} from "@/lib/types";
import type { AttendanceRecord } from "@/types/attendance";
import {
  annotateDayPunchesFirstFaceOnly,
  applyBiometricFirstInToMonthRecords,
  buildDailyBiometricSummaries,
  getTodayIstDate,
  matchPunchToUser,
  monthLabelFromDate,
  normalizeBiometricCode,
} from "@/lib/biometricPunch";
import { normalizeAttendanceName } from "@/lib/attendanceCount";
import { savePayslipsForMonth, type PayrollAttendanceRecord, type PayrollUser } from "@/lib/payroll";

export interface BiometricDayDoc {
  id?: string;
  date: string;
  monthLabel: string;
  punches: BiometricPunchRecord[];
  updatedAt: string;
}

const DEFAULT_CONFIG: Omit<BiometricSyncConfig, "syncSecret"> = {
  enabled: true,
  parallelDbType: "msaccess",
  mdbFilePath: "C:\\Program Files (x86)\\essl\\eTimeTrackLite\\eTimeTrackLite1.mdb",
  serverName: "localhost\\SQLEXPRESS",
  databaseName: "eTimeTrackParallel",
  tableName: "ParallelLogs",
  sqlUsername: "sa",
  pollIntervalSeconds: 5,
  allowedDeviceSerials: "",
  firstInOnly: true,
  totalPunchesSynced: 0,
  knownDevices: [],
};

function generateSecret(): string {
  return `dxc_bio_${crypto.randomBytes(20).toString("hex")}`;
}

export async function getBiometricConfig(): Promise<BiometricSyncConfig> {
  const existing = await getDoc<BiometricSyncConfig>("settings", "biometric");
  const envSecret = process.env.BIOMETRIC_SYNC_SECRET?.trim();
  if (existing) {
    return {
      ...DEFAULT_CONFIG,
      ...existing,
      firstInOnly: true, // Always enforce First-Face Attendance rule
      syncSecret: envSecret || existing.syncSecret || generateSecret(),
    };
  }

  const created: BiometricSyncConfig = {
    ...DEFAULT_CONFIG,
    syncSecret: envSecret || generateSecret(),
    updatedAt: new Date().toISOString(),
  };
  await updateDoc("settings", "biometric", created);
  return created;
}

export async function saveBiometricConfig(
  patch: Partial<BiometricSyncConfig> & { regenerateSecret?: boolean }
): Promise<BiometricSyncConfig> {
  const current = await getBiometricConfig();
  const nextSecret = patch.regenerateSecret
    ? generateSecret()
    : current.syncSecret;

  const updated: BiometricSyncConfig = {
    ...current,
    enabled: typeof patch.enabled === "boolean" ? patch.enabled : current.enabled,
    parallelDbType:
      patch.parallelDbType === "mysql" ||
      patch.parallelDbType === "mssql" ||
      patch.parallelDbType === "msaccess"
        ? patch.parallelDbType
        : current.parallelDbType,
    mdbFilePath:
      typeof patch.mdbFilePath === "string" && patch.mdbFilePath.trim()
        ? patch.mdbFilePath.trim()
        : current.mdbFilePath,
    serverName:
      typeof patch.serverName === "string" && patch.serverName.trim()
        ? patch.serverName.trim()
        : current.serverName,
    databaseName:
      typeof patch.databaseName === "string" && patch.databaseName.trim()
        ? patch.databaseName.trim()
        : current.databaseName,
    tableName:
      typeof patch.tableName === "string" && patch.tableName.trim()
        ? patch.tableName.trim().replace(/[^a-zA-Z0-9_]/g, "")
        : current.tableName,
    sqlUsername:
      typeof patch.sqlUsername === "string" && patch.sqlUsername.trim()
        ? patch.sqlUsername.trim()
        : current.sqlUsername,
    pollIntervalSeconds:
      typeof patch.pollIntervalSeconds === "number" && patch.pollIntervalSeconds >= 3
        ? Math.min(3600, Math.round(patch.pollIntervalSeconds))
        : current.pollIntervalSeconds,
    allowedDeviceSerials:
      typeof patch.allowedDeviceSerials === "string"
        ? patch.allowedDeviceSerials.trim()
        : current.allowedDeviceSerials,
    firstInOnly: true,
    syncSecret: nextSecret,
    updatedAt: new Date().toISOString(),
  };

  await updateDoc("settings", "biometric", updated);
  return updated;
}

export function safeEqualSecrets(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export async function verifyBiometricApiKey(providedKey: string | null | undefined): Promise<boolean> {
  const key = String(providedKey ?? "").trim();
  if (!key) return false;
  const cfg = await getBiometricConfig();
  if (!cfg.enabled) return false;
  const envSecret = process.env.BIOMETRIC_SYNC_SECRET?.trim();
  if (envSecret && safeEqualSecrets(key, envSecret)) return true;
  return safeEqualSecrets(key, cfg.syncSecret);
}

/**
 * Ingests biometric punches from eTimeTrackLite / Webhook / Agent:
 * - Saves EVERY raw face scan into biometricPunchDays/{YYYY-MM-DD} (deduplicated)
 * - Annotates scanOrder (1, 2, 3...) & countedForAttendance (true ONLY for 1st face scan)
 * - Marks ONLY 1st face scan per day as "present" in monthlyAttendance & recalculates payslips
 */
export async function ingestBiometricPunches(params: {
  punches: BiometricPunchRecord[];
  source?: BiometricPunchSource;
}): Promise<{
  inserted: number;
  duplicatesSkipped: number;
  totalProcessed: number;
  affectedDates: string[];
  affectedMonths: string[];
  latestPunches: BiometricPunchRecord[];
}> {
  const incoming = params.punches;
  if (incoming.length === 0) {
    return {
      inserted: 0,
      duplicatesSkipped: 0,
      totalProcessed: 0,
      affectedDates: [],
      affectedMonths: [],
      latestPunches: [],
    };
  }

  const [users, policiesDoc] = await Promise.all([
    getCollection<User>("users"),
    getDoc<{
      bankHolidays?: string[];
      companyHolidays?: string[];
      hraRate?: number;
      daRate?: number;
      allowanceRate?: number;
      pfRate?: number;
      taxRate?: number;
      annualLeaves?: number;
    }>("policies", "default"),
  ]);

  const bankHolidays = policiesDoc?.bankHolidays ?? [];
  const companyHolidays = policiesDoc?.companyHolidays ?? [];
  const defaultLeaveBalance = Number(policiesDoc?.annualLeaves ?? 22);
  const payrollConfig: Record<string, number> = {};
  if (typeof policiesDoc?.hraRate === "number") payrollConfig.hraRate = policiesDoc.hraRate;
  if (typeof policiesDoc?.daRate === "number") payrollConfig.daRate = policiesDoc.daRate;
  if (typeof policiesDoc?.allowanceRate === "number") payrollConfig.allowanceRate = policiesDoc.allowanceRate;
  if (typeof policiesDoc?.pfRate === "number") payrollConfig.pfRate = policiesDoc.pfRate;
  if (typeof policiesDoc?.taxRate === "number") payrollConfig.taxRate = policiesDoc.taxRate;

  // Group normalized incoming punches by date
  const byDate = new Map<string, BiometricPunchRecord[]>();
  for (const rawPunch of incoming) {
    const matched = matchPunchToUser(rawPunch.employeeCode, rawPunch.employeeName, users);
    const enriched: BiometricPunchRecord = {
      ...rawPunch,
      source: rawPunch.source || params.source || "etimetracklite-parallel",
      ...(matched ? { userId: matched.id, employeeName: matched.name } : {}),
      ...(matched?.employeeCode ? { employeeCode: matched.employeeCode } : {}),
    };
    const list = byDate.get(enriched.punchDate) ?? [];
    list.push(enriched);
    byDate.set(enriched.punchDate, list);
  }

  let inserted = 0;
  let duplicatesSkipped = 0;
  const affectedMonthsSet = new Set<string>();
  const dayPunchesCache = new Map<string, BiometricPunchRecord[]>();
  const devicesSeen = new Set<string>();
  let latestPunchTs = "";

  for (const [dateStr, incomingForDay] of byDate.entries()) {
    const existingDoc = await getDoc<BiometricDayDoc>("biometricPunchDays", dateStr);
    const existingPunches = Array.isArray(existingDoc?.punches) ? existingDoc.punches : [];
    const seenKeys = new Set(existingPunches.map((p) => p.dedupKey));

    const merged = [...existingPunches];
    for (const p of incomingForDay) {
      if (p.deviceId) devicesSeen.add(p.deviceId);
      if (!latestPunchTs || p.punchTimestamp > latestPunchTs) {
        latestPunchTs = p.punchTimestamp;
      }
      if (seenKeys.has(p.dedupKey)) {
        duplicatesSkipped += 1;
        continue;
      }
      seenKeys.add(p.dedupKey);
      merged.push(p);
      inserted += 1;
    }

    const annotated = annotateDayPunchesFirstFaceOnly(merged);
    const monthLabel = monthLabelFromDate(dateStr);
    if (monthLabel) affectedMonthsSet.add(monthLabel);

    await updateDoc("biometricPunchDays", dateStr, {
      date: dateStr,
      monthLabel,
      punches: annotated,
      updatedAt: new Date().toISOString(),
    });
    dayPunchesCache.set(dateStr, annotated);
  }

  // Apply ONLY 1st-In face scan of each day to monthlyAttendance + payslips
  for (const monthLabel of affectedMonthsSet) {
    const docId = monthLabel.replace(/\s+/g, "-");
    const monthDoc = await getDoc<{
      monthLabel: string;
      rawRange?: string;
      fileName?: string;
      records?: AttendanceRecord[];
    }>("monthlyAttendance", docId);

    // Collect all stored biometric punches for dates in this month
    const allMonthDayDocs = await getCollection<BiometricDayDoc>("biometricPunchDays");
    const monthPunches: BiometricPunchRecord[] = [];
    for (const d of allMonthDayDocs) {
      if (d.monthLabel === monthLabel && Array.isArray(d.punches)) {
        monthPunches.push(...d.punches);
      }
    }

    const baseRecords: AttendanceRecord[] = Array.isArray(monthDoc?.records)
      ? monthDoc.records
      : users
          .filter((u) => u.role !== "admin" && !u.isExEmployee)
          .map((u) => ({
            employeeCode: u.employeeCode || "—",
            employeeName: u.name,
            present: 0,
            absent: 0,
            leaves: 0,
            balance: u.totalLeaves ?? defaultLeaveBalance,
            daily: [],
          }));

    const { records: updatedRecords } = applyBiometricFirstInToMonthRecords({
      monthLabel,
      existingRecords: baseRecords,
      dayPunches: monthPunches,
      bankHolidays,
      companyHolidays,
      defaultLeaveBalance,
    });

    await updateDoc("monthlyAttendance", docId, {
      monthLabel,
      rawRange: monthDoc?.rawRange || `${monthLabel} (eSSL Biometric Auto-Sync)`,
      fileName: monthDoc?.fileName || "etimetracklite-parallel-sync",
      records: updatedRecords,
    });

    await savePayslipsForMonth(
      monthLabel,
      updatedRecords as unknown as PayrollAttendanceRecord[],
      users as unknown as PayrollUser[],
      payrollConfig
    );
  }

  // Update sync telemetry
  const cfg = await getBiometricConfig();
  const mergedDevices = Array.from(new Set([...(cfg.knownDevices ?? []), ...devicesSeen])).slice(0, 25);
  await updateDoc("settings", "biometric", {
    lastSyncAt: new Date().toISOString(),
    ...(latestPunchTs ? { lastPunchAt: latestPunchTs } : {}),
    totalPunchesSynced: (cfg.totalPunchesSynced ?? 0) + inserted,
    knownDevices: mergedDevices,
    updatedAt: new Date().toISOString(),
  });

  const latestPunches: BiometricPunchRecord[] = [];
  for (const list of dayPunchesCache.values()) {
    latestPunches.push(...list);
  }
  latestPunches.sort((a, b) => b.punchTimestamp.localeCompare(a.punchTimestamp));

  return {
    inserted,
    duplicatesSkipped,
    totalProcessed: incoming.length,
    affectedDates: Array.from(byDate.keys()).sort(),
    affectedMonths: Array.from(affectedMonthsSet),
    latestPunches: latestPunches.slice(0, 50),
  };
}

export function punchBelongsToUser(
  punch: Pick<BiometricPunchRecord, "userId" | "employeeCode" | "employeeName">,
  user: { id?: string; employeeCode?: string; name?: string }
): boolean {
  if (user.id && punch.userId && punch.userId === user.id) return true;
  const userCode = normalizeBiometricCode(user.employeeCode);
  const punchCode = normalizeBiometricCode(punch.employeeCode);
  if (userCode && punchCode && userCode === punchCode) return true;
  const userName = normalizeAttendanceName(user.name ?? "");
  const punchName = normalizeAttendanceName(punch.employeeName ?? "");
  if (userName && punchName && userName === punchName) return true;
  return false;
}

/**
 * Re-reads biometric punch logs for a target date (default: today IST) or monthLabel
 * and returns both all raw scans AND the end-of-day First-Face Daily Attendance Summary.
 * When `onlyForUser` is provided, results are strictly scoped to that single employee.
 */
export async function queryBiometricLogsAndSummaries(params: {
  date?: string;
  monthLabel?: string;
  search?: string;
  onlyForUser?: { id?: string; employeeCode?: string; name?: string };
}): Promise<{
  rawPunches: BiometricPunchRecord[];
  dailySummary: BiometricDailySummaryRow[];
  todayDate: string;
  todayScansCount: number;
  todayPresentEmployees: number;
}> {
  const todayDate = getTodayIstDate();
  const targetDate = params.date?.trim();
  const targetMonth = params.monthLabel?.trim();
  const query = normalizeAttendanceName(params.search ?? "");
  const onlyUser = params.onlyForUser;

  let allPunches: BiometricPunchRecord[] = [];

  if (targetDate) {
    const doc = await getDoc<BiometricDayDoc>("biometricPunchDays", targetDate);
    allPunches = Array.isArray(doc?.punches) ? doc.punches : [];
  } else {
    const docs = await getCollection<BiometricDayDoc>("biometricPunchDays");
    for (const d of docs) {
      if (targetMonth && d.monthLabel !== targetMonth) continue;
      if (Array.isArray(d.punches)) allPunches.push(...d.punches);
    }
  }

  if (onlyUser) {
    allPunches = allPunches.filter((p) => punchBelongsToUser(p, onlyUser));
  }

  let annotated = annotateDayPunchesFirstFaceOnly(allPunches);
  let summaries = buildDailyBiometricSummaries(annotated);

  if (query) {
    annotated = annotated.filter((p) => {
      const code = normalizeBiometricCode(p.employeeCode).toLowerCase();
      const name = normalizeAttendanceName(p.employeeName);
      const dev = String(p.deviceId ?? "").toLowerCase();
      return name.includes(query) || code.includes(query) || dev.includes(query) || p.punchDate.includes(query);
    });
    summaries = summaries.filter((s) => {
      const code = normalizeBiometricCode(s.employeeCode).toLowerCase();
      const name = normalizeAttendanceName(s.employeeName);
      return name.includes(query) || code.includes(query) || s.punchDate.includes(query);
    });
  }

  const todayDoc =
    targetDate === todayDate
      ? null
      : await getDoc<BiometricDayDoc>("biometricPunchDays", todayDate);
  let todayList =
    targetDate === todayDate
      ? allPunches
      : Array.isArray(todayDoc?.punches)
        ? todayDoc.punches
        : [];
  if (onlyUser && targetDate !== todayDate) {
    todayList = todayList.filter((p) => punchBelongsToUser(p, onlyUser));
  }
  const todaySummaries = buildDailyBiometricSummaries(todayList);

  return {
    rawPunches: annotated,
    dailySummary: summaries,
    todayDate,
    todayScansCount: todayList.length,
    todayPresentEmployees: todaySummaries.length,
  };
}

export function buildParallelDbSqlScript(
  dbType: "mssql" | "mysql",
  cfg: BiometricSyncConfig
): string {
  const dbName = cfg.databaseName || "eTimeTrackParallel";
  const tableName = cfg.tableName || "ParallelLogs";

  if (dbType === "mysql") {
    return `-- =====================================================================
-- eSSL eTimeTrackLite Parallel Database Export Setup (MySQL)
-- Run this script once in MySQL Workbench / CLI, then enter these values
-- inside eTimeTrackLite -> Utilities / Admin -> Parallel Database Export
-- =====================================================================

CREATE DATABASE IF NOT EXISTS \`${dbName}\`;
USE \`${dbName}\`;

CREATE TABLE IF NOT EXISTS \`${tableName}\` (
  \`DeviceLogId\` BIGINT NOT NULL AUTO_INCREMENT,
  \`EmployeeCode\` VARCHAR(64) NOT NULL,
  \`EmployeeName\` VARCHAR(150) NULL,
  \`LogDate\` DATETIME NOT NULL,
  \`DeviceId\` VARCHAR(64) NULL,
  \`DeviceSName\` VARCHAR(100) NULL,
  \`Direction\` VARCHAR(20) NULL,
  \`VerificationMode\` VARCHAR(32) NULL,
  \`C1\` VARCHAR(32) NULL,
  \`SyncedToPortal\` TINYINT(1) NOT NULL DEFAULT 0,
  \`CreatedAt\` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`DeviceLogId\`),
  INDEX \`idx_logdate\` (\`LogDate\`),
  INDEX \`idx_emp_date\` (\`EmployeeCode\`, \`LogDate\`)
);
`;
  }

  return `-- =====================================================================
-- eSSL eTimeTrackLite Parallel Database Export Setup (MS SQL Server)
-- Run this script once in SQL Server Management Studio (SSMS), then enter
-- these exact values in eTimeTrackLite -> Parallel Database Export
-- =====================================================================

IF DB_ID(N'${dbName}') IS NULL
BEGIN
  CREATE DATABASE [${dbName}];
END
GO

USE [${dbName}];
GO

IF OBJECT_ID(N'dbo.${tableName}', N'U') IS NULL
BEGIN
  CREATE TABLE [dbo].[${tableName}] (
    [DeviceLogId] BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    [EmployeeCode] NVARCHAR(64) NOT NULL,
    [EmployeeName] NVARCHAR(150) NULL,
    [LogDate] DATETIME NOT NULL,
    [DeviceId] NVARCHAR(64) NULL,
    [DeviceSName] NVARCHAR(100) NULL,
    [Direction] NVARCHAR(20) NULL,
    [VerificationMode] NVARCHAR(32) NULL,
    [C1] NVARCHAR(32) NULL,
    [SyncedToPortal] BIT NOT NULL CONSTRAINT DF_${tableName}_Synced DEFAULT(0),
    [CreatedAt] DATETIME NOT NULL CONSTRAINT DF_${tableName}_Created DEFAULT(GETDATE())
  );

  CREATE INDEX [IX_${tableName}_LogDate] ON [dbo].[${tableName}] ([LogDate]);
  CREATE INDEX [IX_${tableName}_EmpCode] ON [dbo].[${tableName}] ([EmployeeCode], [LogDate]);
END
GO
`;
}

export function buildWindowsSyncAgentPs1(params: {
  portalBaseUrl: string;
  cfg: BiometricSyncConfig;
}): string {
  const { portalBaseUrl, cfg } = params;
  const endpoint = `${portalBaseUrl.replace(/\/$/, "")}/api/biometric/punch`;
  const dbName = cfg.databaseName || "eTimeTrackParallel";
  const tableName = cfg.tableName || "ParallelLogs";
  const serverName = cfg.serverName || "localhost\\SQLEXPRESS";
  const mdbPath = (cfg.mdbFilePath || "C:\\Program Files (x86)\\essl\\eTimeTrackLite\\eTimeTrackLite1.mdb").replace(/"/g, "");
  const pollSec = cfg.pollIntervalSeconds || 5;
  const sqlUser = cfg.sqlUsername || "sa";

  return `# =====================================================================
# Droxcare HRIS - eSSL eTimeTrackLite Live Sync Agent (Vercel Bridge)
# Supports:
#   1) "msaccess" - Reads eTimeTrackLite's built-in .mdb directly (NO SQL Server Express needed!)
#   2) "mssql"    - Reads MS SQL Server Parallel Export table (ParallelLogs)
#   3) "mysql"    - Reads MySQL Parallel Export table (ParallelLogs)
# Portal rule: Logs EVERY scan immediately, marks attendance ONLY on 1st face!
# =====================================================================

$ErrorActionPreference = "Stop"

# --- Configuration (auto-generated from HR Admin Portal) ---
$PortalEndpoint = "${endpoint}"
$ApiKey         = "${cfg.syncSecret}"
$DbType         = "${cfg.parallelDbType}"     # "msaccess", "mssql", or "mysql"
$MdbFilePath    = "${mdbPath}"
$SqlServer      = "${serverName}"
$DatabaseName   = "${dbName}"
$TableName      = "${tableName}"
$SqlUsername    = "${sqlUser}"
$SqlPassword    = $env:ETIMETRACK_SQL_PASSWORD
if ([string]::IsNullOrWhiteSpace($SqlPassword)) {
  $SqlPassword = "CHANGE_THIS_TO_YOUR_SQL_PASSWORD"
}
$UseWindowsAuth = $false
$PollSeconds    = ${pollSec}

# MS Access Jet OLEDB requires 32-bit PowerShell on Windows 10/11
if ($DbType -eq "msaccess" -and [IntPtr]::Size -eq 8) {
  $ps32 = Join-Path $env:WINDIR "SysWOW64\\WindowsPowerShell\\v1.0\\powershell.exe"
  if (Test-Path $ps32) {
    Write-Host "Switching to 32-bit PowerShell for built-in Windows MS Access Jet OLEDB..."
    & $ps32 -NoProfile -ExecutionPolicy Bypass -File $PSCommandPath
    exit $LASTEXITCODE
  }
}

$StateDir   = Join-Path $env:ProgramData "DroxcareBiometricSync"
$CursorFile = Join-Path $StateDir "last_log_id.txt"
$LogFile    = Join-Path $StateDir "sync.log"

if (!(Test-Path $StateDir)) { New-Item -ItemType Directory -Path $StateDir -Force | Out-Null }

function Write-SyncLog($msg) {
  $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') | $msg"
  Write-Host $line
  Add-Content -Path $LogFile -Value $line -ErrorAction SilentlyContinue
}

function Resolve-EsslMdbPath([string]$preferred) {
  if ($preferred -and (Test-Path $preferred)) { return $preferred }
  $searchRoots = @(
    "C:\\Program Files (x86)\\essl\\eTimeTrackLite",
    "C:\\Program Files\\essl\\eTimeTrackLite",
    "C:\\Program Files (x86)\\essl",
    "C:\\eTimeTrackLite",
    "C:\\essl",
    "D:\\eTimeTrackLite",
    "D:\\essl"
  )
  foreach ($dir in $searchRoots) {
    if (Test-Path $dir) {
      $found = Get-ChildItem -Path $dir -Filter "*.mdb" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($found) { return $found.FullName }
    }
  }
  return $preferred
}

function Get-RowCol($reader, [string[]]$names, [string]$fallback = "") {
  foreach ($n in $names) {
    try {
      $ord = $reader.GetOrdinal($n)
      if ($ord -ge 0 -and -not $reader.IsDBNull($ord)) {
        $v = [string]$reader.GetValue($ord)
        if (-not [string]::IsNullOrWhiteSpace($v)) { return $v.Trim() }
      }
    } catch {}
  }
  return $fallback
}

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

Write-SyncLog "Starting Droxcare eSSL Sync Agent (mode=$DbType, poll=$($PollSeconds)s) -> $PortalEndpoint"

while ($true) {
  try {
    if ($DbType -eq "msaccess") {
      $srcMdb = Resolve-EsslMdbPath $MdbFilePath
      if (!(Test-Path $srcMdb)) {
        Write-SyncLog "WAITING: Cannot find eTimeTrackLite .mdb file at '$srcMdb'. Update path in Portal Setup."
        Start-Sleep -Seconds $PollSeconds
        continue
      }

      # Safe read-only snapshot so eTimeTrackLite never gets file-locked
      $snapMdb = Join-Path $env:TEMP "droxcare_ettl_snapshot.mdb"
      Copy-Item -Path $srcMdb -Destination $snapMdb -Force

      $conn = $null
      foreach ($provider in @("Microsoft.Jet.OLEDB.4.0", "Microsoft.ACE.OLEDB.12.0")) {
        try {
          $tryConn = New-Object System.Data.OleDb.OleDbConnection("Provider=$provider;Data Source=$snapMdb;Mode=Read;")
          $tryConn.Open()
          $conn = $tryConn
          break
        } catch {}
      }
      if (-not $conn) {
        throw "Could not open '$srcMdb'. Run using 32-bit PowerShell (C:\\Windows\\SysWOW64\\WindowsPowerShell\\v1.0\\powershell.exe)."
      }

      # Read Employees code -> name lookup map if available
      $empNameMap = @{}
      try {
        $empCmd = $conn.CreateCommand()
        $empCmd.CommandText = "SELECT * FROM Employees"
        $empRdr = $empCmd.ExecuteReader()
        while ($empRdr.Read()) {
          $en = Get-RowCol $empRdr @("EmployeeName","EmpName","Name")
          $ec1 = Get-RowCol $empRdr @("EmployeeCode","EmpCode")
          $ec2 = Get-RowCol $empRdr @("EmployeeCodeInDevice","DeviceCode")
          if ($ec1 -and $en) { $empNameMap[$ec1] = $en }
          if ($ec2 -and $en) { $empNameMap[$ec2] = $en }
        }
        $empRdr.Close()
      } catch {}

      # Detect current month's DeviceLogs_<M>_<Y> table (or fallback to DeviceLogs)
      $now = Get-Date
      $mTable = "DeviceLogs_$($now.Month)_$($now.Year)"
      $tablesSchema = $conn.GetSchema("Tables")
      $tableNames = @()
      foreach ($row in $tablesSchema.Rows) { $tableNames += [string]$row["TABLE_NAME"] }
      $targetMdbTable = if ($tableNames -contains $mTable) { $mTable } elseif ($tableNames -contains "DeviceLogs") { "DeviceLogs" } else { "" }

      if ($targetMdbTable) {
        $mdbCursorFile = Join-Path $StateDir "cursor_$targetMdbTable.txt"
        $mdbLastId = 0
        if (Test-Path $mdbCursorFile) {
          $rawC = (Get-Content $mdbCursorFile -Raw -ErrorAction SilentlyContinue)
          if ($rawC) {
            $trimmedC = $rawC.Trim()
            if ($trimmedC -match '^\\d+$') { $mdbLastId = [long]$trimmedC }
          }
        }

        $cmd = $conn.CreateCommand()
        $cmd.CommandText = "SELECT TOP 200 * FROM [$targetMdbTable] WHERE DeviceLogId > $mdbLastId ORDER BY DeviceLogId ASC"
        $reader = $cmd.ExecuteReader()
        $batch = @()
        $maxId = $mdbLastId
        while ($reader.Read()) {
          $rowId = [long]$reader["DeviceLogId"]
          if ($rowId -gt $maxId) { $maxId = $rowId }
          $uid = Get-RowCol $reader @("UserId","EmployeeCode","EmpCode","EnrollNumber")
          $eName = if ($uid -and $empNameMap.ContainsKey($uid)) { $empNameMap[$uid] } else { Get-RowCol $reader @("EmployeeName","EmpName","Name") }
          $logDt = [datetime]$reader["LogDate"]
          $devId = Get-RowCol $reader @("DeviceId","SerialNumber","SN")
          $vMode = Get-RowCol $reader @("VerificationMode","VerifyMode","C1") "Face"
          $dirVal = Get-RowCol $reader @("Direction","C2") "auto"
          if ($uid) {
            $batch += @{
              rawLogId         = "$targetMdbTable-$rowId"
              employeeCode     = $uid
              employeeName     = $eName
              logDate          = $logDt.ToString("yyyy-MM-dd HH:mm:ss")
              deviceId         = $devId
              direction        = $dirVal
              verificationMode = $vMode
              source           = "etimetracklite-agent"
            }
          }
        }
        $reader.Close()

        if ($batch.Count -gt 0) {
          $payload = @{ punches = $batch } | ConvertTo-Json -Depth 5 -Compress
          $headers = @{ "Content-Type" = "application/json"; "x-api-key" = $ApiKey }
          $resp = Invoke-RestMethod -Uri $PortalEndpoint -Method Post -Headers $headers -Body $payload -TimeoutSec 30
          Set-Content -Path $mdbCursorFile -Value ([string]$maxId)
          Write-SyncLog "Synced $($batch.Count) scan(s) from $targetMdbTable -> inserted=$($resp.inserted), dup=$($resp.duplicatesSkipped)"
        }
      } else {
        Write-SyncLog "INFO: Waiting for '$mTable' table in '$srcMdb' (created on 1st device download)."
      }
      $conn.Close()
      Start-Sleep -Seconds $PollSeconds
      continue
    }

    $lastId = 0
    if (Test-Path $CursorFile) {
      $rawCursor = (Get-Content $CursorFile -Raw -ErrorAction SilentlyContinue)
      if ($rawCursor) {
        $trimmedCursor = $rawCursor.Trim()
        if ($trimmedCursor -match '^\\d+$') { $lastId = [long]$trimmedCursor }
      }
    }

    if ($DbType -eq "mssql") {
      if ($UseWindowsAuth) {
        $connStr = "Server=$SqlServer;Database=$DatabaseName;Integrated Security=True;TrustServerCertificate=True;"
      } else {
        $connStr = "Server=$SqlServer;Database=$DatabaseName;User Id=$SqlUsername;Password=$SqlPassword;TrustServerCertificate=True;"
      }

      $conn = New-Object System.Data.SqlClient.SqlConnection($connStr)
      $conn.Open()
      $cmd = $conn.CreateCommand()
      # Supports custom ParallelLogs table (DeviceLogId) or eTimeTrackLite DeviceLogs_<M>_<Y>
      $cmd.CommandText = @"
SELECT TOP 200
  DeviceLogId,
  EmployeeCode,
  ISNULL(EmployeeName, '') AS EmployeeName,
  CONVERT(varchar(19), LogDate, 120) AS LogDate,
  ISNULL(DeviceId, '') AS DeviceId,
  ISNULL(DeviceSName, '') AS DeviceSName,
  ISNULL(Direction, 'auto') AS Direction,
  ISNULL(VerificationMode, ISNULL(C1, 'Face')) AS VerificationMode
FROM [$TableName]
WHERE DeviceLogId > @lastId
ORDER BY DeviceLogId ASC
"@
      $param = $cmd.Parameters.Add("@lastId", [System.Data.SqlDbType]::BigInt)
      $param.Value = $lastId

      $reader = $cmd.ExecuteReader()
      $batch = @()
      $maxId = $lastId
      while ($reader.Read()) {
        $rowId = [long]$reader["DeviceLogId"]
        if ($rowId -gt $maxId) { $maxId = $rowId }
        $batch += @{
          rawLogId         = [string]$rowId
          employeeCode     = [string]$reader["EmployeeCode"]
          employeeName     = [string]$reader["EmployeeName"]
          logDate          = [string]$reader["LogDate"]
          deviceId         = [string]$reader["DeviceId"]
          deviceName       = [string]$reader["DeviceSName"]
          direction        = [string]$reader["Direction"]
          verificationMode = [string]$reader["VerificationMode"]
          source           = "etimetracklite-parallel"
        }
      }
      $reader.Close()
      $conn.Close()

      if ($batch.Count -gt 0) {
        $payload = @{ punches = $batch } | ConvertTo-Json -Depth 5 -Compress
        $headers = @{
          "Content-Type" = "application/json"
          "x-api-key"    = $ApiKey
        }
        $resp = Invoke-RestMethod -Uri $PortalEndpoint -Method Post -Headers $headers -Body $payload -TimeoutSec 30
        Set-Content -Path $CursorFile -Value ([string]$maxId)
        Write-SyncLog "Synced $($batch.Count) punch(es): inserted=$($resp.inserted), dup=$($resp.duplicatesSkipped), cursor=$maxId"
      }
    } else {
      $connStr = "Driver={MySQL ODBC 8.0 Unicode Driver};Server=$SqlServer;Database=$DatabaseName;User=$SqlUsername;Password=$SqlPassword;Option=3;"
      $conn = New-Object System.Data.Odbc.OdbcConnection($connStr)
      $conn.Open()
      $cmd = $conn.CreateCommand()
      $cmd.CommandText = "SELECT DeviceLogId, EmployeeCode, IFNULL(EmployeeName, '') AS EmployeeName, DATE_FORMAT(LogDate, '%Y-%m-%d %H:%i:%s') AS LogDate, IFNULL(DeviceId, '') AS DeviceId, IFNULL(DeviceSName, '') AS DeviceSName, IFNULL(Direction, 'auto') AS Direction, COALESCE(VerificationMode, C1, 'Face') AS VerificationMode FROM \`$TableName\` WHERE DeviceLogId > ? ORDER BY DeviceLogId ASC LIMIT 200"
      $param = $cmd.Parameters.Add("@lastId", [System.Data.Odbc.OdbcType]::BigInt)
      $param.Value = $lastId
      $reader = $cmd.ExecuteReader()
      $batch = @()
      $maxId = $lastId
      while ($reader.Read()) {
        $rowId = [long]$reader["DeviceLogId"]
        if ($rowId -gt $maxId) { $maxId = $rowId }
        $batch += @{
          rawLogId         = [string]$rowId
          employeeCode     = [string]$reader["EmployeeCode"]
          employeeName     = [string]$reader["EmployeeName"]
          logDate          = [string]$reader["LogDate"]
          deviceId         = [string]$reader["DeviceId"]
          deviceName       = [string]$reader["DeviceSName"]
          direction        = [string]$reader["Direction"]
          verificationMode = [string]$reader["VerificationMode"]
          source           = "etimetracklite-parallel"
        }
      }
      $reader.Close()
      $conn.Close()

      if ($batch.Count -gt 0) {
        $payload = @{ punches = $batch } | ConvertTo-Json -Depth 5 -Compress
        $headers = @{
          "Content-Type" = "application/json"
          "x-api-key"    = $ApiKey
        }
        $resp = Invoke-RestMethod -Uri $PortalEndpoint -Method Post -Headers $headers -Body $payload -TimeoutSec 30
        Set-Content -Path $CursorFile -Value ([string]$maxId)
        Write-SyncLog "Synced $($batch.Count) MySQL punch(es): inserted=$($resp.inserted), dup=$($resp.duplicatesSkipped), cursor=$maxId"
      }
    }
  } catch {
    Write-SyncLog "ERROR: $($_.Exception.Message)"
  }

  Start-Sleep -Seconds $PollSeconds
}
`;
}

export function buildWindowsBackgroundInstallerBat(params: {
  portalBaseUrl: string;
  cfg: BiometricSyncConfig;
}): string {
  const ps1Source = buildWindowsSyncAgentPs1(params);
  const b64 = Buffer.from(ps1Source, "utf8").toString("base64");
  const isMdb = params.cfg.parallelDbType === "msaccess";
  const psExe = isMdb
    ? "%SystemRoot%\\SysWOW64\\WindowsPowerShell\\v1.0\\powershell.exe"
    : "%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";

  return `@echo off
setlocal
echo ====================================================================
echo  Droxcare eSSL eTimeTrackLite Background Sync Installer
echo  Installs silent Windows Task Scheduler service (NO terminal needed!)
echo ====================================================================
echo.

net session >nul 2>&1
if %errorlevel% neq 0 (
  echo [ERROR] Please right-click this file and choose "Run as administrator".
  pause
  exit /b 1
)

set "SYNC_DIR=%ProgramData%\\DroxcareBiometricSync"
if not exist "%SYNC_DIR%" mkdir "%SYNC_DIR%"

powershell -NoProfile -Command "$b64='${b64}'; [System.IO.File]::WriteAllBytes('%SYNC_DIR%\\droxcare-essl-sync.ps1', [System.Convert]::FromBase64String($b64))"
if %errorlevel% neq 0 (
  echo [ERROR] Failed to write sync script.
  pause
  exit /b 1
)

schtasks /Create /TN "DroxcareEsslSync" /SC ONSTART /RU SYSTEM /RL HIGHEST /F /TR "${psExe} -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File \\"%SYNC_DIR%\\droxcare-essl-sync.ps1\\""
if %errorlevel% neq 0 (
  echo [ERROR] Failed to register Windows Task Scheduler job.
  pause
  exit /b 1
)

schtasks /Run /TN "DroxcareEsslSync"
echo.
echo [SUCCESS] DroxcareEsslSync is now running silently in the background!
echo You do NOT need to keep any terminal window open.
echo Logs: %SYNC_DIR%\\sync.log
pause
`;
}

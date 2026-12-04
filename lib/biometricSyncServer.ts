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
  parallelDbType: "mssql",
  serverName: "localhost\\SQLEXPRESS",
  databaseName: "eTimeTrackParallel",
  tableName: "ParallelLogs",
  sqlUsername: "sa",
  useWindowsAuth: false,
  pollIntervalSeconds: 5,
  allowedDeviceSerials: "",
  firstInOnly: true,
  totalPunchesSynced: 0,
  knownDevices: [],
};

function generateSecret(): string {
  return `dxc_bio_${crypto.randomBytes(20).toString("hex")}`;
}

export async function getBiometricConfig(forceRefresh = false): Promise<BiometricSyncConfig> {
  const existing = await getDoc<BiometricSyncConfig>("settings", "biometric", forceRefresh);
  const envSecret = process.env.BIOMETRIC_SYNC_SECRET?.trim();
  if (existing) {
    return {
      ...DEFAULT_CONFIG,
      ...existing,
      parallelDbType: existing.parallelDbType === "mysql" ? "mysql" : "mssql",
      useWindowsAuth: Boolean(existing.useWindowsAuth),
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
      patch.parallelDbType === "mysql" || patch.parallelDbType === "mssql"
        ? patch.parallelDbType
        : current.parallelDbType,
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
    useWindowsAuth:
      typeof patch.useWindowsAuth === "boolean"
        ? patch.useWindowsAuth
        : current.useWindowsAuth,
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
  const envSecret = process.env.BIOMETRIC_SYNC_SECRET?.trim();
  if (envSecret && safeEqualSecrets(key, envSecret)) return true;
  const cfg = await getBiometricConfig();
  if (cfg.enabled && safeEqualSecrets(key, cfg.syncSecret)) return true;
  // Retry once bypassing instance cache in case secret was just rotated on another Serverless instance
  const freshCfg = await getBiometricConfig(true);
  if (!freshCfg.enabled) return false;
  return safeEqualSecrets(key, freshCfg.syncSecret);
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
    const existingDoc = await getDoc<BiometricDayDoc>("biometricPunchDays", dateStr, true);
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
    }>("monthlyAttendance", docId, true);

    // Collect all stored biometric punches for dates in this month
    const allMonthDayDocs = await getCollection<BiometricDayDoc>("biometricPunchDays", undefined, true);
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
    const doc = await getDoc<BiometricDayDoc>("biometricPunchDays", targetDate, true);
    allPunches = Array.isArray(doc?.punches) ? doc.punches : [];
  } else {
    const docs = await getCollection<BiometricDayDoc>("biometricPunchDays", undefined, true);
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
      : await getDoc<BiometricDayDoc>("biometricPunchDays", todayDate, true);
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
  const dbType = cfg.parallelDbType === "mysql" ? "mysql" : "mssql";
  const dbName = (cfg.databaseName || "eTimeTrackParallel").replace(/"/g, "");
  const tableName = (cfg.tableName || "ParallelLogs").replace(/[^a-zA-Z0-9_]/g, "") || "ParallelLogs";
  const serverName = (cfg.serverName || "localhost\\SQLEXPRESS").replace(/"/g, "");
  const pollSec = cfg.pollIntervalSeconds || 5;
  const sqlUser = (cfg.sqlUsername || "sa").replace(/"/g, "");
  const winAuthLiteral = cfg.useWindowsAuth ? "$true" : "$false";

  return `# =====================================================================
# Droxcare HRIS - eSSL eTimeTrackLite Parallel DB Sync Agent
# Mode: Parallel Database Export ONLY ("mssql" or "mysql")
# Portal rule: Logs EVERY scan in real time; marks attendance on 1st face!
# =====================================================================

$ErrorActionPreference = "Stop"

# --- Configuration (auto-generated from HR Admin Portal) ---
$PortalEndpoint = "${endpoint}"
$ApiKey         = "${cfg.syncSecret}"
$DbType         = "${dbType}"     # "mssql" or "mysql"
$SqlServer      = "${serverName}"
$DatabaseName   = "${dbName}"
$TableName      = "${tableName}"
$SqlUsername    = "${sqlUser}"
$UseWindowsAuth = ${winAuthLiteral}
$PollSeconds    = ${pollSec}

$BaseDataDir = if ([System.Security.Principal.WindowsIdentity]::GetCurrent().IsSystem) { $env:ProgramData } else { $env:LOCALAPPDATA }
if ([string]::IsNullOrWhiteSpace($BaseDataDir)) { $BaseDataDir = $env:TEMP }
$StateDir     = Join-Path $BaseDataDir "DroxcareBiometricSync"
$CursorFile   = Join-Path $StateDir "last_log_id.txt"
$TsCursorFile = Join-Path $StateDir "last_log_ts.txt"
$LogFile      = Join-Path $StateDir "sync.log"
if (!(Test-Path $StateDir)) { New-Item -ItemType Directory -Path $StateDir -Force | Out-Null }

# Resolve SQL credentials cleanly from env, db.secret, or use_win_auth.flag
$SecretPaths = @(
  (Join-Path $PSScriptRoot "db.secret"),
  (Join-Path $StateDir "db.secret")
)
$WinAuthFlags = @(
  (Join-Path $PSScriptRoot "use_win_auth.flag"),
  (Join-Path $StateDir "use_win_auth.flag")
)
foreach ($wf in $WinAuthFlags) {
  if (Test-Path $wf) { $UseWindowsAuth = $true }
}

$SqlPassword = $env:ETIMETRACK_SQL_PASSWORD
if ([string]::IsNullOrWhiteSpace($SqlPassword)) {
  foreach ($sf in $SecretPaths) {
    if (Test-Path $sf) {
      $rawSec = Get-Content -Path $sf -Raw -ErrorAction SilentlyContinue
      if ($rawSec) { $SqlPassword = $rawSec.Trim(); break }
    }
  }
}

function Write-SyncLog($msg) {
  $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') | $msg"
  Write-Host $line
  Add-Content -Path $LogFile -Value $line -ErrorAction SilentlyContinue
}

function Get-RowCol($reader, [string[]]$names, [string]$fallback = "") {
  $colLookup = @{}
  for ($i = 0; $i -lt $reader.FieldCount; $i++) {
    $cname = $reader.GetName($i)
    if ($cname) { $colLookup[$cname.ToLowerInvariant()] = $i }
  }
  foreach ($n in $names) {
    $key = $n.ToLowerInvariant()
    if ($colLookup.ContainsKey($key)) {
      $ord = $colLookup[$key]
      if (-not $reader.IsDBNull($ord)) {
        $v = [string]$reader.GetValue($ord)
        if (-not [string]::IsNullOrWhiteSpace($v)) { return $v.Trim() }
      }
    }
  }
  return $fallback
}

function Get-RowDateStr($reader, [string[]]$names) {
  $colLookup = @{}
  for ($i = 0; $i -lt $reader.FieldCount; $i++) {
    $cname = $reader.GetName($i)
    if ($cname) { $colLookup[$cname.ToLowerInvariant()] = $i }
  }
  foreach ($n in $names) {
    $key = $n.ToLowerInvariant()
    if ($colLookup.ContainsKey($key)) {
      $ord = $colLookup[$key]
      if (-not $reader.IsDBNull($ord)) {
        $rawVal = $reader.GetValue($ord)
        if ($rawVal -is [datetime]) {
          return ([datetime]$rawVal).ToString("yyyy-MM-dd HH:mm:ss")
        }
        try {
          return ([datetime]::Parse([string]$rawVal)).ToString("yyyy-MM-dd HH:mm:ss")
        } catch {
          return ([string]$rawVal).Trim()
        }
      }
    }
  }
  return ""
}

function Open-ParallelConnection {
  if ($DbType -eq "mssql") {
    if ($UseWindowsAuth) {
      $connStr = "Server=$SqlServer;Database=$DatabaseName;Integrated Security=True;TrustServerCertificate=True;"
    } else {
      $connStr = "Server=$SqlServer;Database=$DatabaseName;User Id=$SqlUsername;Password=$SqlPassword;TrustServerCertificate=True;"
    }
    $c = New-Object System.Data.SqlClient.SqlConnection($connStr)
    $c.Open()
    return $c
  }

  $drivers = @(
    "MySQL ODBC 8.4 Unicode Driver",
    "MySQL ODBC 8.0 Unicode Driver",
    "MySQL ODBC 8.0 ANSI Driver",
    "MySQL ODBC 5.3 Unicode Driver"
  )
  $lastErr = $null
  foreach ($drv in $drivers) {
    try {
      $connStr = "Driver={$drv};Server=$SqlServer;Database=$DatabaseName;User=$SqlUsername;Password=$SqlPassword;Option=3;"
      $c = New-Object System.Data.Odbc.OdbcConnection($connStr)
      $c.Open()
      return $c
    } catch {
      $lastErr = $_
    }
  }
  throw $lastErr
}

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

Write-SyncLog "Starting Droxcare eSSL Parallel Sync Agent (mode=$DbType, server=$SqlServer, db=$DatabaseName, table=$TableName, poll=$($PollSeconds)s) -> $PortalEndpoint"
if (-not $UseWindowsAuth -and [string]::IsNullOrWhiteSpace($SqlPassword)) {
  Write-SyncLog "WARNING: SQL password is empty. Run install-essl-background-sync.bat or set ETIMETRACK_SQL_PASSWORD (unless Windows Auth is enabled)."
}

$loggedConnectedOnce = $false

while ($true) {
  $conn = $null
  try {
    $conn = Open-ParallelConnection

    # Inspect table columns dynamically so custom Parallel Export column names work reliably
    $schemaCmd = $conn.CreateCommand()
    $schemaCmd.CommandText = if ($DbType -eq "mssql") { "SELECT TOP 1 * FROM [$TableName]" } else { "SELECT * FROM \`$TableName\` LIMIT 1" }
    $schemaRdr = $schemaCmd.ExecuteReader()
    $actualCols = @()
    for ($i = 0; $i -lt $schemaRdr.FieldCount; $i++) {
      $actualCols += $schemaRdr.GetName($i)
    }
    $schemaRdr.Close()

    $idCol = $null
    foreach ($candidate in @("DeviceLogId", "LogId", "Id", "ID")) {
      $match = $actualCols | Where-Object { $_.Equals($candidate, [System.StringComparison]::OrdinalIgnoreCase) } | Select-Object -First 1
      if ($match) { $idCol = $match; break }
    }

    $dateCol = $null
    foreach ($candidate in @("LogDate", "PunchDateTime", "AttTime", "DateTime", "LogTime")) {
      $match = $actualCols | Where-Object { $_.Equals($candidate, [System.StringComparison]::OrdinalIgnoreCase) } | Select-Object -First 1
      if ($match) { $dateCol = $match; break }
    }

    if (-not $idCol -and -not $dateCol) {
      throw "Table '$TableName' has neither an ID column (DeviceLogId/LogId/Id) nor a LogDate column."
    }

    $lastId = 0
    if (Test-Path $CursorFile) {
      $rawCursor = Get-Content $CursorFile -Raw -ErrorAction SilentlyContinue
      if ($rawCursor -and $rawCursor.Trim() -match '^\\d+$') {
        $lastId = [long]$rawCursor.Trim()
      }
    }

    $lastTs = "2000-01-01 00:00:00"
    if (Test-Path $TsCursorFile) {
      $rawTs = Get-Content $TsCursorFile -Raw -ErrorAction SilentlyContinue
      if ($rawTs -and -not [string]::IsNullOrWhiteSpace($rawTs)) {
        $lastTs = $rawTs.Trim()
      }
    }

    $cmd = $conn.CreateCommand()
    $usedInitialDesc = $false

    if ($idCol) {
      if ($lastId -eq 0) {
        $usedInitialDesc = $true
        $cmd.CommandText = if ($DbType -eq "mssql") {
          "SELECT TOP 200 * FROM [$TableName] ORDER BY [$idCol] DESC"
        } else {
          "SELECT * FROM \`$TableName\` ORDER BY \`$idCol\` DESC LIMIT 200"
        }
      } else {
        if ($DbType -eq "mssql") {
          $cmd.CommandText = "SELECT TOP 200 * FROM [$TableName] WHERE [$idCol] > @lastId ORDER BY [$idCol] ASC"
          $p = $cmd.Parameters.Add("@lastId", [System.Data.SqlDbType]::BigInt)
          $p.Value = $lastId
        } else {
          $cmd.CommandText = "SELECT * FROM \`$TableName\` WHERE \`$idCol\` > ? ORDER BY \`$idCol\` ASC LIMIT 200"
          $p = $cmd.Parameters.Add("@lastId", [System.Data.Odbc.OdbcType]::BigInt)
          $p.Value = $lastId
        }
      }
    } else {
      if ($lastTs -eq "2000-01-01 00:00:00") {
        $usedInitialDesc = $true
        $cmd.CommandText = if ($DbType -eq "mssql") {
          "SELECT TOP 200 * FROM [$TableName] ORDER BY [$dateCol] DESC"
        } else {
          "SELECT * FROM \`$TableName\` ORDER BY \`$dateCol\` DESC LIMIT 200"
        }
      } else {
        if ($DbType -eq "mssql") {
          $cmd.CommandText = "SELECT TOP 200 * FROM [$TableName] WHERE [$dateCol] >= @lastTs ORDER BY [$dateCol] ASC"
          $p = $cmd.Parameters.Add("@lastTs", [System.Data.SqlDbType]::DateTime)
          $p.Value = [datetime]::Parse($lastTs)
        } else {
          $cmd.CommandText = "SELECT * FROM \`$TableName\` WHERE \`$dateCol\` >= ? ORDER BY \`$dateCol\` ASC LIMIT 200"
          $p = $cmd.Parameters.Add("@lastTs", [System.Data.Odbc.OdbcType]::VarChar, 32)
          $p.Value = $lastTs
        }
      }
    }

    $reader = $cmd.ExecuteReader()
    $batch = @()
    $maxId = $lastId
    $maxTs = $lastTs

    while ($reader.Read()) {
      $rowIdStr = if ($idCol) { Get-RowCol $reader @($idCol) } else { "" }
      if ($rowIdStr -match '^\\d+$') {
        $rowNum = [long]$rowIdStr
        if ($rowNum -gt $maxId) { $maxId = $rowNum }
      }

      $code    = Get-RowCol $reader @("EmployeeCode","UserId","EmpCode","EnrollNumber","PIN","emp_code")
      $eName   = Get-RowCol $reader @("EmployeeName","EmpName","Name","UserName")
      $logDate = Get-RowDateStr $reader @("LogDate","PunchDateTime","AttTime","DateTime","LogTime")
      $devId   = Get-RowCol $reader @("DeviceId","SerialNumber","DeviceSN","SN","TerminalID")
      $devName = Get-RowCol $reader @("DeviceSName","DeviceName","TerminalName")
      $dirVal  = Get-RowCol $reader @("Direction","C2","InOutMode") "auto"
      $vMode   = Get-RowCol $reader @("VerificationMode","VerifyMode","C1","AttType") "Face"

      if ($logDate -and ($logDate -gt $maxTs)) { $maxTs = $logDate }

      if ($code -and $logDate) {
        $rawKey = if ($rowIdStr) { $rowIdStr } else { "$code|$logDate" }
        $batch += @{
          rawLogId         = $rawKey
          employeeCode     = $code
          employeeName     = $eName
          logDate          = $logDate
          deviceId         = $devId
          deviceName       = $devName
          direction        = $dirVal
          verificationMode = $vMode
          source           = "etimetracklite-parallel"
        }
      }
    }
    $reader.Close()
    $conn.Close()
    $conn = $null

    if ($usedInitialDesc -and $batch.Count -gt 1) {
      [Array]::Reverse($batch)
    }

    if ($batch.Count -gt 0) {
      $payload = @{ punches = $batch } | ConvertTo-Json -Depth 5 -Compress
      $headers = @{
        "Content-Type" = "application/json"
        "x-api-key"    = $ApiKey
      }
      $resp = Invoke-RestMethod -Uri $PortalEndpoint -Method Post -Headers $headers -Body $payload -TimeoutSec 30
      if ($idCol) {
        Set-Content -Path $CursorFile -Value ([string]$maxId)
        Write-SyncLog "Synced $($batch.Count) scan(s): inserted=$($resp.inserted), dup=$($resp.duplicatesSkipped), cursorId=$maxId"
      } else {
        Set-Content -Path $TsCursorFile -Value ([string]$maxTs)
        Write-SyncLog "Synced $($batch.Count) scan(s): inserted=$($resp.inserted), dup=$($resp.duplicatesSkipped), cursorTs=$maxTs"
      }
      $loggedConnectedOnce = $true
    } elseif (-not $loggedConnectedOnce) {
      Write-SyncLog "Connected cleanly to '$DatabaseName.$TableName' (0 new scans yet; polling every $($PollSeconds)s)"
      $loggedConnectedOnce = $true
    }
  } catch {
    if ($conn) {
      try { $conn.Close() } catch {}
    }
    $detail = ""
    if ($_.ErrorDetails -and $_.ErrorDetails.Message) { $detail = " | $($_.ErrorDetails.Message)" }
    Write-SyncLog "ERROR: $($_.Exception.Message)$detail"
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
  // Wrap Base64 at 76 chars per line so cmd.exe never hits the 8,191-char command line limit
  const wrappedB64 = (b64.match(/.{1,76}/g) ?? [b64]).join("\r\n");
  const sqlUser = (params.cfg.sqlUsername || "sa").replace(/"/g, "");
  const psExe = "%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
  const credStep = params.cfg.useWindowsAuth
    ? `if exist "%SYNC_DIR%\\db.secret" del /f /q "%SYNC_DIR%\\db.secret"\r\necho 1>"%SYNC_DIR%\\use_win_auth.flag"\r\necho [INFO] Configured for Windows Authentication.`
    : `powershell -NoProfile -ExecutionPolicy Bypass -Command "$p = Read-Host 'Enter SQL password for ${sqlUser} (press Enter for Windows Auth)' -AsSecureString; $plain = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($p)); if ([string]::IsNullOrWhiteSpace($plain)) { Remove-Item '%SYNC_DIR%\\db.secret' -ErrorAction SilentlyContinue; Set-Content '%SYNC_DIR%\\use_win_auth.flag' '1' } else { Remove-Item '%SYNC_DIR%\\use_win_auth.flag' -ErrorAction SilentlyContinue; Set-Content '%SYNC_DIR%\\db.secret' $plain -NoNewline }"`;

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

${credStep}

powershell -NoProfile -ExecutionPolicy Bypass -Command "$raw=Get-Content -LiteralPath '%~f0' -Raw; $m='::PS1_'+'BASE64_BEGIN'; $b64=($raw -split $m,2)[1] -replace '\\s+',''; [System.IO.File]::WriteAllBytes('%SYNC_DIR%\\droxcare-essl-sync.ps1', [System.Convert]::FromBase64String($b64))"
if %errorlevel% neq 0 (
  echo [ERROR] Failed to extract sync script.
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
exit /b 0

::PS1_BASE64_BEGIN
${wrappedB64}
`;
}

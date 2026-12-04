"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import type {
  BiometricDailySummaryRow,
  BiometricPunchRecord,
  BiometricSyncConfig,
} from "@/lib/types";

interface EmployeeOption {
  id: string;
  name: string;
  employeeCode?: string;
  role?: string;
  isExEmployee?: boolean;
}

interface BiometricSyncPanelProps {
  selectedMonth: string | null;
  employees: EmployeeOption[];
  onAttendanceUpdated?: () => Promise<void> | void;
}

function getTodayIstStr(): string {
  const ist = new Date(Date.now() + 330 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}

function getNowIstTimeStr(): string {
  const ist = new Date(Date.now() + 330 * 60 * 1000);
  return ist.toISOString().slice(11, 19);
}

export default function BiometricSyncPanel({
  selectedMonth,
  employees,
  onAttendanceUpdated,
}: BiometricSyncPanelProps) {
  const [config, setConfig] = useState<BiometricSyncConfig | null>(null);
  const [showSetup, setShowSetup] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [configMsg, setConfigMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const [filterMode, setFilterMode] = useState<"date" | "month" | "all">("date");
  const [selectedDate, setSelectedDate] = useState<string>(getTodayIstStr);
  const [searchQuery, setSearchQuery] = useState("");
  const [logSubTab, setLogSubTab] = useState<"daily-summary" | "raw-scans">("daily-summary");

  const [rawPunches, setRawPunches] = useState<BiometricPunchRecord[]>([]);
  const [dailySummary, setDailySummary] = useState<BiometricDailySummaryRow[]>([]);
  const [todayScansCount, setTodayScansCount] = useState(0);
  const [todayPresentEmployees, setTodayPresentEmployees] = useState(0);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [autoLiveRefresh, setAutoLiveRefresh] = useState(true);
  const lastKnownScansRef = useRef<number | null>(null);
  const [reconciling, setReconciling] = useState(false);

  // Test Scan state
  const [testEmpId, setTestEmpId] = useState("");
  const [testTime, setTestTime] = useState<string>(getNowIstTimeStr);
  const [testDeviceId, setTestDeviceId] = useState("ESSL-FACE-01");
  const [sendingTestScan, setSendingTestScan] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const activeStaff = employees.filter((e) => e.role !== "admin" && !e.isExEmployee);

  const fetchConfig = useCallback(async () => {
    try {
      const res = await fetch("/api/biometric/config");
      if (res.ok) {
        const data = await res.json();
        setConfig(data.config ?? null);
      }
    } catch {
      // ignore transient error
    }
  }, []);

  const fetchLogs = useCallback(async (silent = false) => {
    if (!silent) setLoadingLogs(true);
    try {
      const params = new URLSearchParams();
      if (filterMode === "date" && selectedDate) params.set("date", selectedDate);
      else if (filterMode === "month" && selectedMonth) params.set("monthLabel", selectedMonth);
      if (searchQuery.trim()) params.set("search", searchQuery.trim());

      const res = await fetch(`/api/biometric/logs?${params.toString()}`);
      if (res.ok) {
        const data = await res.json();
        const nextTodayCount = Number(data.todayScansCount ?? 0);
        setRawPunches(data.rawPunches ?? []);
        setDailySummary(data.dailySummary ?? []);
        setTodayScansCount(nextTodayCount);
        setTodayPresentEmployees(Number(data.todayPresentEmployees ?? 0));

        if (
          silent &&
          lastKnownScansRef.current !== null &&
          nextTodayCount > lastKnownScansRef.current
        ) {
          onAttendanceUpdated?.();
        }
        lastKnownScansRef.current = nextTodayCount;
      }
    } catch {
      // ignore
    } finally {
      if (!silent) setLoadingLogs(false);
    }
  }, [filterMode, selectedDate, selectedMonth, searchQuery, onAttendanceUpdated]);

  useEffect(() => {
    fetchConfig();
  }, [fetchConfig]);

  useEffect(() => {
    fetchLogs(false);
  }, [fetchLogs]);

  // Real-time 5s polling while Admin portal is open so new face scans appear automatically
  useEffect(() => {
    if (!autoLiveRefresh) return;
    const timer = setInterval(() => {
      fetchLogs(true);
    }, 5000);
    return () => clearInterval(timer);
  }, [autoLiveRefresh, fetchLogs]);

  const originUrl =
    typeof window !== "undefined" ? window.location.origin : "https://your-portal-domain.com";
  const webhookUrl = `${originUrl}/api/biometric/punch`;

  async function handleCopy(label: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(label);
      setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      // ignore
    }
  }

  async function handleSaveConfig(e: React.FormEvent, regenerateSecret = false) {
    e.preventDefault();
    if (!config) return;
    setSavingConfig(true);
    setConfigMsg(null);
    try {
      const res = await fetch("/api/biometric/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled: config.enabled,
          parallelDbType: config.parallelDbType,
          mdbFilePath: config.mdbFilePath,
          serverName: config.serverName,
          databaseName: config.databaseName,
          tableName: config.tableName,
          sqlUsername: config.sqlUsername,
          pollIntervalSeconds: config.pollIntervalSeconds,
          allowedDeviceSerials: config.allowedDeviceSerials ?? "",
          regenerateSecret,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setConfigMsg({ type: "error", text: data.error || "Failed to save configuration." });
        return;
      }
      setConfig(data.config);
      setConfigMsg({
        type: "success",
        text: regenerateSecret
          ? "New API Sync Key generated. Re-download the Windows Sync script to apply."
          : "eSSL Parallel Export configuration saved.",
      });
    } catch {
      setConfigMsg({ type: "error", text: "Error saving biometric configuration." });
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleSimulateScan(e: React.FormEvent) {
    e.preventDefault();
    const chosen = activeStaff.find((u) => u.id === testEmpId) ?? activeStaff[0];
    if (!chosen) {
      setConfigMsg({ type: "error", text: "No active employees found to simulate a scan." });
      return;
    }
    setSendingTestScan(true);
    setConfigMsg(null);
    try {
      const punchTs = `${selectedDate || getTodayIstStr()} ${testTime || getNowIstTimeStr()}`;
      const res = await fetch("/api/biometric/punch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          isManualTest: true,
          punches: [
            {
              employeeCode: chosen.employeeCode || chosen.id,
              employeeName: chosen.name,
              logDate: punchTs,
              verificationMode: "15",
              direction: "auto",
              deviceId: testDeviceId || "ESSL-FACE-01",
            },
          ],
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setConfigMsg({ type: "error", text: data.error || "Test scan failed." });
        return;
      }
      setConfigMsg({ type: "success", text: data.message });
      await Promise.all([fetchLogs(), fetchConfig(), onAttendanceUpdated?.()]);
    } catch {
      setConfigMsg({ type: "error", text: "Error sending test face scan." });
    } finally {
      setSendingTestScan(false);
    }
  }

  async function handleRecalculateFirstIn() {
    setReconciling(true);
    setConfigMsg(null);
    try {
      const res = await fetch("/api/biometric/logs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(selectedMonth ? { monthLabel: selectedMonth } : {}),
      });
      const data = await res.json();
      if (!res.ok) {
        setConfigMsg({ type: "error", text: data.error || "Recalculation failed." });
        return;
      }
      setConfigMsg({ type: "success", text: data.message });
      await Promise.all([fetchLogs(), onAttendanceUpdated?.()]);
    } catch {
      setConfigMsg({ type: "error", text: "Failed to recalculate attendance." });
    } finally {
      setReconciling(false);
    }
  }

  async function handleDeletePunch(punch: BiometricPunchRecord) {
    try {
      const res = await fetch(
        `/api/biometric/logs?date=${encodeURIComponent(punch.punchDate)}&dedupKey=${encodeURIComponent(
          punch.dedupKey
        )}`,
        { method: "DELETE" }
      );
      if (res.ok) {
        await fetchLogs();
      }
    } catch {
      // ignore
    }
  }

  return (
    <div className="mt-8 space-y-5">
      {/* Banner Header & Live Status */}
      <div className="bg-white border border-gray-200 rounded-2xl p-5 shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-bold">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                eSSL Face Recognition Live Sync
              </span>
              <span className="px-2.5 py-1 rounded-full bg-[#FFF4EE] border border-[#FFAC80]/50 text-[#B83D00] text-xs font-semibold">
                Rule: Log Every Scan · Mark Attendance on 1st Face Only
              </span>
            </div>
            <h3 className="text-lg font-bold text-gray-900 mt-2">
              Daily Attendance Log &amp; eTimeTrackLite Parallel Export
            </h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Every face scan from eTimeTrackLite appears in real time below. Daily attendance marks{" "}
              <strong>only the 1st face scan of the day</strong>; repeat scans stay visible for verification without double-counting.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="px-3.5 py-2 rounded-xl bg-slate-50 border border-slate-200 text-center">
              <div className="text-[10px] font-semibold uppercase text-slate-400">Today&apos;s Scans</div>
              <div className="text-base font-extrabold text-slate-800">{todayScansCount}</div>
            </div>
            <div className="px-3.5 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-center">
              <div className="text-[10px] font-semibold uppercase text-emerald-600">Marked Present Today</div>
              <div className="text-base font-extrabold text-emerald-800">{todayPresentEmployees}</div>
            </div>
            <button
              type="button"
              onClick={() => setShowSetup((v) => !v)}
              className="px-4 py-2.5 rounded-xl bg-[#121214] hover:bg-[#FF5800] text-white text-xs sm:text-sm font-bold transition-colors"
            >
              {showSetup ? "Hide eTimeTrackLite Setup" : "eTimeTrackLite Connection Setup"}
            </button>
          </div>
        </div>

        {configMsg && (
          <div
            className={`mt-4 rounded-xl px-4 py-2.5 text-xs sm:text-sm font-medium flex items-center justify-between gap-2 ${
              configMsg.type === "success"
                ? "bg-emerald-50 border border-emerald-200 text-emerald-800"
                : "bg-rose-50 border border-rose-200 text-rose-700"
            }`}
          >
            <span>{configMsg.text}</span>
            <button onClick={() => setConfigMsg(null)} className="font-bold opacity-60 hover:opacity-100">
              ✕
            </button>
          </div>
        )}

        {/* Expandable eTimeTrackLite Parallel Database Export Setup Guide + Script Downloads */}
        {showSetup && config && (
          <div className="mt-5 pt-5 border-t border-gray-200 space-y-6">
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
              {/* Left 7 cols: Exact Values to Enter in eTimeTrackLite */}
              <div className="xl:col-span-7 space-y-4">
                <div className="rounded-xl bg-[#FFF4EE]/70 border border-[#FFAC80]/60 p-4">
                  <h4 className="text-sm font-bold text-[#B83D00]">
                    Step 1 — Choose eTimeTrackLite Database Mode (Vercel Sync Bridge)
                  </h4>
                  <p className="text-xs text-slate-600 mt-1">
                    Your portal runs on Vercel and receives punches from your office Windows PC via our lightweight Sync Agent.{" "}
                    <strong>No SQL Server Express?</strong> Choose <strong>MS Access (.mdb — Built-in)</strong> so the agent reads eTimeTrackLite&apos;s own database directly!
                  </p>

                  <form onSubmit={(e) => handleSaveConfig(e, false)} className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div className={config.parallelDbType === "msaccess" ? "sm:col-span-2" : ""}>
                      <label className="block font-semibold text-gray-700 mb-1">Database Type</label>
                      <select
                        value={config.parallelDbType}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            parallelDbType: e.target.value as "mssql" | "mysql" | "msaccess",
                            serverName:
                              e.target.value === "mysql" && config.serverName.includes("SQLEXPRESS")
                                ? "localhost"
                                : e.target.value === "mssql" && config.serverName === "localhost"
                                  ? "localhost\\SQLEXPRESS"
                                  : config.serverName,
                          })
                        }
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg bg-white"
                      >
                        <option value="msaccess">MS Access — eTimeTrackLite Built-in .mdb (No SQL Express Needed)</option>
                        <option value="mssql">MS SQL Server (Parallel Database Export)</option>
                        <option value="mysql">MySQL Server (Parallel Database Export)</option>
                      </select>
                    </div>

                    {config.parallelDbType === "msaccess" ? (
                      <>
                        <div className="sm:col-span-2">
                          <label className="block font-semibold text-gray-700 mb-1">
                            eTimeTrackLite .mdb File Path <span className="font-normal text-gray-500">(auto-detected if found in standard eSSL folders)</span>
                          </label>
                          <input
                            type="text"
                            value={config.mdbFilePath || "C:\\Program Files (x86)\\essl\\eTimeTrackLite\\eTimeTrackLite1.mdb"}
                            onChange={(e) => setConfig({ ...config, mdbFilePath: e.target.value })}
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg font-mono bg-white"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold text-gray-700 mb-1">Sync Interval (Seconds)</label>
                          <input
                            type="number"
                            min={3}
                            max={3600}
                            value={config.pollIntervalSeconds}
                            onChange={(e) =>
                              setConfig({ ...config, pollIntervalSeconds: Number(e.target.value) || 5 })
                            }
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg font-mono bg-white"
                          />
                        </div>
                      </>
                    ) : (
                      <>
                        <div>
                          <label className="block font-semibold text-gray-700 mb-1">Server Name / Host</label>
                          <input
                            type="text"
                            value={config.serverName}
                            onChange={(e) => setConfig({ ...config, serverName: e.target.value })}
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg font-mono bg-white"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold text-gray-700 mb-1">Database Name</label>
                          <input
                            type="text"
                            value={config.databaseName}
                            onChange={(e) => setConfig({ ...config, databaseName: e.target.value })}
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg font-mono bg-white"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold text-gray-700 mb-1">Table Name</label>
                          <input
                            type="text"
                            value={config.tableName}
                            onChange={(e) => setConfig({ ...config, tableName: e.target.value })}
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg font-mono bg-white"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold text-gray-700 mb-1">SQL Login Username</label>
                          <input
                            type="text"
                            value={config.sqlUsername}
                            onChange={(e) => setConfig({ ...config, sqlUsername: e.target.value })}
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg font-mono bg-white"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold text-gray-700 mb-1">Sync Interval (Seconds)</label>
                          <input
                            type="number"
                            min={3}
                            max={3600}
                            value={config.pollIntervalSeconds}
                            onChange={(e) =>
                              setConfig({ ...config, pollIntervalSeconds: Number(e.target.value) || 5 })
                            }
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg font-mono bg-white"
                          />
                        </div>
                      </>
                    )}

                    <div className="sm:col-span-2">
                      <label className="block font-semibold text-gray-700 mb-1">
                        Allowed eSSL Device Serial No(s) <span className="font-normal text-gray-400">(optional, for Direct ADMS Push)</span>
                      </label>
                      <input
                        type="text"
                        placeholder="e.g. CXM9241200123 (leave blank to match active employee codes)"
                        value={config.allowedDeviceSerials ?? ""}
                        onChange={(e) => setConfig({ ...config, allowedDeviceSerials: e.target.value })}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg font-mono bg-white"
                      />
                    </div>

                    <div className="sm:col-span-2 flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="submit"
                        disabled={savingConfig}
                        className="px-3.5 py-2 rounded-lg bg-[#FF5800] hover:bg-[#E04D00] text-white font-bold text-xs disabled:opacity-60"
                      >
                        {savingConfig ? "Saving..." : "Save Connection Details"}
                      </button>
                      {config.parallelDbType !== "msaccess" && (
                        <a
                          href={`/api/biometric/agent?format=${
                            config.parallelDbType === "mysql" ? "sql-mysql" : "sql-mssql"
                          }`}
                          className="px-3.5 py-2 rounded-lg bg-white border border-gray-300 hover:bg-gray-50 text-gray-800 font-semibold text-xs"
                        >
                          Download SQL Setup Script (.sql)
                        </a>
                      )}
                      <a
                        href="/api/biometric/agent?format=ps1"
                        className="px-3.5 py-2 rounded-lg bg-[#121214] hover:bg-slate-800 text-white font-semibold text-xs"
                      >
                        Download Sync Script (.ps1)
                      </a>
                      <a
                        href="/api/biometric/agent?format=bat"
                        className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs"
                        title="Runs silently in Windows Task Scheduler — no terminal window stays open"
                      >
                        Download Auto-Start Installer (.bat — No Terminal)
                      </a>
                    </div>
                  </form>
                </div>

                {/* Column Mapping Reference */}
                <div className="rounded-xl border border-gray-200 p-4 bg-slate-50/70">
                  <h5 className="text-xs font-bold text-gray-800 uppercase tracking-wide mb-2">
                    eTimeTrackLite Parallel Export Column Mapping
                  </h5>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px]">
                    <div className="bg-white p-2 rounded-lg border border-gray-200">
                      <div className="font-mono font-bold text-[#B83D00]">EmployeeCode</div>
                      <div className="text-gray-500">Must match Portal Code (e.g. 32, INT-01)</div>
                    </div>
                    <div className="bg-white p-2 rounded-lg border border-gray-200">
                      <div className="font-mono font-bold text-[#B83D00]">LogDate</div>
                      <div className="text-gray-500">Punch Date &amp; Time (IST)</div>
                    </div>
                    <div className="bg-white p-2 rounded-lg border border-gray-200">
                      <div className="font-mono font-bold text-[#B83D00]">VerificationMode / C1</div>
                      <div className="text-gray-500">15 = Face, 1 = Finger, 2 = Card</div>
                    </div>
                    <div className="bg-white p-2 rounded-lg border border-gray-200">
                      <div className="font-mono font-bold text-[#B83D00]">DeviceId / DeviceSName</div>
                      <div className="text-gray-500">eSSL Face Machine ID</div>
                    </div>
                    <div className="bg-white p-2 rounded-lg border border-gray-200">
                      <div className="font-mono font-bold text-[#B83D00]">Direction</div>
                      <div className="text-gray-500">Logged only; 1st scan = Present</div>
                    </div>
                    <div className="bg-white p-2 rounded-lg border border-gray-200">
                      <div className="font-mono font-bold text-[#B83D00]">EmployeeName</div>
                      <div className="text-gray-500">Fallback if code is missing</div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Right 5 cols: API Endpoint + API Key + Windows Startup + Test Scan */}
              <div className="xl:col-span-5 space-y-4">
                <div className="rounded-xl border border-gray-200 p-4 space-y-3 bg-white">
                  <h4 className="text-sm font-bold text-gray-900">
                    Step 2 — Portal Push API &amp; Windows Bridge Credentials
                  </h4>

                  <div className="text-xs space-y-2">
                    <div>
                      <span className="font-semibold text-gray-600 block mb-1">Portal Webhook URL (POST JSON)</span>
                      <div className="flex items-center gap-2">
                        <code className="flex-1 bg-slate-100 px-2.5 py-1.5 rounded-lg font-mono text-[11px] truncate">
                          {webhookUrl}
                        </code>
                        <button
                          type="button"
                          onClick={() => handleCopy("url", webhookUrl)}
                          className="px-2.5 py-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 font-semibold"
                        >
                          {copiedKey === "url" ? "Copied" : "Copy"}
                        </button>
                      </div>
                    </div>

                    <div>
                      <span className="font-semibold text-gray-600 block mb-1">
                        API Key Header (<code className="text-[#B83D00]">x-api-key</code>)
                      </span>
                      <div className="flex items-center gap-2">
                        <code className="flex-1 bg-slate-100 px-2.5 py-1.5 rounded-lg font-mono text-[11px] truncate">
                          {config.syncSecret}
                        </code>
                        <button
                          type="button"
                          onClick={() => handleCopy("key", config.syncSecret)}
                          className="px-2.5 py-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 font-semibold"
                        >
                          {copiedKey === "key" ? "Copied" : "Copy"}
                        </button>
                        <button
                          type="button"
                          onClick={(e) => handleSaveConfig(e, true)}
                          className="px-2.5 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 font-semibold"
                        >
                          Rotate
                        </button>
                      </div>
                    </div>

                    <div className="rounded-lg bg-slate-900 text-slate-100 p-2.5 font-mono text-[10px] leading-relaxed">
                      <div className="text-emerald-400 font-bold mb-1"># Direct eSSL ADMS Cloud Server (Instant &lt;1s if device supports HTTPS):</div>
                      <div className="text-slate-200 mb-2">
                        Device Comm &rarr; Cloud Server: {typeof window !== "undefined" ? window.location.host : "your-app.vercel.app"} (Port 443 HTTPS &rarr; /iclock/cdata)
                      </div>
                      <div className="text-emerald-400 font-bold mb-1"># Office PC eTimeTrackLite Sync (No Terminal Needed):</div>
                      <div className="text-slate-200 mb-2">Right-click install-essl-background-sync.bat &rarr; Run as administrator (once). Auto-starts silently with Windows!</div>
                      <div className="text-slate-400 mb-1"># Or run manually in terminal for live testing:</div>
                      {config.parallelDbType !== "msaccess" && (
                        <div>$env:ETIMETRACK_SQL_PASSWORD=&quot;YourSqlPassword&quot;</div>
                      )}
                      <div>powershell -ExecutionPolicy Bypass -File .\droxcare-essl-sync.ps1</div>
                    </div>
                  </div>
                </div>

                {/* Live Simulator / Manual Test */}
                <form onSubmit={handleSimulateScan} className="rounded-xl border border-gray-200 p-4 space-y-3 bg-slate-50">
                  <h5 className="text-xs font-bold text-gray-800 uppercase tracking-wide">
                    Simulate / Test Face Scan (Verify 1st-In Rule)
                  </h5>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                    <select
                      value={testEmpId || activeStaff[0]?.id || ""}
                      onChange={(e) => setTestEmpId(e.target.value)}
                      className="sm:col-span-3 px-2.5 py-2 border border-gray-300 rounded-lg bg-white"
                    >
                      {activeStaff.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name} {u.employeeCode ? `(Code: ${u.employeeCode})` : ""}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={testTime}
                      onChange={(e) => setTestTime(e.target.value)}
                      placeholder="HH:mm:ss"
                      className="px-2.5 py-2 border border-gray-300 rounded-lg font-mono bg-white"
                    />
                    <input
                      type="text"
                      value={testDeviceId}
                      onChange={(e) => setTestDeviceId(e.target.value)}
                      placeholder="Device ID"
                      className="px-2.5 py-2 border border-gray-300 rounded-lg font-mono bg-white"
                    />
                    <button
                      type="submit"
                      disabled={sendingTestScan}
                      className="px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold disabled:opacity-60"
                    >
                      {sendingTestScan ? "Sending..." : "Test Face Scan"}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* End-of-Day Attendance Log + Live Face Scan Feed */}
      <div className="bg-white border border-gray-200 rounded-2xl overflow-hidden shadow-sm">
        <div className="p-4 sm:p-5 border-b border-gray-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-slate-50/70">
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setLogSubTab("daily-summary")}
              className={`px-3.5 py-2 rounded-xl text-xs sm:text-sm font-bold transition-colors ${
                logSubTab === "daily-summary"
                  ? "bg-[#121214] text-white"
                  : "bg-white border border-gray-200 text-gray-700 hover:bg-gray-50"
              }`}
            >
              Daily Attendance Log ({dailySummary.length})
            </button>
            <button
              type="button"
              onClick={() => setLogSubTab("raw-scans")}
              className={`px-3.5 py-2 rounded-xl text-xs sm:text-sm font-bold transition-colors ${
                logSubTab === "raw-scans"
                  ? "bg-[#FF5800] text-white"
                  : "bg-white border border-gray-200 text-gray-700 hover:bg-gray-50"
              }`}
            >
              All Face Scans ({rawPunches.length})
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={filterMode}
              onChange={(e) => setFilterMode(e.target.value as "date" | "month" | "all")}
              className="px-2.5 py-2 border border-gray-300 rounded-lg text-xs bg-white font-semibold"
            >
              <option value="date">Specific Date</option>
              <option value="month" disabled={!selectedMonth}>
                Month ({selectedMonth || "None"})
              </option>
              <option value="all">All Recorded Dates</option>
            </select>

            {filterMode === "date" && (
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="px-2.5 py-1.5 border border-gray-300 rounded-lg text-xs bg-white"
              />
            )}

            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search name / code..."
              className="w-40 sm:w-48 px-3 py-1.5 border border-gray-300 rounded-lg text-xs bg-white"
            />

            <button
              type="button"
              onClick={() => setAutoLiveRefresh((v) => !v)}
              className={`px-3 py-1.5 rounded-lg border text-xs font-bold transition-colors ${
                autoLiveRefresh
                  ? "bg-emerald-50 border-emerald-200 text-emerald-700"
                  : "bg-white border-gray-300 text-gray-500"
              }`}
            >
              {autoLiveRefresh ? "● Live 5s Auto" : "Live Auto Off"}
            </button>

            <button
              type="button"
              onClick={() => fetchLogs(false)}
              disabled={loadingLogs}
              className="px-3 py-1.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-xs font-semibold"
            >
              {loadingLogs ? "Loading..." : "Refresh"}
            </button>

            <button
              type="button"
              onClick={handleRecalculateFirstIn}
              disabled={reconciling}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-60"
            >
              {reconciling ? "Syncing..." : "Apply 1st-In Attendance"}
            </button>
          </div>
        </div>

        {/* Sub-tab 1: Daily Attendance Summary (End-of-day log showing 1st Face In + All Scans) */}
        {logSubTab === "daily-summary" && (
          <div className="overflow-x-auto">
            <table className="min-w-full text-xs sm:text-sm">
              <thead className="bg-gray-50 border-b border-gray-200 text-gray-500">
                <tr>
                  <th className="px-4 py-3 text-left font-semibold">Date</th>
                  <th className="px-4 py-3 text-left font-semibold">Emp Code</th>
                  <th className="px-4 py-3 text-left font-semibold">Employee Name</th>
                  <th className="px-4 py-3 text-left font-semibold">1st Face In (Attendance Marked)</th>
                  <th className="px-4 py-3 text-left font-semibold">Last Scan</th>
                  <th className="px-4 py-3 text-center font-semibold">Total Scans</th>
                  <th className="px-4 py-3 text-left font-semibold">All Scan Timestamps</th>
                  <th className="px-4 py-3 text-left font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {dailySummary.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-10 text-center text-gray-400">
                      No biometric face scans recorded for this filter yet. Connect eTimeTrackLite Parallel Export or send a test scan above.
                    </td>
                  </tr>
                ) : (
                  dailySummary.map((row) => (
                    <tr key={`${row.punchDate}-${row.employeeCode}-${row.employeeName}`} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-mono text-gray-700 whitespace-nowrap">{row.punchDate}</td>
                      <td className="px-4 py-3 font-mono font-semibold text-gray-700">{row.employeeCode}</td>
                      <td className="px-4 py-3 font-semibold text-gray-900 whitespace-nowrap">{row.employeeName}</td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 font-mono font-bold text-xs">
                          ✓ {row.firstInTime}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-gray-600 whitespace-nowrap">
                        {row.totalScans > 1 ? row.lastScanTime : "—"}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 font-bold text-xs">
                          {row.totalScans}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-gray-500">
                        {row.allScanTimes.join(" · ")}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className="px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 font-bold text-xs uppercase">
                          {row.attendanceStatus} (1st Face)
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Sub-tab 2: Raw Face Scan Feed (Every Punch) */}
        {logSubTab === "raw-scans" && (
          <div className="overflow-x-auto">
            <table className="min-w-full text-xs sm:text-sm">
              <thead className="bg-gray-50 border-b border-gray-200 text-gray-500">
                <tr>
                  <th className="px-4 py-3 text-left font-semibold">Scan Time (IST)</th>
                  <th className="px-4 py-3 text-left font-semibold">Emp Code</th>
                  <th className="px-4 py-3 text-left font-semibold">Employee Name</th>
                  <th className="px-4 py-3 text-center font-semibold">Scan #</th>
                  <th className="px-4 py-3 text-left font-semibold">Attendance Rule</th>
                  <th className="px-4 py-3 text-left font-semibold">Mode / Device</th>
                  <th className="px-4 py-3 text-left font-semibold">Source</th>
                  <th className="px-4 py-3 text-right font-semibold">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {rawPunches.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-10 text-center text-gray-400">
                      No raw biometric scans found for this filter.
                    </td>
                  </tr>
                ) : (
                  rawPunches.map((p) => (
                    <tr key={p.dedupKey} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-mono text-gray-800 whitespace-nowrap">{p.punchTimestamp}</td>
                      <td className="px-4 py-3 font-mono font-semibold text-gray-700">{p.employeeCode}</td>
                      <td className="px-4 py-3 font-semibold text-gray-900 whitespace-nowrap">{p.employeeName}</td>
                      <td className="px-4 py-3 text-center font-bold text-gray-700">#{p.scanOrder ?? 1}</td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {p.countedForAttendance ? (
                          <span className="px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 text-xs font-bold">
                            ✓ 1st Face — Marked Present
                          </span>
                        ) : (
                          <span className="px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 text-xs font-semibold">
                            Repeat Scan — Log Only
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-gray-600 whitespace-nowrap">
                        {p.verificationMode} {p.deviceId ? `· ${p.deviceId}` : ""}
                      </td>
                      <td className="px-4 py-3 text-xs text-gray-500 font-mono">{p.source}</td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => handleDeletePunch(p)}
                          className="text-rose-600 hover:underline text-xs font-semibold"
                        >
                          Remove
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

"use client";

import React, { useCallback, useEffect, useState } from "react";
import type { BiometricDailySummaryRow, BiometricPunchRecord } from "@/lib/types";

function getTodayIstStr(): string {
  const ist = new Date(Date.now() + 330 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}

export default function EmployeeBiometricLogCard() {
  const [selectedDate, setSelectedDate] = useState<string>(getTodayIstStr);
  const [viewAllDates, setViewAllDates] = useState(false);
  const [dailySummary, setDailySummary] = useState<BiometricDailySummaryRow[]>([]);
  const [rawPunches, setRawPunches] = useState<BiometricPunchRecord[]>([]);
  const [loading, setLoading] = useState(false);

  const fetchMyLogs = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (!viewAllDates && selectedDate) {
        params.set("date", selectedDate);
      }
      const res = await fetch(`/api/biometric/logs?${params.toString()}`);
      if (res.ok) {
        const data = await res.json();
        setDailySummary(data.dailySummary ?? []);
        setRawPunches(data.rawPunches ?? []);
      }
    } catch {
      // ignore transient network failure
    } finally {
      setLoading(false);
    }
  }, [selectedDate, viewAllDates]);

  useEffect(() => {
    fetchMyLogs();
  }, [fetchMyLogs]);

  return (
    <div className="hris-card p-5 sm:p-6 animate-enter stagger-3 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-base sm:text-lg font-bold text-slate-800">
            My Biometric Face Scan Log
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Shows only your own biometric scans. Daily attendance is marked strictly from your{" "}
            <strong>1st face scan</strong> of the day.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={viewAllDates ? "all" : "date"}
            onChange={(e) => setViewAllDates(e.target.value === "all")}
            className="px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs bg-white font-semibold text-slate-700"
          >
            <option value="date">Specific Date</option>
            <option value="all">All Recorded Dates</option>
          </select>

          {!viewAllDates && (
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs bg-white text-slate-700"
            />
          )}

          <button
            type="button"
            onClick={fetchMyLogs}
            disabled={loading}
            className="px-3 py-1.5 rounded-lg bg-[#FFF4EE] hover:bg-[#FFE5D6] text-[#B83D00] text-xs font-bold transition-colors disabled:opacity-60"
          >
            {loading ? "Refreshing..." : "Refresh"}
          </button>
        </div>
      </div>

      {/* Daily Summary (1st Face In + Last Scan + All Scan Timestamps) */}
      <div className="overflow-x-auto rounded-xl border border-slate-200">
        <table className="min-w-full text-xs sm:text-sm">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
            <tr>
              <th className="px-3.5 py-2.5 text-left font-semibold">Date</th>
              <th className="px-3.5 py-2.5 text-left font-semibold">1st Face In (Attendance Marked)</th>
              <th className="px-3.5 py-2.5 text-left font-semibold">Last Scan</th>
              <th className="px-3.5 py-2.5 text-center font-semibold">Total Scans</th>
              <th className="px-3.5 py-2.5 text-left font-semibold">All Scan Timestamps</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {dailySummary.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-xs text-slate-400">
                  No face scan logs found for {viewAllDates ? "your account yet" : selectedDate}.
                </td>
              </tr>
            ) : (
              dailySummary.map((row) => (
                <tr key={`${row.punchDate}-${row.firstInTime}`} className="hover:bg-slate-50">
                  <td className="px-3.5 py-2.5 font-mono text-slate-700 whitespace-nowrap">{row.punchDate}</td>
                  <td className="px-3.5 py-2.5 whitespace-nowrap">
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-mono font-bold text-xs">
                      ✓ {row.firstInTime}
                    </span>
                  </td>
                  <td className="px-3.5 py-2.5 font-mono text-slate-600 whitespace-nowrap">
                    {row.totalScans > 1 ? row.lastScanTime : "—"}
                  </td>
                  <td className="px-3.5 py-2.5 text-center">
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 font-bold text-xs">
                      {row.totalScans}
                    </span>
                  </td>
                  <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-500">
                    {row.allScanTimes.join(" · ")}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {rawPunches.length > 0 && (
        <div className="text-[11px] text-slate-500 flex flex-wrap gap-2 items-center pt-1">
          <span className="font-semibold text-slate-700">Individual Scans:</span>
          {rawPunches.slice(0, 12).map((p) => (
            <span
              key={p.dedupKey}
              className={`px-2 py-0.5 rounded-full font-mono ${
                p.countedForAttendance
                  ? "bg-emerald-50 border border-emerald-200 text-emerald-800 font-bold"
                  : "bg-slate-100 text-slate-600"
              }`}
            >
              #{p.scanOrder ?? 1} {p.punchTime} ({p.verificationMode})
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

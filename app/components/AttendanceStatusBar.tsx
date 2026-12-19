"use client";

import React from "react";

export interface AttendanceStatusBarProps {
  onTimeDays: number;
  lateYellowDays: number;
  lateRedDays: number;
  untrackedPresentDays?: number;
  wfhDays?: number;
  leaveDays: number;
  absentDays: number;
  attendanceRate?: number;
  punctualityRate?: number;
  compact?: boolean;
  title?: string;
}

export default function AttendanceStatusBar({
  onTimeDays,
  lateYellowDays,
  lateRedDays,
  untrackedPresentDays = 0,
  wfhDays = 0,
  leaveDays,
  absentDays,
  attendanceRate,
  punctualityRate,
  compact = false,
  title = "Attendance & Punctuality Bar",
}: AttendanceStatusBarProps) {
  const onTimeTotal = Math.max(0, onTimeDays) + Math.max(0, untrackedPresentDays);
  const yellow = Math.max(0, lateYellowDays);
  const red = Math.max(0, lateRedDays);
  const wfh = Math.max(0, wfhDays);
  const leave = Math.max(0, leaveDays);
  const absent = Math.max(0, absentDays);

  const segments = [
    { key: "on_time", label: "On Time (<=10:30)", short: "On Time", value: onTimeTotal, barClass: "bg-emerald-500", dotClass: "bg-emerald-500", textClass: "text-emerald-700", pillBg: "bg-emerald-50 border-emerald-200" },
    { key: "late_yellow", label: "After 10:30 AM", short: ">10:30", value: yellow, barClass: "bg-yellow-400", dotClass: "bg-yellow-400", textClass: "text-yellow-800", pillBg: "bg-yellow-50 border-yellow-300" },
    { key: "late_red", label: "After 11:00 AM", short: ">11:00", value: red, barClass: "bg-red-500", dotClass: "bg-red-500", textClass: "text-red-700", pillBg: "bg-red-50 border-red-200" },
    { key: "wfh", label: "WFH", short: "WFH", value: wfh, barClass: "bg-blue-500", dotClass: "bg-blue-500", textClass: "text-blue-700", pillBg: "bg-blue-50 border-blue-200" },
    { key: "leave", label: "Leave", short: "Leave", value: leave, barClass: "bg-violet-500", dotClass: "bg-violet-500", textClass: "text-violet-700", pillBg: "bg-violet-50 border-violet-200" },
    { key: "absent", label: "Absent", short: "Absent", value: absent, barClass: "bg-rose-600", dotClass: "bg-rose-600", textClass: "text-rose-700", pillBg: "bg-rose-50 border-rose-200" },
  ];

  const total = segments.reduce((sum, s) => sum + s.value, 0);
  const pct = (v: number) => (total > 0 ? Math.round((v / total) * 100) : 0);

  if (compact) {
    return (
      <div className="min-w-[128px] w-full max-w-[180px]">
        <div className="h-2.5 w-full rounded-full bg-slate-100 overflow-hidden flex shadow-inner">
          {total > 0 &&
            segments.map((seg) => {
              if (seg.value <= 0) return null;
              const widthPct = (seg.value / total) * 100;
              return (
                <div
                  key={seg.key}
                  style={{ width: `${widthPct}%` }}
                  title={`${seg.label}: ${seg.value} (${pct(seg.value)}%)`}
                  className={`${seg.barClass} h-full transition-all duration-300`}
                />
              );
            })}
        </div>
        <div className="flex items-center justify-between text-[10px] mt-1 font-semibold text-slate-500">
          <span>{typeof attendanceRate === "number" ? `${attendanceRate}%` : `${total > 0 ? Math.round(((onTimeTotal + yellow + red + wfh) / total) * 100) : 0}%`} Present</span>
          {red > 0 ? (
            <span className="text-red-600 font-bold">{red} Red</span>
          ) : yellow > 0 ? (
            <span className="text-yellow-700 font-bold">{yellow} Yellow</span>
          ) : (
            <span className="text-emerald-600 font-bold">On Time</span>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="w-2.5 h-2.5 rounded-full bg-[#FF5800]" />
          <h4 className="text-xs sm:text-sm font-extrabold text-[#121214] uppercase tracking-wide">
            {title}
          </h4>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
          {typeof attendanceRate === "number" && (
            <span className="px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700">
              Attendance: {attendanceRate}%
            </span>
          )}
          {typeof punctualityRate === "number" && (
            <span
              className={`px-2.5 py-1 rounded-full border ${
                punctualityRate >= 85
                  ? "bg-emerald-50 border-emerald-200 text-emerald-700"
                  : punctualityRate >= 65
                  ? "bg-yellow-50 border-yellow-300 text-yellow-800"
                  : "bg-red-50 border-red-200 text-red-700"
              }`}
            >
              Punctuality: {punctualityRate}%
            </span>
          )}
        </div>
      </div>

      {/* Segmented Visual Bar */}
      <div className="h-4 sm:h-5 w-full rounded-full bg-slate-100 overflow-hidden flex shadow-inner border border-slate-200/70">
        {total > 0 ? (
          segments.map((seg) => {
            if (seg.value <= 0) return null;
            const widthPct = (seg.value / total) * 100;
            return (
              <div
                key={seg.key}
                style={{ width: `${widthPct}%` }}
                title={`${seg.label}: ${seg.value} day(s) (${pct(seg.value)}%)`}
                className={`${seg.barClass} h-full transition-all duration-500 ease-out flex items-center justify-center overflow-hidden`}
              >
                {widthPct >= 11 && (
                  <span
                    className={`text-[10px] font-extrabold leading-none ${
                      seg.key === "late_yellow" ? "text-slate-900" : "text-white"
                    }`}
                  >
                    {pct(seg.value)}%
                  </span>
                )}
              </div>
            );
          })
        ) : (
          <div className="w-full h-full flex items-center justify-center text-[10px] font-semibold text-slate-400">
            No attendance entries for this month
          </div>
        )}
      </div>

      {/* Color-Coded Legend Pills */}
      <div className="flex flex-wrap gap-2 pt-0.5">
        {segments.map((seg) => (
          <div
            key={seg.key}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-semibold ${seg.pillBg} ${seg.textClass}`}
          >
            <span className={`w-2.5 h-2.5 rounded-full ${seg.dotClass}`} />
            <span>{seg.label}:</span>
            <span className="font-extrabold">{seg.value}</span>
            <span className="opacity-70 text-[10px]">({pct(seg.value)}%)</span>
          </div>
        ))}
      </div>
    </div>
  );
}

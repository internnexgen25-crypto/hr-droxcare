"use client";

import React, { useMemo, useState } from "react";
import { getPredefinedHolidayName } from "@/lib/bankHolidays";
import type { MonthlyAttendanceData } from "@/types/attendance";
import type { LeaveRequest, WfhRequest } from "@/lib/types";

interface EmployeeCalendarModalProps {
  employeeName: string;
  employeeCode: string;
  userId?: string;
  monthlyAttendance: MonthlyAttendanceData[];
  leaves: LeaveRequest[];
  wfhRequests: WfhRequest[];
  bankHolidays: string[];
  companyHolidays: string[];
  onClose: () => void;
}

function norm(v: string): string {
  const s = (v || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (s === "vishal shau") return "vishal sahu";
  if (s === "dharam" || s === "dharam mehera") return "dharam mehra";
  return s;
}

export default function EmployeeCalendarModal({
  employeeName,
  employeeCode,
  userId,
  monthlyAttendance,
  leaves,
  wfhRequests,
  bankHolidays,
  companyHolidays,
  onClose,
}: EmployeeCalendarModalProps) {
  const today = new Date();
  const [viewDate, setViewDate] = useState(new Date(today.getFullYear(), today.getMonth(), 1));

  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();
  const monthLabel = viewDate.toLocaleString("en-US", { month: "short" }) + " " + year;
  const monthTitle = viewDate.toLocaleString("en-US", { month: "long", year: "numeric" });
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const firstDay = new Date(year, month, 1).getDay();

  const { dayStatusMap, summary } = useMemo(() => {
    const map = new Map<string, { status: string; time?: string; note?: string }>();
    const targetNorm = norm(employeeName);
    const monthDoc = monthlyAttendance.find((m) => m.monthLabel === monthLabel);
    const rec = monthDoc?.records.find((r) => norm(r.employeeName) === targetNorm);

    if (rec?.daily) {
      for (const d of rec.daily) {
        map.set(d.date, { status: d.status, time: d.time });
      }
    }

    if (userId) {
      for (const l of leaves) {
        if (l.userId !== userId || l.status !== "approved" || l.deletionRequested) continue;
        const cur = new Date(l.fromDate + "T00:00:00");
        const end = new Date(l.toDate + "T00:00:00");
        while (cur <= end) {
          const ds = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, "0")}-${String(cur.getDate()).padStart(2, "0")}`;
          if (!map.has(ds)) map.set(ds, { status: "leave", note: l.leaveType || "Leave" });
          cur.setDate(cur.getDate() + 1);
        }
      }
      for (const w of wfhRequests) {
        if (w.userId !== userId || w.status !== "approved" || w.deletionRequested) continue;
        const cur = new Date(w.fromDate + "T00:00:00");
        const end = new Date(w.toDate + "T00:00:00");
        while (cur <= end) {
          const ds = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, "0")}-${String(cur.getDate()).padStart(2, "0")}`;
          if (!map.has(ds)) map.set(ds, { status: "wfh", note: "WFH" });
          cur.setDate(cur.getDate() + 1);
        }
      }
    }

    return {
      dayStatusMap: map,
      summary: {
        present: rec?.present ?? 0,
        absent: rec?.absent ?? 0,
        leaves: rec?.leaves ?? 0,
      },
    };
  }, [employeeName, leaves, monthLabel, monthlyAttendance, userId, wfhRequests]);

  const cells: Array<number | null> = [];
  for (let i = 0; i < firstDay; i += 1) cells.push(null);
  for (let d = 1; d <= daysInMonth; d += 1) cells.push(d);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-fade"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-3xl shadow-2xl w-full max-w-xl overflow-hidden animate-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="hris-banner px-6 py-5 flex items-center justify-between text-white">
          <div>
            <h3 className="font-bold text-lg sm:text-xl">{employeeName}</h3>
            <p className="text-[#FFAC80] text-xs mt-0.5">
              Personal Attendance Calendar • Code: {employeeCode || "—"}
            </p>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center transition-colors"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        <div className="p-6">
          <div className="flex items-center justify-between mb-4">
            <button
              onClick={() => setViewDate(new Date(year, month - 1, 1))}
              className="px-3 py-1.5 rounded-xl bg-[#F4F5F7] hover:bg-[#FF5800]/10 text-[#424242] hover:text-[#FF5800] text-xs font-semibold transition-colors"
            >
              ← Prev
            </button>
            <h4 className="font-bold text-[#121214] text-base">{monthTitle}</h4>
            <button
              onClick={() => setViewDate(new Date(year, month + 1, 1))}
              className="px-3 py-1.5 rounded-xl bg-[#F4F5F7] hover:bg-[#FF5800]/10 text-[#424242] hover:text-[#FF5800] text-xs font-semibold transition-colors"
            >
              Next →
            </button>
          </div>

          <div className="grid grid-cols-3 gap-3 mb-4">
            <div className="rounded-xl bg-emerald-50 border border-emerald-100 px-3 py-2 text-center">
              <div className="text-[11px] font-semibold text-emerald-700">Present</div>
              <div className="text-lg font-extrabold text-emerald-800">{summary.present}</div>
            </div>
            <div className="rounded-xl bg-amber-50 border border-amber-100 px-3 py-2 text-center">
              <div className="text-[11px] font-semibold text-amber-700">Leaves</div>
              <div className="text-lg font-extrabold text-amber-800">{summary.leaves}</div>
            </div>
            <div className="rounded-xl bg-rose-50 border border-rose-100 px-3 py-2 text-center">
              <div className="text-[11px] font-semibold text-rose-700">Absent</div>
              <div className="text-lg font-extrabold text-rose-800">{summary.absent}</div>
            </div>
          </div>

          <div className="grid grid-cols-7 gap-1.5 text-center text-[11px] font-bold text-slate-400 mb-1.5">
            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((w) => (
              <div key={w}>{w}</div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-1.5">
            {cells.map((day, idx) => {
              if (day === null) return <div key={`empty-${idx}`} className="h-11 rounded-xl bg-slate-50/50" />;
              const dateStr = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
              const entry = dayStatusMap.get(dateStr);
              const predefined = getPredefinedHolidayName(year, month, day);
              const isHoliday =
                bankHolidays.includes(dateStr) ||
                companyHolidays.includes(dateStr) ||
                predefined !== null ||
                entry?.status === "holiday";

              let cls = "bg-slate-50 text-slate-600 border-slate-100";
              let badge = "";
              if (entry?.status === "present") {
                cls = "bg-emerald-50 text-emerald-800 border-emerald-200";
                badge = entry.time || "P";
              } else if (entry?.status === "wfh") {
                cls = "bg-sky-50 text-sky-800 border-sky-200";
                badge = "WFH";
              } else if (entry?.status === "leave") {
                cls = "bg-amber-50 text-amber-800 border-amber-200";
                badge = entry.note || "L";
              } else if (entry?.status === "absent") {
                cls = "bg-rose-50 text-rose-700 border-rose-200";
                badge = "A";
              } else if (entry?.status === "halfday") {
                cls = "bg-purple-50 text-purple-800 border-purple-200";
                badge = "HD";
              } else if (isHoliday) {
                cls = "bg-[#FFF4EE] text-[#FF5800] border-[#FFAC80]/50";
                badge = predefined === "Sunday" ? "Sun" : "Hol";
              }

              return (
                <div
                  key={day}
                  className={`h-11 rounded-xl border flex flex-col items-center justify-center text-xs ${cls}`}
                >
                  <span className="font-bold leading-none">{day}</span>
                  {badge && <span className="text-[9px] font-semibold mt-0.5 truncate max-w-[48px]">{badge}</span>}
                </div>
              );
            })}
          </div>

          <div className="mt-4 flex flex-wrap gap-3 text-[11px] text-slate-500 justify-center">
            <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-emerald-400" /> Present</span>
            <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-sky-400" /> WFH</span>
            <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-amber-400" /> Leave</span>
            <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-rose-400" /> Absent</span>
            <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-[#FF5800]" /> Holiday</span>
          </div>
        </div>
      </div>
    </div>
  );
}

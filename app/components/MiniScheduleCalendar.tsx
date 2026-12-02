"use client";

import React, { useState } from "react";
import { getPredefinedHolidayName } from "@/lib/bankHolidays";

interface MiniScheduleCalendarProps {
  bankHolidays: string[];
  companyHolidays: string[];
  onOpenFullCalendar?: () => void;
}

export default function MiniScheduleCalendar({
  bankHolidays,
  companyHolidays,
  onOpenFullCalendar,
}: MiniScheduleCalendarProps) {
  const today = new Date();
  const [viewDate, setViewDate] = useState(new Date(today.getFullYear(), today.getMonth(), 1));

  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();
  const monthName = viewDate.toLocaleString("en-US", { month: "long" });
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const firstDay = new Date(year, month, 1).getDay();

  const cells: Array<number | null> = [];
  for (let i = 0; i < firstDay; i += 1) cells.push(null);
  for (let d = 1; d <= daysInMonth; d += 1) cells.push(d);

  // Upcoming holidays in the currently viewed month
  const upcomingHolidays: Array<{ date: string; day: number; name: string; type: "bank" | "company" }> = [];
  for (let d = 1; d <= daysInMonth; d += 1) {
    const dateStr = `${year}-${String(month + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const predefined = getPredefinedHolidayName(year, month, d);
    if (bankHolidays.includes(dateStr) || (predefined && predefined !== "Sunday")) {
      upcomingHolidays.push({
        date: dateStr,
        day: d,
        name: predefined || "Bank Holiday",
        type: "bank",
      });
    } else if (companyHolidays.includes(dateStr)) {
      upcomingHolidays.push({
        date: dateStr,
        day: d,
        name: "Company Holiday",
        type: "company",
      });
    }
  }

  return (
    <div className="hris-card p-5 animate-enter stagger-3">
      <div className="flex items-center justify-between mb-4">
        <button
          type="button"
          onClick={() => setViewDate(new Date(year, month - 1, 1))}
          className="w-7 h-7 rounded-lg hover:bg-orange-50 text-[#424242] hover:text-[#FF5800] flex items-center justify-center transition-colors"
          aria-label="Previous month"
        >
          ‹
        </button>
        <h3 className="text-sm font-bold text-[#121214]">
          {monthName} {year}
        </h3>
        <button
          type="button"
          onClick={() => setViewDate(new Date(year, month + 1, 1))}
          className="w-7 h-7 rounded-lg hover:bg-orange-50 text-[#424242] hover:text-[#FF5800] flex items-center justify-center transition-colors"
          aria-label="Next month"
        >
          ›
        </button>
      </div>

      <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-semibold text-slate-400 mb-1.5">
        {["S", "M", "T", "W", "T", "F", "S"].map((w, idx) => (
          <div key={idx} className="py-1">
            {w}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-1 text-center text-xs">
        {cells.map((day, idx) => {
          if (day === null) return <div key={`e-${idx}`} className="h-8" />;
          const dateStr = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
          const predefined = getPredefinedHolidayName(year, month, day);
          const isBank = bankHolidays.includes(dateStr) || predefined !== null;
          const isCompany = !isBank && companyHolidays.includes(dateStr);
          const isToday =
            today.getFullYear() === year && today.getMonth() === month && today.getDate() === day;

          return (
            <div
              key={day}
              title={
                isBank
                  ? `Bank Holiday${predefined ? ` (${predefined})` : ""}`
                  : isCompany
                  ? "Company Holiday"
                  : ""
              }
              className={`h-8 flex items-center justify-center rounded-full font-medium transition-all ${
                isToday
                  ? "bg-[#FF5800] text-white font-bold shadow-sm shadow-orange-300"
                  : isBank
                  ? "bg-rose-50 text-rose-600 font-semibold"
                  : isCompany
                  ? "bg-orange-50 text-[#FF5800] font-semibold"
                  : "text-[#424242] hover:bg-[#F4F5F7]"
              }`}
            >
              {day}
            </div>
          );
        })}
      </div>

      <div className="mt-5 pt-4 border-t border-slate-100">
        <div className="flex items-center justify-between mb-3">
          <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">
            Holidays This Month
          </span>
          {onOpenFullCalendar && (
            <button
              type="button"
              onClick={onOpenFullCalendar}
              className="text-xs font-semibold text-[#FF5800] hover:text-[#D94A00]"
            >
              Manage →
            </button>
          )}
        </div>

        {upcomingHolidays.length === 0 ? (
          <p className="text-xs text-slate-400">No special holidays this month (Sundays excluded).</p>
        ) : (
          <div className="space-y-2 max-h-44 overflow-y-auto pr-1">
            {upcomingHolidays.map((h) => (
              <div
                key={h.date}
                className="flex items-center justify-between p-2.5 rounded-xl bg-[#F4F5F7] hover:bg-orange-50/60 transition-colors"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`w-8 h-8 rounded-lg flex items-center justify-center text-xs font-bold shrink-0 ${
                      h.type === "bank"
                        ? "bg-rose-100 text-rose-600"
                        : "bg-sky-100 text-sky-600"
                    }`}
                  >
                    {h.day}
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-800 truncate">{h.name}</div>
                    <div className="text-[10px] text-slate-400">
                      {h.type === "bank" ? "Bank Holiday" : "Company Holiday"}
                    </div>
                  </div>
                </div>
                <span className="text-[11px] font-medium text-slate-400 shrink-0">{h.date}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

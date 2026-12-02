"use client";

import { useState } from "react";
import { FIXED_BANK_HOLIDAYS, getPredefinedHolidayName } from "@/lib/bankHolidays";

interface HolidayCalendarProps {
  bankHolidays: string[];
  companyHolidays: string[];
  companyHolidayTitles?: Record<string, string>;
  onCompanyHolidaysChange?: (holidays: string[]) => void;
  onRequestToggleCompanyHoliday?: (dateStr: string, isCurrentlyHoliday: boolean) => void;
  isAdmin: boolean;
}

export default function HolidayCalendar({
  bankHolidays,
  companyHolidays,
  companyHolidayTitles,
  onCompanyHolidaysChange,
  onRequestToggleCompanyHoliday,
  isAdmin,
}: HolidayCalendarProps) {
  const today = new Date();
  const [currentDate, setCurrentDate] = useState(new Date(today.getFullYear(), today.getMonth(), 1));
  const [localSelectedHolidays, setLocalSelectedHolidays] = useState<Set<string>>(
    new Set(companyHolidays)
  );
  // When controlled via confirmation modal callback, always reflect latest saved `companyHolidays` prop
  const selectedHolidays = onRequestToggleCompanyHoliday
    ? new Set(companyHolidays)
    : localSelectedHolidays;

  const daysInMonth = (date: Date) => {
    return new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  };

  const firstDayOfMonth = (date: Date) => {
    return new Date(date.getFullYear(), date.getMonth(), 1).getDay();
  };

  const formatDate = (year: number, month: number, day: number) => {
    return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  };

  const isPredefinedHoliday = (y: number, m: number, d: number): boolean => {
    if (new Date(y, m, d).getDay() === 0) return true; // Sunday
    return FIXED_BANK_HOLIDAYS.some((h) => h.month === m + 1 && h.day === d);
  };

  const toggleHoliday = (date: string, y: number, m: number, d: number) => {
    if (!isAdmin) return;
    // Don't allow toggling bank holidays or predefined/Sunday holidays
    if (bankHolidays.includes(date) || isPredefinedHoliday(y, m, d)) return;

    if (onRequestToggleCompanyHoliday) {
      onRequestToggleCompanyHoliday(date, selectedHolidays.has(date));
      return;
    }

    const newHolidays = new Set(localSelectedHolidays);
    if (newHolidays.has(date)) {
      newHolidays.delete(date);
    } else {
      newHolidays.add(date);
    }
    setLocalSelectedHolidays(newHolidays);
    onCompanyHolidaysChange?.(Array.from(newHolidays));
  };

  const goToPreviousMonth = () => {
    setCurrentDate(new Date(currentDate.getFullYear(), currentDate.getMonth() - 1));
  };

  const goToNextMonth = () => {
    setCurrentDate(new Date(currentDate.getFullYear(), currentDate.getMonth() + 1));
  };

  const year = currentDate.getFullYear();
  const month = currentDate.getMonth();
  const monthName = currentDate.toLocaleString("default", { month: "long" });
  const days = daysInMonth(currentDate);
  const firstDay = firstDayOfMonth(currentDate);

  const weekDays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const calendarDays = [];

  for (let i = 0; i < firstDay; i++) {
    calendarDays.push(null);
  }

  for (let i = 1; i <= days; i++) {
    calendarDays.push(i);
  }

  return (
    <div className="w-full max-w-4xl mx-auto">
      {/* Month Navigation */}
      <div className="flex items-center justify-between mb-6">
        <button
          onClick={goToPreviousMonth}
          className="px-4 py-2 bg-[#FF5800] hover:bg-[#E04D00] text-white rounded-lg transition-colors font-semibold shadow-sm"
        >
          ← Previous
        </button>
        <h2 className="text-3xl font-bold text-[#121214]">
          {monthName} {year}
        </h2>
        <button
          onClick={goToNextMonth}
          className="px-4 py-2 bg-[#FF5800] hover:bg-[#E04D00] text-white rounded-lg transition-colors font-semibold shadow-sm"
        >
          Next →
        </button>
      </div>

      {/* Legend */}
      <div className="flex gap-6 mb-6 pl-2">
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 bg-red-100 border-2 border-red-500 rounded"></div>
          <span className="text-sm font-medium text-gray-700">Bank Holiday</span>
        </div>
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 bg-blue-100 border-2 border-blue-500 rounded"></div>
          <span className="text-sm font-medium text-gray-700">Company Holiday</span>
        </div>
      </div>

      {/* Calendar Grid */}
      <div className="bg-white rounded-xl border-2 border-gray-200 overflow-hidden shadow-lg">
        {/* Week Day Headers */}
        <div className="grid grid-cols-7 bg-gray-100 border-b-2 border-gray-200">
          {weekDays.map((day) => (
            <div
              key={day}
              className="p-4 text-center font-semibold text-gray-700 text-sm"
            >
              {day}
            </div>
          ))}
        </div>

        {/* Date Grid */}
        <div className="grid grid-cols-7">
          {calendarDays.map((day, index) => {
            if (day === null) {
              return (
                <div
                  key={`empty-${index}`}
                  className="p-4 bg-gray-50 aspect-square"
                />
              );
            }

            const dateStr = formatDate(year, month, day);
            const predefinedHolidayName = getPredefinedHolidayName(year, month, day);
            const isBankHoliday = bankHolidays.includes(dateStr) || predefinedHolidayName !== null;
            const isCompanyHoliday = !isBankHoliday && selectedHolidays.has(dateStr);
            const companyTitle = companyHolidayTitles?.[dateStr];
            const isToday = !isBankHoliday && new Date().toDateString() === new Date(year, month, day).toDateString();

            return (
              <div
                key={day}
                onClick={() => toggleHoliday(dateStr, year, month, day)}
                className={`p-4 aspect-square border border-gray-200 flex items-center justify-center rounded-lg text-center transition-all relative ${
                  isBankHoliday
                    ? "bg-red-100 border-red-300 cursor-default"
                    : isCompanyHoliday
                    ? "bg-blue-100 border-blue-300 cursor-pointer hover:shadow-md"
                    : isToday
                    ? "bg-yellow-50 border-yellow-300 cursor-pointer hover:shadow-md"
                    : isAdmin
                    ? "bg-white hover:bg-gray-50 cursor-pointer hover:shadow-md"
                    : "bg-white cursor-default"
                }`}
                title={
                  isBankHoliday
                    ? `Bank Holiday${predefinedHolidayName && predefinedHolidayName !== "Sunday" ? ` — ${predefinedHolidayName}` : ""}`
                    : isCompanyHoliday
                    ? `Company Holiday${companyTitle ? ` — ${companyTitle}` : ""} (click to manage/cancel)`
                    : isAdmin
                    ? "Click to mark as company holiday"
                    : ""
                }
              >
                <div className="flex flex-col items-center gap-1">
                  <span className="font-semibold text-gray-900">{day}</span>
                  {isBankHoliday && (
                    <span className="text-xs font-bold text-red-600">
                      {predefinedHolidayName === "Sunday" ? "Sun" : "BH"}
                    </span>
                  )}
                  {isCompanyHoliday && (
                    <span className="text-xs font-bold text-blue-600">
                      CH 🎉
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Info for Non-Admin Users */}
      {!isAdmin && (
        <div className="mt-6 p-4 bg-blue-50 border border-blue-200 rounded-lg">
          <p className="text-sm text-blue-700">
            <strong>Bank Holidays (Red):</strong> National and bank holidays set by the organization.
          </p>
          <p className="text-sm text-blue-700 mt-2">
            <strong>Company Holidays (Blue):</strong> Additional holidays set by your admin.
          </p>
        </div>
      )}

      {/* Info for Admin Users */}
      {isAdmin && (
        <div className="mt-6 p-4 bg-[#FFF4EE] border border-[#FFAC80]/60 rounded-lg">
          <p className="text-sm text-[#B83D00]">
            <strong>Bank Holidays (Red):</strong> Pre-defined national and bank holidays. Cannot be modified.
          </p>
          <p className="text-sm text-[#B83D00] mt-2">
            <strong>Company Holidays (Blue):</strong> Click on any date to mark/unmark it as a company holiday. These will be visible to all employees.
          </p>
        </div>
      )}
    </div>
  );
}

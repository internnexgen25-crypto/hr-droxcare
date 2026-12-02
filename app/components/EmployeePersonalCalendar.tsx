"use client";

import React, { useMemo, useState } from "react";
import { getPredefinedHolidayName, isPredefinedBankHoliday } from "@/lib/bankHolidays";
import type { LeaveRequest, WfhRequest } from "@/lib/types";
import type { AttendanceDayEntry } from "@/types/attendance";

export interface EmployeeMonthRecordInput {
  monthLabel: string;
  fileName?: string;
  present: number;
  absent: number;
  leaves: number;
  daily?: AttendanceDayEntry[];
}

interface EmployeePersonalCalendarProps {
  monthRecords: EmployeeMonthRecordInput[];
  leaves: LeaveRequest[];
  wfhRequests: WfhRequest[];
  bankHolidays: string[];
  companyHolidays: string[];
  onOpenFullCalendar?: () => void;
  onApplyLeaveForDate?: (dateStr: string) => void;
}

type DayKind =
  | "holiday"
  | "leave"
  | "wfh"
  | "halfday"
  | "present"
  | "absent"
  | "pending"
  | "unmarked";

interface ResolvedDayInfo {
  dateStr: string;
  day: number;
  kind: DayKind;
  shortLabel: string;
  detailText: string;
  badgeText?: string;
  punchTime?: string;
  reason?: string;
}

function parseMonthLabelDate(monthLabel: string): { year: number; monthIndex: number } | null {
  const cleaned = String(monthLabel || "").replace(/-/g, " ").trim();
  const parsed = new Date(`01 ${cleaned}`);
  if (Number.isNaN(parsed.getTime())) return null;
  return { year: parsed.getFullYear(), monthIndex: parsed.getMonth() };
}

function dateInRange(dateStr: string, fromDate: string, toDate: string): boolean {
  if (!fromDate) return false;
  const end = toDate && toDate >= fromDate ? toDate : fromDate;
  return dateStr >= fromDate && dateStr <= end;
}

const DAY_TILE_STYLES: Record<DayKind, string> = {
  holiday: "bg-amber-300/90 hover:bg-amber-300 text-amber-950",
  leave: "bg-slate-200 hover:bg-slate-300/90 text-slate-900",
  wfh: "bg-blue-600 hover:bg-blue-700 text-white",
  halfday: "bg-[#121214] hover:bg-black text-white",
  present: "bg-emerald-300/90 hover:bg-emerald-300 text-emerald-950",
  absent: "bg-rose-300/90 hover:bg-rose-300 text-rose-950",
  pending: "bg-[#FFF4EE] hover:bg-orange-100 text-[#B83D00] border border-dashed border-[#FF5800]",
  unmarked: "bg-slate-100/80 hover:bg-slate-200/70 text-slate-600",
};

export default function EmployeePersonalCalendar({
  monthRecords,
  leaves,
  wfhRequests,
  bankHolidays,
  companyHolidays,
  onOpenFullCalendar,
  onApplyLeaveForDate,
}: EmployeePersonalCalendarProps) {
  const today = useMemo(() => new Date(), []);
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;

  const [viewDate, setViewDate] = useState(
    () => new Date(today.getFullYear(), today.getMonth(), 1)
  );
  const [selectedDateStr, setSelectedDateStr] = useState<string | null>(todayStr);

  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();
  const monthName = viewDate.toLocaleString("en-US", { month: "long" });
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const firstDay = new Date(year, month, 1).getDay();

  // Match uploaded monthly attendance record for the currently viewed month
  const matchedMonthRecord = useMemo(() => {
    return (
      monthRecords.find((m) => {
        if (m.fileName === "leave-generated") return false;
        const parsed = parseMonthLabelDate(m.monthLabel);
        return parsed?.year === year && parsed?.monthIndex === month;
      }) ??
      monthRecords.find((m) => {
        const parsed = parseMonthLabelDate(m.monthLabel);
        return parsed?.year === year && parsed?.monthIndex === month;
      }) ??
      null
    );
  }, [monthRecords, year, month]);

  const dailyByDate = useMemo(() => {
    const map = new Map<string, AttendanceDayEntry>();
    for (const entry of matchedMonthRecord?.daily ?? []) {
      if (entry?.date) map.set(entry.date, entry);
    }
    return map;
  }, [matchedMonthRecord]);

  const bankHolidaySet = useMemo(() => new Set(bankHolidays || []), [bankHolidays]);
  const companyHolidaySet = useMemo(() => new Set(companyHolidays || []), [companyHolidays]);

  const activeLeaves = useMemo(
    () => (leaves || []).filter((l) => l.deletionStatus !== "approved"),
    [leaves]
  );

  const activeWfh = useMemo(
    () => (wfhRequests || []).filter((w) => w.deletionStatus !== "approved"),
    [wfhRequests]
  );

  const resolvedDays = useMemo(() => {
    const items: ResolvedDayInfo[] = [];

    for (let day = 1; day <= daysInMonth; day += 1) {
      const dateStr = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const predefined = getPredefinedHolidayName(year, month, day);
      const isBank = bankHolidaySet.has(dateStr) || isPredefinedBankHoliday(dateStr);
      const isCompany = !isBank && companyHolidaySet.has(dateStr);

      const entry = dailyByDate.get(dateStr);
      const matchingLeaves = activeLeaves.filter((l) => dateInRange(dateStr, l.fromDate, l.toDate));
      const approvedPaidLeave = matchingLeaves.find(
        (l) => l.status === "approved" && l.leaveType !== "UL"
      );
      const approvedUlLeave = matchingLeaves.find(
        (l) => l.status === "approved" && l.leaveType === "UL"
      );
      const pendingLeave = matchingLeaves.find((l) => l.status === "pending");
      const rejectedLeave = matchingLeaves.find((l) => l.status === "rejected");

      const matchingWfh = activeWfh.filter((w) => dateInRange(dateStr, w.fromDate, w.toDate));
      const approvedWfh = matchingWfh.find((w) => w.status === "approved");
      const pendingWfh = matchingWfh.find((w) => w.status === "pending");

      if (isBank || isCompany) {
        const holName = isBank
          ? predefined && predefined !== "Sunday"
            ? predefined
            : bankHolidaySet.has(dateStr)
            ? "Bank Holiday"
            : "Sunday (Weekly Off)"
          : "Company Holiday";
        items.push({
          dateStr,
          day,
          kind: "holiday",
          shortLabel: isBank ? "Bank Holiday" : "Company Holiday",
          detailText: holName,
        });
        continue;
      }

      if (entry?.status) {
        const lt = entry.leaveType || approvedPaidLeave?.leaveType;
        if (entry.status === "holiday") {
          items.push({
            dateStr,
            day,
            kind: "holiday",
            shortLabel: "Holiday",
            detailText: "Bank / Company Holiday",
          });
        } else if (entry.status === "leave") {
          items.push({
            dateStr,
            day,
            kind: "leave",
            shortLabel: `Leave${lt ? ` (${lt})` : ""}`,
            detailText: `Approved Paid Leave${lt ? ` (${lt})` : ""}`,
            badgeText: lt || "LV",
            reason: approvedPaidLeave?.reason,
          });
        } else if (entry.status === "wfh") {
          items.push({
            dateStr,
            day,
            kind: "wfh",
            shortLabel: "WFH Approved",
            detailText: "Work From Home Approved",
            badgeText: "WFH",
            reason: approvedWfh?.reason,
          });
        } else if (entry.status === "halfday") {
          items.push({
            dateStr,
            day,
            kind: "halfday",
            shortLabel: "Half Day",
            detailText: "Half Day Recorded",
            punchTime: entry.time || undefined,
          });
        } else if (entry.status === "present") {
          items.push({
            dateStr,
            day,
            kind: "present",
            shortLabel: "Present",
            detailText: "Present in Office",
            punchTime: entry.time || undefined,
          });
        } else {
          const unpaidReason = approvedUlLeave
            ? `Unpaid Leave (UL)${approvedUlLeave.reason ? ` — ${approvedUlLeave.reason}` : ""}`
            : rejectedLeave
            ? `Absent / Rejected Leave${rejectedLeave.reason ? ` — ${rejectedLeave.reason}` : ""}`
            : "Absent / Unpaid Leave";
          items.push({
            dateStr,
            day,
            kind: "absent",
            shortLabel: approvedUlLeave ? "Unpaid Leave" : "Absent",
            detailText: unpaidReason,
          });
        }
        continue;
      }

      if (approvedPaidLeave) {
        const lt = approvedPaidLeave.leaveType || "PL";
        items.push({
          dateStr,
          day,
          kind: "leave",
          shortLabel: `Leave (${lt})`,
          detailText: `Approved Paid Leave (${lt})`,
          badgeText: lt,
          reason: approvedPaidLeave.reason,
        });
      } else if (approvedWfh) {
        items.push({
          dateStr,
          day,
          kind: "wfh",
          shortLabel: "WFH Approved",
          detailText: "Work From Home Approved",
          badgeText: "WFH",
          reason: approvedWfh.reason,
        });
      } else if (approvedUlLeave) {
        items.push({
          dateStr,
          day,
          kind: "absent",
          shortLabel: "Unpaid Leave (UL)",
          detailText: "Approved Unpaid Leave (Loss of Pay)",
          badgeText: "UL",
          reason: approvedUlLeave.reason,
        });
      } else if (pendingLeave) {
        const lt = pendingLeave.leaveType || "Leave";
        items.push({
          dateStr,
          day,
          kind: "pending",
          shortLabel: `Pending (${lt})`,
          detailText: `Pending Leave Request (${lt})`,
          reason: pendingLeave.reason,
        });
      } else if (pendingWfh) {
        items.push({
          dateStr,
          day,
          kind: "pending",
          shortLabel: "Pending WFH",
          detailText: "Pending Work From Home Request",
          reason: pendingWfh.reason,
        });
      } else if (rejectedLeave) {
        items.push({
          dateStr,
          day,
          kind: "absent",
          shortLabel: "Rejected Leave",
          detailText: "Leave Rejected (Counts as Absent / Unpaid if taken)",
          reason: rejectedLeave.reason,
        });
      } else {
        items.push({
          dateStr,
          day,
          kind: "unmarked",
          shortLabel: "No status yet",
          detailText:
            dateStr > todayStr
              ? "Upcoming working day"
              : "No attendance record uploaded for this date",
        });
      }
    }

    return items;
  }, [daysInMonth, year, month, bankHolidaySet, companyHolidaySet, dailyByDate, activeLeaves, activeWfh, todayStr]);

  const summary = useMemo(() => {
    if (matchedMonthRecord) {
      return {
        present: matchedMonthRecord.present,
        leaves: matchedMonthRecord.leaves,
        absent: matchedMonthRecord.absent,
        wfh: resolvedDays.filter((d) => d.kind === "wfh").length,
      };
    }
    return {
      present: resolvedDays.filter((d) => d.kind === "present" || d.kind === "wfh").length,
      leaves: resolvedDays.filter((d) => d.kind === "leave").length,
      absent: resolvedDays.filter((d) => d.kind === "absent").length,
      wfh: resolvedDays.filter((d) => d.kind === "wfh").length,
    };
  }, [matchedMonthRecord, resolvedDays]);

  const upcomingHolidays = useMemo(() => {
    const list: Array<{ date: string; day: number; name: string; type: "bank" | "company" }> = [];
    for (let d = 1; d <= daysInMonth; d += 1) {
      const dateStr = `${year}-${String(month + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      const predefined = getPredefinedHolidayName(year, month, d);
      if (bankHolidaySet.has(dateStr) || (predefined && predefined !== "Sunday")) {
        list.push({
          date: dateStr,
          day: d,
          name: predefined || "Bank Holiday",
          type: "bank",
        });
      } else if (companyHolidaySet.has(dateStr)) {
        list.push({
          date: dateStr,
          day: d,
          name: "Company Holiday",
          type: "company",
        });
      }
    }
    return list;
  }, [daysInMonth, year, month, bankHolidaySet, companyHolidaySet]);

  const selectedDayInfo =
    resolvedDays.find((d) => d.dateStr === selectedDateStr) ?? null;

  const isViewingCurrentMonth =
    year === today.getFullYear() && month === today.getMonth();

  return (
    <div className="hris-card p-5 sm:p-6 animate-enter stagger-3">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 mb-4">
        <div>
          <h3 className="text-base sm:text-lg font-bold text-[#121214]">
            {monthName} {year}
          </h3>
          <p className="text-[11px] text-slate-400">
            Personal attendance, leaves &amp; holiday calendar
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          {!isViewingCurrentMonth && (
            <button
              type="button"
              onClick={() => {
                setViewDate(new Date(today.getFullYear(), today.getMonth(), 1));
                setSelectedDateStr(todayStr);
              }}
              className="px-2.5 py-1 rounded-lg bg-[#FFF4EE] hover:bg-orange-100 text-[#B83D00] text-[11px] font-bold transition-colors"
            >
              Today
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setViewDate(new Date(year, month - 1, 1));
              setSelectedDateStr(null);
            }}
            className="w-8 h-8 rounded-xl border border-slate-200 hover:bg-orange-50 text-[#424242] hover:text-[#FF5800] flex items-center justify-center font-bold transition-colors"
            aria-label="Previous month"
          >
            ‹
          </button>
          <button
            type="button"
            onClick={() => {
              setViewDate(new Date(year, month + 1, 1));
              setSelectedDateStr(null);
            }}
            className="w-8 h-8 rounded-xl border border-slate-200 hover:bg-orange-50 text-[#424242] hover:text-[#FF5800] flex items-center justify-center font-bold transition-colors"
            aria-label="Next month"
          >
            ›
          </button>
        </div>
      </div>

      {/* Quick Monthly Counters */}
      <div className="grid grid-cols-4 gap-2 mb-4">
        <div className="rounded-xl bg-emerald-50 border border-emerald-100 px-2.5 py-2 text-center">
          <div className="text-sm font-extrabold text-emerald-700">{summary.present}</div>
          <div className="text-[10px] font-semibold text-emerald-600">Present</div>
        </div>
        <div className="rounded-xl bg-slate-100 border border-slate-200/80 px-2.5 py-2 text-center">
          <div className="text-sm font-extrabold text-slate-800">{summary.leaves}</div>
          <div className="text-[10px] font-semibold text-slate-500">Leaves</div>
        </div>
        <div className="rounded-xl bg-blue-50 border border-blue-100 px-2.5 py-2 text-center">
          <div className="text-sm font-extrabold text-blue-700">{summary.wfh}</div>
          <div className="text-[10px] font-semibold text-blue-600">WFH</div>
        </div>
        <div className="rounded-xl bg-rose-50 border border-rose-100 px-2.5 py-2 text-center">
          <div className="text-sm font-extrabold text-rose-700">{summary.absent}</div>
          <div className="text-[10px] font-semibold text-rose-600">Absent</div>
        </div>
      </div>

      {/* Calendar Box */}
      <div className="rounded-2xl border border-slate-200/80 bg-[#F8F9FA] p-3.5 sm:p-4">
        <div className="grid grid-cols-7 text-[11px] font-semibold text-slate-500 mb-2">
          {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
            <div key={d} className="text-center py-0.5">
              {d}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-1.5">
          {Array.from({ length: firstDay }).map((_, idx) => (
            <div key={`empty-${idx}`} className="h-9 sm:h-10" />
          ))}

          {resolvedDays.map((item) => {
            const isToday = item.dateStr === todayStr;
            const isSelected = item.dateStr === selectedDateStr;
            return (
              <button
                key={item.dateStr}
                type="button"
                onClick={() => setSelectedDateStr(item.dateStr)}
                className={`group relative h-9 sm:h-10 rounded-lg text-xs font-semibold flex flex-col items-center justify-center transition-all ${
                  DAY_TILE_STYLES[item.kind]
                } ${
                  isSelected
                    ? "ring-2 ring-[#121214] ring-offset-1 scale-[1.03] shadow-sm"
                    : isToday
                    ? "ring-2 ring-[#FF5800] ring-offset-1"
                    : ""
                }`}
                title={`${item.dateStr} — ${item.shortLabel}`}
              >
                <span className="leading-none">{item.day}</span>
                {item.badgeText && (
                  <span className="text-[8px] font-extrabold uppercase tracking-tight leading-none mt-0.5 opacity-85">
                    {item.badgeText}
                  </span>
                )}

                {/* Floating white pill tooltip on hover */}
                <div className="pointer-events-none absolute left-1/2 bottom-full z-20 mb-1.5 w-max max-w-[170px] -translate-x-1/2 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[10px] font-bold text-slate-800 shadow-lg opacity-0 transition-opacity group-hover:opacity-100 whitespace-nowrap">
                  {item.shortLabel}
                </div>
              </button>
            );
          })}
        </div>

        {/* Selected Day Details Pill */}
        {selectedDayInfo && (
          <div className="mt-3.5 rounded-xl border border-slate-200 bg-white p-3 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-bold text-[#121214]">
                  {new Date(`${selectedDayInfo.dateStr}T00:00:00`).toLocaleDateString("en-US", {
                    weekday: "short",
                    day: "numeric",
                    month: "short",
                    year: "numeric",
                  })}
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                    DAY_TILE_STYLES[selectedDayInfo.kind]
                  }`}
                >
                  {selectedDayInfo.shortLabel}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 mt-1 truncate">
                {selectedDayInfo.detailText}
                {selectedDayInfo.punchTime ? ` • Time: ${selectedDayInfo.punchTime}` : ""}
              </p>
              {selectedDayInfo.reason && (
                <p className="text-[11px] text-slate-400 italic truncate mt-0.5">
                  &ldquo;{selectedDayInfo.reason}&rdquo;
                </p>
              )}
            </div>

            {onApplyLeaveForDate && selectedDayInfo.kind !== "holiday" && (
              <button
                type="button"
                onClick={() => onApplyLeaveForDate(selectedDayInfo.dateStr)}
                className="shrink-0 px-2.5 py-1.5 rounded-lg bg-[#FFF4EE] hover:bg-[#FF5800] text-[#B83D00] hover:text-white text-[11px] font-bold transition-colors"
              >
                Apply Leave
              </button>
            )}
          </div>
        )}

        {/* Color Legend */}
        <div className="mt-3.5 grid grid-cols-2 sm:grid-cols-3 gap-x-2 gap-y-2 text-[11px] text-slate-600">
          <div className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm bg-emerald-300 shrink-0" />
            <span>Present</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm bg-rose-300 shrink-0" />
            <span>Absent / UL</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm bg-amber-300 shrink-0" />
            <span>Holiday</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm bg-slate-200 border border-slate-300 shrink-0" />
            <span>Leave Approved</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm bg-blue-600 shrink-0" />
            <span>WFH Approved</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm bg-[#121214] shrink-0" />
            <span>Half Day</span>
          </div>
          <div className="flex items-center gap-1.5 col-span-2 sm:col-span-3">
            <span className="w-3 h-3 rounded-sm bg-[#FFF4EE] border border-dashed border-[#FF5800] shrink-0" />
            <span>Pending Request • Orange ring marks Today</span>
          </div>
        </div>
      </div>

      {/* Holidays This Month */}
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
              Holidays &amp; Policies →
            </button>
          )}
        </div>

        {upcomingHolidays.length === 0 ? (
          <p className="text-xs text-slate-400">
            No special holidays this month (Sundays excluded).
          </p>
        ) : (
          <div className="space-y-2 max-h-40 overflow-y-auto pr-1">
            {upcomingHolidays.map((h) => (
              <div
                key={h.date}
                className="flex items-center justify-between p-2.5 rounded-xl bg-[#F4F5F7] hover:bg-orange-50/60 transition-colors"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`w-8 h-8 rounded-lg flex items-center justify-center text-xs font-bold shrink-0 ${
                      h.type === "bank"
                        ? "bg-amber-100 text-amber-800"
                        : "bg-sky-100 text-sky-700"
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

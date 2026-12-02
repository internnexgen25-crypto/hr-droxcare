"use client";

import React from "react";
import type { PayslipRecord } from "@/lib/payroll";
import type { getEmployeeSalarySummary } from "@/lib/salaryBreakdown";

type EmployeeSalarySummary = ReturnType<typeof getEmployeeSalarySummary>;

interface SalaryCalculationBreakdownProps {
  monthLabel: string;
  payslip?: PayslipRecord | null;
  salarySummary: EmployeeSalarySummary;
  attendance?: {
    present: number;
    absent: number;
    leaves: number;
  } | null;
  compact?: boolean;
}

function getCalendarDays(monthLabel: string): number {
  const d = new Date(`01 ${monthLabel}`);
  if (Number.isNaN(d.getTime())) return 30;
  return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
}

function fmt(amount: number): string {
  return `₹${Math.round(Number(amount) || 0).toLocaleString("en-IN")}`;
}

export default function SalaryCalculationBreakdown({
  monthLabel,
  payslip,
  salarySummary,
  attendance,
  compact = false,
}: SalaryCalculationBreakdownProps) {
  const daysInMonth = getCalendarDays(monthLabel);
  const isDirect = Boolean(payslip?.isDirect ?? salarySummary.isDirect);

  const masterBasic = payslip
    ? Math.round(payslip.master?.basic ?? payslip.basicSalary ?? salarySummary.basic)
    : salarySummary.basic;
  const masterHra = payslip
    ? Math.round(payslip.master?.hra ?? salarySummary.hra)
    : isDirect
    ? 0
    : salarySummary.hra;
  const masterOther = payslip
    ? Math.round(payslip.master?.other ?? salarySummary.otherAllowances)
    : isDirect
    ? 0
    : salarySummary.otherAllowances;
  const masterTotal = isDirect ? masterBasic : masterBasic + masterHra + masterOther;

  const presentDays = payslip
    ? Number(payslip.attendance?.presentDays ?? 0)
    : Number(attendance?.present ?? 0);
  const leaveDays = payslip
    ? Number(payslip.attendance?.leaveDays ?? 0)
    : Number(attendance?.leaves ?? 0);
  const absentDays = payslip
    ? Number(payslip.attendance?.absentDays ?? 0)
    : Number(attendance?.absent ?? 0);

  const rawSum = presentDays + absentDays + leaveDays;
  const totalDays = payslip
    ? Math.max(payslip.attendance?.totalWorkingDays || 0, rawSum > 0 ? Math.min(rawSum, daysInMonth) : daysInMonth)
    : rawSum > 0
    ? Math.min(rawSum, daysInMonth)
    : daysInMonth;

  const paidDays = Math.min(totalDays, presentDays + leaveDays);
  const ratio =
    isDirect
      ? 1
      : presentDays === 0 && leaveDays === 0
      ? 0
      : totalDays > 0
      ? Math.min(1, paidDays / totalDays)
      : 0;

  const earnedBasic = payslip
    ? Math.round(payslip.earnings?.earnedSalary ?? 0)
    : isDirect
    ? masterBasic
    : Math.round(masterBasic * ratio);
  const earnedHra = payslip
    ? Math.round(payslip.earnings?.hra ?? 0)
    : isDirect
    ? 0
    : Math.round(masterHra * ratio);
  const earnedOther = payslip
    ? Math.round(payslip.earnings?.otherAllowances ?? 0)
    : isDirect
    ? 0
    : Math.round(masterOther * ratio);

  const reimbursements = Array.isArray(payslip?.overrides?.reimbursements)
    ? payslip!.overrides!.reimbursements!
    : [];
  const reimbTotal = reimbursements.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);

  const earnedGross = payslip
    ? Math.round(payslip.earnings?.grossSalary ?? earnedBasic + earnedHra + earnedOther)
    : earnedBasic + earnedHra + earnedOther;

  const isFeb = monthLabel.toLowerCase().includes("feb");
  const ptTax = payslip
    ? Math.round(payslip.deductions?.tax ?? 0)
    : !isDirect && masterBasic >= 7500 && earnedGross > 0
    ? isFeb
      ? 300
      : 200
    : 0;
  const absentDeduction = payslip ? Math.round(payslip.deductions?.absentDeduction ?? 0) : 0;
  const otherDeductions = payslip ? Math.round(payslip.deductions?.otherDeductions ?? 0) : 0;
  const pf = payslip ? Math.round(payslip.deductions?.pf ?? 0) : 0;
  const totalDeductions = payslip
    ? Math.round(payslip.deductions?.totalDeductions ?? pf + ptTax + absentDeduction + otherDeductions)
    : pf + ptTax + absentDeduction + otherDeductions;
  const netSalary = payslip
    ? Math.max(0, Math.round(payslip.netSalary ?? earnedGross - totalDeductions))
    : Math.max(0, earnedGross - totalDeductions);

  const isOverridden = Boolean(payslip?.overrides);
  const hasAttendanceOrPayslip = Boolean(payslip) || Boolean(attendance && rawSum > 0);

  return (
    <div className={compact ? "space-y-4" : "space-y-5"}>
      {/* Top summary strip */}
      <div className="rounded-2xl bg-gradient-to-r from-orange-50 via-[#F8F9FA] to-orange-50/70 border border-orange-200/80 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-bold uppercase tracking-wider text-[#FF5800]">
              {monthLabel} Salary Summary
            </span>
            {payslip ? (
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">
                Generated Payslip
              </span>
            ) : hasAttendanceOrPayslip ? (
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-orange-100 text-[#FF5800]">
                Live Attendance Estimate
              </span>
            ) : (
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-700">
                Attendance Pending
              </span>
            )}
            {isDirect && (
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#121214] text-[#FFAC80]">
                Fixed Monthly Retainer
              </span>
            )}
            {isOverridden && (
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
                Admin Adjusted
              </span>
            )}
          </div>
          <p className="text-xs sm:text-sm text-[#424242] font-medium">
            Overview of your paid attendance, earned salary components, and deductions.
          </p>
        </div>
        <div className="text-left sm:text-right shrink-0">
          <div className="text-[11px] uppercase font-semibold text-slate-400">Net Take-Home</div>
          <div className="text-xl sm:text-2xl font-black text-[#121214]">{fmt(netSalary)}</div>
        </div>
      </div>

      {masterTotal <= 0 && (
        <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs sm:text-sm text-amber-800">
          Your master salary package has not been assigned by Admin yet (currently ₹0). Once configured, your monthly salary breakdown will appear automatically.
        </div>
      )}

      {/* Attendance & Salary Summary KPIs */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="rounded-xl bg-slate-50 border border-slate-100 p-3">
          <div className="text-[11px] text-slate-400 font-semibold uppercase">Paid Days</div>
          <div className="text-base sm:text-lg font-extrabold text-slate-800 mt-0.5">
            {paidDays} <span className="text-xs font-normal text-slate-500">/ {totalDays}</span>
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {presentDays} Present, {leaveDays} Leave
          </div>
        </div>

        <div className="rounded-xl bg-slate-50 border border-slate-100 p-3">
          <div className="text-[11px] text-slate-400 font-semibold uppercase">Absent (LOP)</div>
          <div className={`text-base sm:text-lg font-extrabold mt-0.5 ${absentDays > 0 ? "text-rose-600" : "text-emerald-600"}`}>
            {absentDays} days
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {absentDays > 0 ? "Loss of pay days" : "Zero loss of pay"}
          </div>
        </div>

        <div className="rounded-xl bg-[#F4F5F7] border border-slate-200/70 p-3">
          <div className="text-[11px] text-slate-500 font-semibold uppercase">Earned Gross</div>
          <div className="text-base sm:text-lg font-extrabold text-[#FF5800] mt-0.5">{fmt(earnedGross)}</div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            Before deductions
          </div>
        </div>

        <div className="rounded-xl bg-slate-50 border border-slate-100 p-3">
          <div className="text-[11px] text-slate-400 font-semibold uppercase">Total Deductions</div>
          <div className="text-base sm:text-lg font-extrabold text-rose-600 mt-0.5">{fmt(totalDeductions)}</div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            Taxes &amp; adjustments
          </div>
        </div>
      </div>

      {/* Side-by-side Earnings & Deductions Summary */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Earnings Table */}
        <div className="rounded-2xl border border-slate-200 overflow-hidden bg-white">
          <div className="px-4 py-2.5 bg-[#F4F5F7] border-b border-slate-200 flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-[#121214]">
              Earnings
            </span>
            <span className="text-xs font-bold text-[#FF5800]">Monthly Breakup</span>
          </div>
          <div className="divide-y divide-slate-100 text-xs sm:text-sm">
            <div className="px-4 py-2.5 flex items-center justify-between gap-2">
              <div>
                <div className="font-semibold text-slate-800">Basic Salary</div>
              </div>
              <div className="text-right">
                <div className="font-bold text-slate-900">{fmt(earnedBasic)}</div>
              </div>
            </div>

            {!isDirect && (
              <>
                <div className="px-4 py-2.5 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-slate-800">HRA</div>
                  </div>
                  <div className="text-right">
                    <div className="font-bold text-slate-900">{fmt(earnedHra)}</div>
                  </div>
                </div>

                <div className="px-4 py-2.5 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-slate-800">Other Allowances</div>
                  </div>
                  <div className="text-right">
                    <div className="font-bold text-slate-900">{fmt(earnedOther)}</div>
                  </div>
                </div>
              </>
            )}

            {reimbTotal > 0 && (
              <div className="px-4 py-2.5 flex items-center justify-between gap-2 bg-emerald-50/40">
                <div>
                  <div className="font-semibold text-emerald-800">Reimbursements</div>
                  <div className="text-[11px] text-emerald-600">
                    {reimbursements.map((r) => `${r.reason || "Allowance"}: ${fmt(r.amount)}`).join(", ")}
                  </div>
                </div>
                <div className="font-bold text-emerald-700">+{fmt(reimbTotal)}</div>
              </div>
            )}

            <div className="px-4 py-2.5 bg-[#121214] flex items-center justify-between font-bold text-white">
              <span>Earned Gross Total</span>
              <span className="text-[#FFAC80]">{fmt(earnedGross)}</span>
            </div>
          </div>
        </div>

        {/* Deductions & Net Table */}
        <div className="rounded-2xl border border-slate-200 overflow-hidden bg-white flex flex-col justify-between">
          <div>
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-600">
                Deductions &amp; Net Pay
              </span>
              <span className="text-xs font-bold text-rose-600">Monthly Deductions</span>
            </div>
            <div className="divide-y divide-slate-100 text-xs sm:text-sm">
              <div className="px-4 py-2.5 flex items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-slate-800">Professional Tax (PT)</div>
                  <div className="text-[11px] text-slate-400">
                    {isDirect
                      ? "Not applicable for direct retainer"
                      : earnedGross <= 0
                      ? "₹0 when earned gross is ₹0"
                      : masterBasic >= 7500
                      ? isFeb
                        ? "February statutory slab (₹300)"
                        : "Monthly slab (₹200)"
                      : "Below ₹7,500 Basic exemption"}
                  </div>
                </div>
                <div className="font-bold text-rose-600">-{fmt(ptTax)}</div>
              </div>

              {pf > 0 && (
                <div className="px-4 py-2.5 flex items-center justify-between gap-2">
                  <div className="font-semibold text-slate-800">Provident Fund (PF)</div>
                  <div className="font-bold text-rose-600">-{fmt(pf)}</div>
                </div>
              )}

              {absentDeduction > 0 && (
                <div className="px-4 py-2.5 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-slate-800">Additional LOP Adjustment</div>
                    <div className="text-[11px] text-slate-400">Manual override deduction</div>
                  </div>
                  <div className="font-bold text-rose-600">-{fmt(absentDeduction)}</div>
                </div>
              )}

              {otherDeductions > 0 && (
                <div className="px-4 py-2.5 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-slate-800">Other Deductions</div>
                    {payslip?.deductionsList && payslip.deductionsList.length > 0 && (
                      <div className="text-[11px] text-slate-400">
                        {payslip.deductionsList.map((d) => `${d.reason}: ${fmt(d.amount)}`).join(", ")}
                      </div>
                    )}
                  </div>
                  <div className="font-bold text-rose-600">-{fmt(otherDeductions)}</div>
                </div>
              )}

              <div className="px-4 py-2.5 flex items-center justify-between bg-rose-50/50 font-bold text-rose-800">
                <span>Total Deductions</span>
                <span>-{fmt(totalDeductions)}</span>
              </div>
            </div>
          </div>

          <div className="px-4 py-3 bg-emerald-50 border-t border-emerald-200 flex items-center justify-between">
            <div>
              <div className="text-xs font-bold text-emerald-900">Net Salary Payable</div>
              <div className="text-[11px] text-emerald-700">
                Final credited amount
              </div>
            </div>
            <div className="text-lg sm:text-xl font-black text-emerald-700">{fmt(netSalary)}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  computeConfirmationDateYmd,
  computeSalarySheetRowMetrics,
  computeSalarySheetTotals,
  defaultSalarySheetName,
  getMonthDaysCount,
  numberToIndianRupeesWords,
  type SalarySheetDocument,
  type SalarySheetHighlight,
  type SalarySheetRow,
} from "@/lib/salarySheet";

interface SavedMonthSummary {
  id: string;
  monthLabel: string;
  monthKey: string;
  sheetName: string;
  updatedAt?: string;
  rowCount: number;
}

function defaultMonthInputValue(): string {
  const now = new Date();
  const target =
    now.getDate() <= 15
      ? new Date(now.getFullYear(), now.getMonth() - 1, 1)
      : new Date(now.getFullYear(), now.getMonth(), 1);
  return `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, "0")}`;
}

function monthInputToLabel(value: string): string {
  const [y, m] = value.split("-").map(Number);
  if (!y || !m) return new Date().toLocaleString("en-US", { month: "short", year: "numeric" });
  return new Date(y, m - 1, 1).toLocaleString("en-US", { month: "short", year: "numeric" });
}

function monthLabelToInput(label: string): string {
  const d = new Date("01 " + label);
  if (Number.isNaN(d.getTime())) return defaultMonthInputValue();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function formatINR(num: number): string {
  return (Number(num) || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatInt(num: number): string {
  return Math.round(Number(num) || 0).toLocaleString("en-IN");
}

export function SalarySheetPanel() {
  const [monthValue, setMonthValue] = useState<string>(defaultMonthInputValue);
  const [sheet, setSheet] = useState<SalarySheetDocument | null>(null);
  const [savedMonths, setSavedMonths] = useState<SavedMonthSummary[]>([]);
  const [isSaved, setIsSaved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [viewMode, setViewMode] = useState<"all" | "payroll" | "hrbank">("all");
  const [search, setSearch] = useState("");
  const [banner, setBanner] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const monthLabel = useMemo(() => monthInputToLabel(monthValue), [monthValue]);

  const loadSheet = useCallback(
    async (targetLabel: string, refreshFromHris = false) => {
      setLoading(true);
      setBanner(null);
      try {
        const qs = new URLSearchParams({ monthLabel: targetLabel });
        if (refreshFromHris) qs.set("refreshFromHris", "1");
        const res = await fetch(`/api/salary-sheet?${qs.toString()}`, { cache: "no-store" });
        const data = await res.json();
        if (!res.ok) {
          setBanner({ type: "error", text: data.error || "Failed to load salary sheet." });
          return;
        }
        setSheet(data.sheet);
        setIsSaved(Boolean(data.isSaved));
        setSavedMonths(data.savedMonths || []);
        if (refreshFromHris) {
          setBanner({
            type: "success",
            text: `Synced attendance LOP, salary packages & leave balances from HRIS for ${targetLabel}. Review edits and click Save Sheet.`,
          });
        }
      } catch {
        setBanner({ type: "error", text: "Network error loading salary sheet." });
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    void loadSheet(monthLabel, false);
  }, [monthLabel, loadSheet]);

  const updateRowField = (rowId: string, patch: Partial<SalarySheetRow>) => {
    setSheet((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        rows: prev.rows.map((r) => (r.id === rowId ? { ...r, ...patch } : r)),
      };
    });
  };

  const addEmployeeRow = () => {
    setSheet((prev) => {
      if (!prev) return prev;
      const empCount = prev.rows.filter((r) => r.rowType !== "expense").length;
      const mDays = getMonthDaysCount(prev.monthLabel);
      const nextCode = `NEX${String(empCount + 1).padStart(2, "0")}`;
      const newRow: SalarySheetRow = {
        id: `emp_${Date.now()}`,
        rowType: "employee",
        srNo: empCount + 1,
        empCode: nextCode,
        name: "New Employee",
        department: "NEXGEN",
        designation: "",
        doj: "",
        confirmationDate: "",
        gender: "Male",
        status: "Active",
        monthDays: mDays,
        lopDays: 0,
        masterBasic: 0,
        masterHra: 0,
        masterOther: 0,
        telephoneExpenses: 0,
        foodTaArrears: 0,
        pf: 0,
        esic: 0,
        pt: 200,
        otherDeductions: 0,
        employerEsic: 0,
        bankAccount: "",
        ifscCode: "",
        beneficiaryName: "",
        panNo: "",
        uanNo: "",
        hrRemark: "",
        words: "",
        closingAl: "",
        closingCl: "",
        closingSl: "",
        dob: "",
        salaryRevisionDate: "",
        highlight: "red",
      };
      const emps = prev.rows.filter((r) => r.rowType !== "expense");
      const exps = prev.rows.filter((r) => r.rowType === "expense");
      return { ...prev, rows: [...emps, newRow, ...exps] };
    });
  };

  const addExpenseRow = () => {
    setSheet((prev) => {
      if (!prev) return prev;
      const monShort = prev.monthLabel.toUpperCase().replace(" 20", " ");
      const newRow: SalarySheetRow = {
        id: `exp_${Date.now()}`,
        rowType: "expense",
        srNo: null,
        empCode: "",
        name: "Payee Name",
        department: "Rent",
        designation: `Month Of ${monShort}`,
        doj: "",
        confirmationDate: "",
        gender: "",
        status: "",
        monthDays: 0,
        lopDays: 0,
        masterBasic: 0,
        masterHra: 0,
        masterOther: 0,
        telephoneExpenses: 0,
        foodTaArrears: 0,
        pf: 0,
        esic: 0,
        pt: 0,
        otherDeductions: 0,
        employerEsic: 0,
        manualNetTotal: 0,
        bankAccount: "",
        ifscCode: "",
        beneficiaryName: "",
        panNo: "",
        uanNo: "",
        hrRemark: "",
        words: "",
        closingAl: "",
        closingCl: "",
        closingSl: "",
        dob: "",
        salaryRevisionDate: "",
        highlight: "yellow",
      };
      return { ...prev, rows: [...prev.rows, newRow] };
    });
  };

  const removeRow = (rowId: string) => {
    setSheet((prev) => {
      if (!prev) return prev;
      let sr = 0;
      const nextRows = prev.rows
        .filter((r) => r.id !== rowId)
        .map((r) => (r.rowType !== "expense" ? { ...r, srNo: (sr += 1) } : r));
      return { ...prev, rows: nextRows };
    });
  };

  const handleSave = async () => {
    if (!sheet) return;
    setSaving(true);
    setBanner(null);
    try {
      const res = await fetch("/api/salary-sheet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sheet }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBanner({ type: "error", text: data.error || "Failed to save salary sheet." });
        return;
      }
      setSheet(data.sheet);
      setIsSaved(true);
      setBanner({ type: "success", text: data.message || `Saved ${sheet.monthLabel} salary sheet.` });
      await loadSheet(sheet.monthLabel, false);
    } catch {
      setBanner({ type: "error", text: "Network error saving salary sheet." });
    } finally {
      setSaving(false);
    }
  };

  const handleExportExcel = async () => {
    if (!sheet) return;
    setExporting(true);
    setBanner(null);
    try {
      const res = await fetch("/api/salary-sheet/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sheet }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setBanner({ type: "error", text: err.error || "Failed to export Excel workbook." });
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const safeName = `${(sheet.sheetName || defaultSalarySheetName(sheet.monthLabel)).replace(/[^a-zA-Z0-9 _-]+/g, "").trim()}.xlsx`;
      a.download = safeName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setBanner({
        type: "success",
        text: `Downloaded formatted Excel workbook (${safeName}) with color headers, formulas & totals.`,
      });
    } catch {
      setBanner({ type: "error", text: "Error generating Excel workbook." });
    } finally {
      setExporting(false);
    }
  };

  const handleImportExcel = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImporting(true);
    setBanner(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("monthLabel", monthLabel);
      const res = await fetch("/api/salary-sheet", {
        method: "POST",
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) {
        setBanner({ type: "error", text: data.error || "Failed to import Excel file." });
        return;
      }
      setSheet(data.sheet);
      setIsSaved(true);
      setBanner({ type: "success", text: data.message || "Excel salary sheet imported cleanly." });
    } catch {
      setBanner({ type: "error", text: "Failed to parse Excel workbook." });
    } finally {
      setImporting(false);
    }
  };

  const rows = useMemo(() => sheet?.rows ?? [], [sheet]);
  const totals = useMemo(() => computeSalarySheetTotals(rows), [rows]);
  const employeeRows = useMemo(() => rows.filter((r) => r.rowType !== "expense"), [rows]);
  const expenseRows = useMemo(() => rows.filter((r) => r.rowType === "expense"), [rows]);

  const filteredRows = useMemo(() => {
    const ordered = [...employeeRows, ...expenseRows];
    const q = search.trim().toLowerCase();
    if (!q) return ordered;
    return ordered.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.empCode.toLowerCase().includes(q) ||
        r.department.toLowerCase().includes(q) ||
        r.designation.toLowerCase().includes(q) ||
        r.panNo.toLowerCase().includes(q)
    );
  }, [employeeRows, expenseRows, search]);

  const showMaster = viewMode === "all" || viewMode === "payroll";
  const showPayroll = viewMode === "all" || viewMode === "payroll";
  const showHrBank = viewMode === "all" || viewMode === "hrbank";

  return (
    <div className="space-y-5">
      {/* Header Controls Card */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-sm space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-xl font-bold text-[#121214]">
                Monthly Salary Sheet Builder
              </h2>
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#002060] text-white">
                Krunal Admin Only
              </span>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
                  isSaved
                    ? "bg-emerald-100 text-emerald-700"
                    : "bg-amber-100 text-amber-800"
                }`}
              >
                {isSaved ? "Saved in Cloud" : "Draft Preview (Unsaved)"}
              </span>
            </div>
            <p className="text-xs sm:text-sm text-slate-500 mt-1">
              Exact Nexgen Excel structure (`#44546A` master, `#002060` payroll, `#D0CECE` earned band, `#FFD966` Net Total, `#FFFF00` expense rows, live `EDATE` / `ROUND` / `SUM` formulas).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <input
              type="month"
              value={monthValue}
              onChange={(e) => setMonthValue(e.target.value)}
              className="px-3 py-2 border border-slate-300 rounded-lg text-sm font-medium focus:outline-none focus:ring-2 focus:ring-[#002060]"
            />
            <button
              type="button"
              disabled={loading}
              onClick={() => loadSheet(monthLabel, true)}
              className="px-3.5 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs sm:text-sm font-semibold transition-colors disabled:opacity-50"
            >
              Sync from HRIS
            </button>
            <label className="px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-semibold cursor-pointer transition-colors">
              {importing ? "Importing..." : "Import Sample .xlsx"}
              <input
                type="file"
                accept=".xlsx,.xls"
                onChange={handleImportExcel}
                disabled={importing}
                className="hidden"
              />
            </label>
            <button
              type="button"
              disabled={saving || loading || !sheet}
              onClick={handleSave}
              className="px-4 py-2 rounded-lg bg-[#121214] hover:bg-slate-800 text-white text-xs sm:text-sm font-semibold transition-colors disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save Sheet"}
            </button>
            <button
              type="button"
              disabled={exporting || loading || !sheet}
              onClick={handleExportExcel}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#FF5800] hover:bg-[#E04D00] text-white text-xs sm:text-sm font-semibold transition-colors disabled:opacity-50"
            >
              {exporting ? "Exporting..." : "Download .xlsx"}
            </button>
          </div>
        </div>

        {/* Sheet Name + Quick Saved Month Pills + Filters */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pt-3 border-t border-slate-100">
          <div className="flex flex-wrap items-center gap-2.5">
            <label className="text-xs font-semibold text-slate-500">Excel Tab Name:</label>
            <input
              type="text"
              value={sheet?.sheetName ?? ""}
              maxLength={31}
              onChange={(e) =>
                setSheet((prev) => (prev ? { ...prev, sheetName: e.target.value } : prev))
              }
              className="px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs font-semibold text-[#002060] w-56"
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter row by name / code / PAN..."
              className="px-3 py-1.5 border border-slate-300 rounded-lg text-xs w-52 focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(["all", "payroll", "hrbank"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setViewMode(mode)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                  viewMode === mode
                    ? "bg-[#002060] text-white"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                {mode === "all"
                  ? "All Columns (A–AQ)"
                  : mode === "payroll"
                  ? "Payroll & Totals"
                  : "HR, Bank, PAN & Leave"}
              </button>
            ))}
            <button
              type="button"
              onClick={addEmployeeRow}
              className="px-3 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-xs font-semibold"
            >
              + Employee Row
            </button>
            <button
              type="button"
              onClick={addExpenseRow}
              className="px-3 py-1.5 rounded-lg bg-yellow-100 hover:bg-yellow-200 text-amber-900 border border-yellow-300 text-xs font-semibold"
            >
              + Expense / Payout Row
            </button>
          </div>
        </div>

        {savedMonths.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-slate-400 font-medium mr-1">Saved sheets:</span>
            {savedMonths.map((sm) => (
              <button
                key={sm.id}
                type="button"
                onClick={() => setMonthValue(monthLabelToInput(sm.monthLabel))}
                className={`px-2.5 py-0.5 rounded-full border text-[11px] font-semibold transition-colors ${
                  sm.monthLabel === monthLabel
                    ? "bg-[#FF5800] text-white border-[#FF5800]"
                    : "bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100"
                }`}
              >
                {sm.monthLabel} ({sm.rowCount})
              </button>
            ))}
          </div>
        )}

        {banner && (
          <div
            className={`rounded-xl px-4 py-2.5 text-xs sm:text-sm font-medium border ${
              banner.type === "success"
                ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                : "bg-rose-50 border-rose-200 text-rose-700"
            }`}
          >
            {banner.text}
          </div>
        )}
      </div>

      {/* Live Totals KPI Strip */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {[
          { label: "Master Gross", value: `₹${formatInt(totals.totalGrossSalary)}`, cls: "text-[#44546A]" },
          { label: "Earned Gross", value: `₹${formatINR(totals.gross)}`, cls: "text-[#002060]" },
          { label: "Total Deductions", value: `₹${formatINR(totals.totalDed)}`, cls: "text-rose-600" },
          { label: "Employee Net", value: `₹${formatINR(totals.employeeNetTotal)}`, cls: "text-emerald-700" },
          { label: "Grand Net (Incl. Payouts)", value: `₹${formatINR(totals.netTotal)}`, cls: "text-[#121214] bg-[#FFD966]/35 border-[#FFD966]" },
        ].map((kpi) => (
          <div key={kpi.label} className={`bg-white rounded-xl border border-slate-200 p-3.5 ${kpi.cls.includes("bg-") ? kpi.cls : ""}`}>
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">{kpi.label}</div>
            <div className={`text-lg font-extrabold mt-0.5 ${kpi.cls.split(" ")[0]}`}>{kpi.value}</div>
          </div>
        ))}
      </div>

      {/* Interactive Exact-Color Spreadsheet */}
      {loading ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center text-sm text-slate-500">
          Loading salary sheet for {monthLabel}...
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-slate-300 shadow-sm overflow-hidden">
          <div className="overflow-x-auto max-h-[70vh]">
            <table className="border-collapse text-[11px] min-w-max">
              <thead className="sticky top-0 z-20">
                <tr>
                  <th className="sticky left-0 z-30 bg-[#44546A] text-white font-bold px-2 py-2 border border-slate-400 w-10">
                    Sr.
                  </th>
                  <th className="sticky left-10 z-30 bg-[#44546A] text-white font-bold px-2 py-2 border border-slate-400 w-20">
                    EMP CODE
                  </th>
                  <th className="sticky left-[120px] z-30 bg-[#44546A] text-white font-bold px-2.5 py-2 border border-slate-400 min-w-[170px] text-left">
                    Name of Employee
                  </th>
                  {showMaster && (
                    <>
                      <th className="bg-[#44546A] text-white font-bold px-2 py-2 border border-slate-400">Department</th>
                      <th className="bg-[#44546A] text-white font-bold px-2 py-2 border border-slate-400 min-w-[160px]">Designation</th>
                      <th className="bg-[#44546A] text-white font-bold px-2 py-2 border border-slate-400">DOJ</th>
                      <th className="bg-[#44546A] text-white font-bold px-2 py-2 border border-slate-400">Confirmation</th>
                      <th className="bg-[#44546A] text-white font-bold px-2 py-2 border border-slate-400">Gender</th>
                      <th className="bg-[#44546A] text-white font-bold px-2 py-2 border border-slate-400">Status</th>
                      <th className="bg-[#44546A] text-white font-bold px-2 py-2 border border-slate-400">Month Days</th>
                      <th className="bg-[#44546A] text-white font-bold px-2 py-2 border border-slate-400">LOP Days</th>
                      <th className="bg-[#44546A] text-white font-bold px-2 py-2 border border-slate-400">Work Days</th>
                      <th className="bg-[#44546A] text-white font-bold px-2 py-2 border border-slate-400">Basic</th>
                      <th className="bg-[#44546A] text-white font-bold px-2 py-2 border border-slate-400">HRA</th>
                      <th className="bg-[#44546A] text-white font-bold px-2 py-2 border border-slate-400">Other/LTA</th>
                      <th className="bg-[#44546A] text-white font-bold px-2 py-2 border border-slate-400">Total Gross</th>
                    </>
                  )}
                  {showPayroll && (
                    <>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">Basic (Earned)</th>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">HRA (Earned)</th>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">Other (Earned)</th>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">Telephone</th>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">Food / TA / Arrears</th>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">Gross</th>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">PF</th>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">ESIC</th>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">PT</th>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">Other Ded</th>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">Total Ded</th>
                    </>
                  )}
                  <th className="bg-[#FFD966] text-black font-extrabold px-2.5 py-2 border border-slate-400 min-w-[100px]">
                    Net Total
                  </th>
                  {showPayroll && (
                    <>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">Employer PF 12%</th>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">Employer ESIC 3.25%</th>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">Monthly CTC</th>
                    </>
                  )}
                  {showHrBank && (
                    <>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">Bank Account No</th>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">IFSC Code</th>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">Beneficiary Name</th>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">Pan No</th>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">UAN No</th>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">HR Remark</th>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">Words</th>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">Closing AL</th>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">Closing CL</th>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">Closing SL</th>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">DOB</th>
                      <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">Rev. Date</th>
                    </>
                  )}
                  <th className="bg-[#002060] text-white font-bold px-2 py-2 border border-slate-400">Row Style / Del</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.map((raw) => {
                  const c = computeSalarySheetRowMetrics(raw);
                  const isExp = c.rowType === "expense";
                  const isRed = !isExp && c.highlight === "red";
                  const isYellow = isExp || c.highlight === "yellow";
                  const rowBg = isRed
                    ? "bg-[#FF0000] text-white"
                    : isYellow
                    ? "bg-[#FFFF00] text-black"
                    : "bg-white text-slate-900";
                  const grayBandBg = isRed
                    ? "bg-[#FF0000] text-white"
                    : isYellow
                    ? "bg-[#FFFF00] text-black"
                    : "bg-[#D0CECE] text-slate-900";
                  const inputCls = `w-full bg-transparent px-1.5 py-1 rounded border border-transparent focus:border-[#FF5800] focus:bg-white focus:text-slate-900 outline-none text-[11px]`;

                  return (
                    <tr key={raw.id} className={rowBg}>
                      <td className={`sticky left-0 z-10 border border-slate-300 px-2 py-1 text-center font-semibold ${rowBg}`}>
                        {isExp ? "—" : raw.srNo}
                      </td>
                      <td className={`sticky left-10 z-10 border border-slate-300 px-1 py-0.5 ${rowBg}`}>
                        {isExp ? (
                          <span className="text-[10px] font-bold px-1">PAYOUT</span>
                        ) : (
                          <input
                            value={raw.empCode}
                            onChange={(e) => updateRowField(raw.id, { empCode: e.target.value })}
                            className={`${inputCls} w-16 font-semibold`}
                          />
                        )}
                      </td>
                      <td className={`sticky left-[120px] z-10 border border-slate-300 px-1 py-0.5 ${rowBg}`}>
                        <input
                          value={raw.name}
                          onChange={(e) => updateRowField(raw.id, { name: e.target.value })}
                          className={`${inputCls} min-w-[155px] font-semibold`}
                        />
                      </td>

                      {showMaster && (
                        <>
                          <td className="border border-slate-300 px-1 py-0.5">
                            <input
                              value={raw.department}
                              onChange={(e) => updateRowField(raw.id, { department: e.target.value })}
                              className={`${inputCls} w-20`}
                            />
                          </td>
                          <td className="border border-slate-300 px-1 py-0.5">
                            <input
                              value={raw.designation}
                              onChange={(e) => updateRowField(raw.id, { designation: e.target.value })}
                              className={`${inputCls} min-w-[145px]`}
                            />
                          </td>
                          <td className="border border-slate-300 px-1 py-0.5">
                            {isExp ? "—" : (
                              <input
                                type="date"
                                value={raw.doj}
                                onChange={(e) =>
                                  updateRowField(raw.id, {
                                    doj: e.target.value,
                                    confirmationDate: computeConfirmationDateYmd(e.target.value),
                                  })
                                }
                                className={`${inputCls} w-28`}
                              />
                            )}
                          </td>
                          <td className="border border-slate-300 px-2 py-1 text-center whitespace-nowrap">
                            {isExp ? "—" : c.confirmationDate || "—"}
                          </td>
                          <td className="border border-slate-300 px-1 py-0.5">
                            {isExp ? "—" : (
                              <select
                                value={raw.gender}
                                onChange={(e) => updateRowField(raw.id, { gender: e.target.value })}
                                className={`${inputCls} w-18`}
                              >
                                <option value="">—</option>
                                <option value="Male">Male</option>
                                <option value="Female">Female</option>
                              </select>
                            )}
                          </td>
                          <td className="border border-slate-300 px-1 py-0.5">
                            {isExp ? "—" : (
                              <input
                                value={raw.status}
                                onChange={(e) => updateRowField(raw.id, { status: e.target.value })}
                                className={`${inputCls} w-16`}
                              />
                            )}
                          </td>
                          <td className="border border-slate-300 px-1 py-0.5">
                            {isExp ? "" : (
                              <input
                                type="number"
                                value={raw.monthDays}
                                onChange={(e) => updateRowField(raw.id, { monthDays: Number(e.target.value) || 0 })}
                                className={`${inputCls} w-14 text-right`}
                              />
                            )}
                          </td>
                          <td className="border border-slate-300 px-1 py-0.5">
                            {isExp ? "" : (
                              <input
                                type="number"
                                step="0.5"
                                value={raw.lopDays}
                                onChange={(e) => updateRowField(raw.id, { lopDays: Number(e.target.value) || 0 })}
                                className={`${inputCls} w-14 text-right`}
                              />
                            )}
                          </td>
                          <td className="border border-slate-300 px-2 py-1 text-right font-semibold">
                            {isExp ? "" : c.empWorkDays}
                          </td>
                          <td className="border border-slate-300 px-1 py-0.5">
                            {isExp ? "" : (
                              <input
                                type="number"
                                value={raw.masterBasic}
                                onChange={(e) => updateRowField(raw.id, { masterBasic: Number(e.target.value) || 0 })}
                                className={`${inputCls} w-20 text-right`}
                              />
                            )}
                          </td>
                          <td className="border border-slate-300 px-1 py-0.5">
                            {isExp ? "" : (
                              <input
                                type="number"
                                value={raw.masterHra}
                                onChange={(e) => updateRowField(raw.id, { masterHra: Number(e.target.value) || 0 })}
                                className={`${inputCls} w-20 text-right`}
                              />
                            )}
                          </td>
                          <td className="border border-slate-300 px-1 py-0.5">
                            {isExp ? "" : (
                              <input
                                type="number"
                                value={raw.masterOther}
                                onChange={(e) => updateRowField(raw.id, { masterOther: Number(e.target.value) || 0 })}
                                className={`${inputCls} w-20 text-right`}
                              />
                            )}
                          </td>
                          <td className="border border-slate-300 px-2 py-1 text-right font-bold">
                            {isExp ? "" : formatInt(c.totalGrossSalary)}
                          </td>
                        </>
                      )}

                      {showPayroll && (
                        <>
                          <td className={`border border-slate-300 px-2 py-1 text-right ${grayBandBg}`}>
                            {isExp ? "" : formatINR(c.earnedBasic)}
                          </td>
                          <td className={`border border-slate-300 px-2 py-1 text-right ${grayBandBg}`}>
                            {isExp ? "" : formatINR(c.earnedHra)}
                          </td>
                          <td className={`border border-slate-300 px-2 py-1 text-right ${grayBandBg}`}>
                            {isExp ? "" : formatINR(c.earnedOther)}
                          </td>
                          <td className={`border border-slate-300 px-1 py-0.5 ${grayBandBg}`}>
                            {isExp ? "" : (
                              <input
                                type="number"
                                value={raw.telephoneExpenses}
                                onChange={(e) => updateRowField(raw.id, { telephoneExpenses: Number(e.target.value) || 0 })}
                                className={`${inputCls} w-20 text-right`}
                              />
                            )}
                          </td>
                          <td className={`border border-slate-300 px-1 py-0.5 ${grayBandBg}`}>
                            {isExp ? "" : (
                              <input
                                type="number"
                                value={raw.foodTaArrears}
                                onChange={(e) => updateRowField(raw.id, { foodTaArrears: Number(e.target.value) || 0 })}
                                className={`${inputCls} w-20 text-right`}
                              />
                            )}
                          </td>
                          <td className={`border border-slate-300 px-2 py-1 text-right font-bold ${grayBandBg}`}>
                            {isExp ? "" : formatINR(c.gross)}
                          </td>
                          <td className={`border border-slate-300 px-1 py-0.5 ${grayBandBg}`}>
                            {isExp ? "" : (
                              <input
                                type="number"
                                value={raw.pf}
                                onChange={(e) => updateRowField(raw.id, { pf: Number(e.target.value) || 0 })}
                                className={`${inputCls} w-16 text-right`}
                              />
                            )}
                          </td>
                          <td className={`border border-slate-300 px-1 py-0.5 ${grayBandBg}`}>
                            {isExp ? "" : (
                              <input
                                type="number"
                                value={raw.esic}
                                onChange={(e) => updateRowField(raw.id, { esic: Number(e.target.value) || 0 })}
                                className={`${inputCls} w-16 text-right`}
                              />
                            )}
                          </td>
                          <td className={`border border-slate-300 px-1 py-0.5 ${grayBandBg}`}>
                            {isExp ? "" : (
                              <input
                                type="number"
                                value={raw.pt}
                                onChange={(e) => updateRowField(raw.id, { pt: Number(e.target.value) || 0 })}
                                className={`${inputCls} w-16 text-right`}
                              />
                            )}
                          </td>
                          <td className={`border border-slate-300 px-1 py-0.5 ${grayBandBg}`}>
                            {isExp ? "" : (
                              <input
                                type="number"
                                value={raw.otherDeductions}
                                onChange={(e) => updateRowField(raw.id, { otherDeductions: Number(e.target.value) || 0 })}
                                className={`${inputCls} w-16 text-right`}
                              />
                            )}
                          </td>
                          <td className={`border border-slate-300 px-2 py-1 text-right font-bold ${grayBandBg}`}>
                            {isExp ? "" : formatINR(c.totalDed)}
                          </td>
                        </>
                      )}

                      <td className="border border-slate-300 px-2 py-1 text-right font-extrabold">
                        {isExp ? (
                          <input
                            type="number"
                            value={raw.manualNetTotal ?? 0}
                            onChange={(e) => updateRowField(raw.id, { manualNetTotal: Number(e.target.value) || 0 })}
                            className={`${inputCls} w-24 text-right font-extrabold`}
                          />
                        ) : (
                          formatINR(c.netTotal)
                        )}
                      </td>

                      {showPayroll && (
                        <>
                          <td className="border border-slate-300 px-2 py-1 text-right">
                            {isExp ? "" : formatINR(c.employerPf)}
                          </td>
                          <td className="border border-slate-300 px-1 py-0.5">
                            {isExp ? "" : (
                              <input
                                type="number"
                                value={raw.employerEsic}
                                onChange={(e) => updateRowField(raw.id, { employerEsic: Number(e.target.value) || 0 })}
                                className={`${inputCls} w-16 text-right`}
                              />
                            )}
                          </td>
                          <td className="border border-slate-300 px-2 py-1 text-right font-semibold">
                            {isExp ? "" : formatINR(c.monthlyCtc)}
                          </td>
                        </>
                      )}

                      {showHrBank && (
                        <>
                          <td className="border border-slate-300 px-1 py-0.5">
                            <input
                              value={raw.bankAccount}
                              onChange={(e) => updateRowField(raw.id, { bankAccount: e.target.value })}
                              className={`${inputCls} w-36 font-mono`}
                            />
                          </td>
                          <td className="border border-slate-300 px-1 py-0.5">
                            <input
                              value={raw.ifscCode}
                              onChange={(e) => updateRowField(raw.id, { ifscCode: e.target.value.toUpperCase() })}
                              className={`${inputCls} w-28 font-mono`}
                            />
                          </td>
                          <td className="border border-slate-300 px-1 py-0.5">
                            <input
                              value={raw.beneficiaryName}
                              onChange={(e) => updateRowField(raw.id, { beneficiaryName: e.target.value })}
                              className={`${inputCls} w-40`}
                            />
                          </td>
                          <td className="border border-slate-300 px-1 py-0.5">
                            <input
                              value={raw.panNo}
                              onChange={(e) => updateRowField(raw.id, { panNo: e.target.value.toUpperCase() })}
                              className={`${inputCls} w-28 font-mono`}
                            />
                          </td>
                          <td className="border border-slate-300 px-1 py-0.5">
                            <input
                              value={raw.uanNo}
                              onChange={(e) => updateRowField(raw.id, { uanNo: e.target.value })}
                              className={`${inputCls} w-28 font-mono`}
                            />
                          </td>
                          <td className="border border-slate-300 px-1 py-0.5">
                            <input
                              value={raw.hrRemark}
                              onChange={(e) => updateRowField(raw.id, { hrRemark: e.target.value })}
                              className={`${inputCls} w-40`}
                            />
                          </td>
                          <td className="border border-slate-300 px-2 py-1 min-w-[200px] text-[10px]">
                            {isExp ? raw.words : raw.words || numberToIndianRupeesWords(c.netTotal)}
                          </td>
                          <td className="border border-slate-300 px-1 py-0.5">
                            {isExp ? "" : (
                              <input
                                type="number"
                                step="0.5"
                                value={raw.closingAl}
                                onChange={(e) =>
                                  updateRowField(raw.id, {
                                    closingAl: e.target.value === "" ? "" : Number(e.target.value),
                                  })
                                }
                                className={`${inputCls} w-14 text-right`}
                              />
                            )}
                          </td>
                          <td className="border border-slate-300 px-1 py-0.5">
                            {isExp ? "" : (
                              <input
                                type="number"
                                step="0.5"
                                value={raw.closingCl}
                                onChange={(e) =>
                                  updateRowField(raw.id, {
                                    closingCl: e.target.value === "" ? "" : Number(e.target.value),
                                  })
                                }
                                className={`${inputCls} w-14 text-right`}
                              />
                            )}
                          </td>
                          <td className="border border-slate-300 px-1 py-0.5">
                            {isExp ? "" : (
                              <input
                                type="number"
                                step="0.5"
                                value={raw.closingSl}
                                onChange={(e) =>
                                  updateRowField(raw.id, {
                                    closingSl: e.target.value === "" ? "" : Number(e.target.value),
                                  })
                                }
                                className={`${inputCls} w-14 text-right`}
                              />
                            )}
                          </td>
                          <td className="border border-slate-300 px-1 py-0.5">
                            {isExp ? "" : (
                              <input
                                type="date"
                                value={raw.dob}
                                onChange={(e) => updateRowField(raw.id, { dob: e.target.value })}
                                className={`${inputCls} w-28`}
                              />
                            )}
                          </td>
                          <td className="border border-slate-300 px-1 py-0.5">
                            {isExp ? "" : (
                              <input
                                value={raw.salaryRevisionDate}
                                placeholder="Oct-24"
                                onChange={(e) => updateRowField(raw.id, { salaryRevisionDate: e.target.value })}
                                className={`${inputCls} w-20`}
                              />
                            )}
                          </td>
                        </>
                      )}

                      <td className="border border-slate-300 px-1.5 py-0.5 whitespace-nowrap">
                        <div className="flex items-center gap-1">
                          {!isExp && (
                            <select
                              value={raw.highlight || "none"}
                              onChange={(e) =>
                                updateRowField(raw.id, {
                                  highlight: e.target.value as SalarySheetHighlight,
                                })
                              }
                              className="px-1 py-0.5 rounded border border-slate-300 bg-white text-slate-800 text-[10px]"
                            >
                              <option value="none">Normal</option>
                              <option value="red">Red (New/Hold)</option>
                              <option value="yellow">Yellow</option>
                            </select>
                          )}
                          <button
                            type="button"
                            onClick={() => removeRow(raw.id)}
                            title="Delete row"
                            className="px-1.5 py-0.5 rounded bg-rose-100 hover:bg-rose-200 text-rose-700 text-[10px] font-bold"
                          >
                            ✕
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="sticky bottom-0 z-20">
                <tr className="bg-[#BFBFBF] text-black font-bold">
                  <td className="sticky left-0 z-30 bg-[#BFBFBF] border border-slate-400 px-2 py-2" />
                  <td className="sticky left-10 z-30 bg-[#BFBFBF] border border-slate-400 px-2 py-2" />
                  <td className="sticky left-[120px] z-30 bg-[#BFBFBF] border border-slate-400 px-2.5 py-2">
                    Total ({employeeRows.length} Staff{expenseRows.length > 0 ? ` + ${expenseRows.length} Payouts` : ""})
                  </td>
                  {showMaster && (
                    <>
                      <td className="border border-slate-400 px-2 py-2" colSpan={6} />
                      <td className="border border-slate-400 px-2 py-2 text-right">{totals.monthDays}</td>
                      <td className="border border-slate-400 px-2 py-2 text-right">{totals.lopDays}</td>
                      <td className="border border-slate-400 px-2 py-2 text-right">{totals.empWorkDays}</td>
                      <td className="border border-slate-400 px-2 py-2 text-right">{formatInt(totals.masterBasic)}</td>
                      <td className="border border-slate-400 px-2 py-2 text-right">{formatInt(totals.masterHra)}</td>
                      <td className="border border-slate-400 px-2 py-2 text-right">{formatInt(totals.masterOther)}</td>
                      <td className="border border-slate-400 px-2 py-2 text-right">{formatInt(totals.totalGrossSalary)}</td>
                    </>
                  )}
                  {showPayroll && (
                    <>
                      <td className="border border-slate-400 px-2 py-2 text-right">{formatINR(totals.earnedBasic)}</td>
                      <td className="border border-slate-400 px-2 py-2 text-right">{formatINR(totals.earnedHra)}</td>
                      <td className="border border-slate-400 px-2 py-2 text-right">{formatINR(totals.earnedOther)}</td>
                      <td className="border border-slate-400 px-2 py-2 text-right">{formatINR(totals.telephoneExpenses)}</td>
                      <td className="border border-slate-400 px-2 py-2 text-right">{formatINR(totals.foodTaArrears)}</td>
                      <td className="border border-slate-400 px-2 py-2 text-right">{formatINR(totals.gross)}</td>
                      <td className="border border-slate-400 px-2 py-2 text-right">{formatINR(totals.pf)}</td>
                      <td className="border border-slate-400 px-2 py-2 text-right">{formatINR(totals.esic)}</td>
                      <td className="border border-slate-400 px-2 py-2 text-right">{formatINR(totals.pt)}</td>
                      <td className="border border-slate-400 px-2 py-2 text-right">{formatINR(totals.otherDeductions)}</td>
                      <td className="border border-slate-400 px-2 py-2 text-right">{formatINR(totals.totalDed)}</td>
                    </>
                  )}
                  <td className="border border-slate-400 px-2 py-2 text-right font-extrabold">
                    {formatINR(totals.netTotal)}
                  </td>
                  {showPayroll && (
                    <>
                      <td className="border border-slate-400 px-2 py-2 text-right">{formatINR(totals.employerPf)}</td>
                      <td className="border border-slate-400 px-2 py-2 text-right">{totals.employerEsic}</td>
                      <td className="border border-slate-400 px-2 py-2 text-right">{formatINR(totals.monthlyCtc)}</td>
                    </>
                  )}
                  {showHrBank && <td className="border border-slate-400 px-2 py-2" colSpan={12} />}
                  <td className="border border-slate-400 px-2 py-2" />
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

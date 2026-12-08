import { NextRequest, NextResponse } from "next/server";
import { getCollection, getDoc, updateDoc } from "@/lib/localdb";
import { requireAdmin } from "@/lib/authServer";
import { isKrunalOfferAdmin, NEXGEN_ENTITY_NAME } from "@/lib/offerValidity";
import { calculateEmployeeLeaveStats } from "@/lib/leaveCalculation";
import { hasEmployeeLeftBeforeMonth } from "@/lib/exEmployeeUtils";
import { fuzzySalaryNameMatch, getEmployeeSalarySummary, normalizeSalaryName } from "@/lib/salaryBreakdown";
import {
  computeConfirmationDateYmd,
  defaultSalarySheetName,
  formatDateToYmd,
  getMonthDaysCount,
  numberToIndianRupeesWords,
  type SalarySheetDocument,
  type SalarySheetRow,
} from "@/lib/salarySheet";
import { parseSalarySheetWorkbookBuffer } from "@/lib/salarySheetExcel";
import type { LeaveRequest, Policies, User } from "@/lib/types";
import type { MonthlyAttendanceData } from "@/types/attendance";
import type { PayslipRecord } from "@/lib/payroll";

export const dynamic = "force-dynamic";

interface StoredEmployeeSheetProfile {
  id: string;
  userId?: string;
  name?: string;
  empCode?: string;
  department?: string;
  designation?: string;
  doj?: string;
  gender?: string;
  bankAccount?: string;
  ifscCode?: string;
  beneficiaryName?: string;
  panNo?: string;
  uanNo?: string;
  dob?: string;
  salaryRevisionDate?: string;
  telephoneExpenses?: number;
  pf?: number;
  esic?: number;
  pt?: number;
}

function toDocId(monthLabel: string): string {
  return monthLabel.trim().replace(/\s+/g, "-");
}

function toMonthKey(monthLabel: string): string {
  const d = new Date("01 " + String(monthLabel || "").trim());
  if (Number.isNaN(d.getTime())) return "unknown";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function defaultCurrentMonthLabel(): string {
  const now = new Date();
  // Default to previous month if early in the month (before 15th), otherwise current month
  const target =
    now.getDate() <= 15
      ? new Date(now.getFullYear(), now.getMonth() - 1, 1)
      : new Date(now.getFullYear(), now.getMonth(), 1);
  return target.toLocaleString("en-US", { month: "short", year: "numeric" });
}

function profileKey(empCode?: string, name?: string, userId?: string): string {
  if (userId) return `u_${userId}`;
  const codeNorm = normalizeSalaryName(empCode || "").replace(/[^a-z0-9]+/g, "");
  if (codeNorm && codeNorm !== "auto") return `c_${codeNorm}`;
  const nameNorm = normalizeSalaryName(name || "").replace(/[^a-z0-9]+/g, "_");
  return `n_${nameNorm || "row"}`;
}

async function buildSalarySheetFromHris(params: {
  monthLabel: string;
  existingDoc?: SalarySheetDocument | null;
  includeSavedExtras?: boolean;
}): Promise<SalarySheetDocument> {
  const { monthLabel, existingDoc, includeSavedExtras = true } = params;
  const [users, monthlyAttendance, payslips, overrides, leaves, policiesDoc, profiles] = await Promise.all([
    getCollection<User & { id: string }>("users", undefined, true),
    getCollection<MonthlyAttendanceData>("monthlyAttendance", undefined, true),
    getCollection<PayslipRecord>("payslips", undefined, true),
    getCollection<{ id: string; recordId?: string; employeeName?: string; monthLabel?: string; overrides?: any }>(
      "payslipOverrides",
      undefined,
      true
    ),
    getCollection<LeaveRequest>("leaveRequests", undefined, true),
    getDoc<Policies>("policies", "default", true),
    getCollection<StoredEmployeeSheetProfile>("salarySheetEmployeeProfiles", undefined, true).catch(() => []),
  ]);

  const monthDays = getMonthDaysCount(monthLabel);
  const parsedMonthDate = new Date("01 " + monthLabel);
  const targetYear = !Number.isNaN(parsedMonthDate.getTime())
    ? parsedMonthDate.getFullYear()
    : new Date().getFullYear();

  const monthAtt = monthlyAttendance.find((m) => m.monthLabel === monthLabel);
  const monthPayslips = payslips.filter((p) => p.monthLabel === monthLabel);

  const profileByUserId = new Map<string, StoredEmployeeSheetProfile>();
  const profileByName = new Map<string, StoredEmployeeSheetProfile>();
  for (const prof of profiles) {
    if (prof.userId) profileByUserId.set(prof.userId, prof);
    if (prof.name) profileByName.set(normalizeSalaryName(prof.name), prof);
  }

  const existingByUserId = new Map<string, SalarySheetRow>();
  const existingByName = new Map<string, SalarySheetRow>();
  for (const r of existingDoc?.rows ?? []) {
    if (r.rowType !== "employee") continue;
    if (r.userId) existingByUserId.set(r.userId, r);
    if (r.name) existingByName.set(normalizeSalaryName(r.name), r);
  }

  // Active staff + any staff who had not left before this month
  const staff = users
    .filter((u) => {
      if (u.role === "admin" && !isKrunalOfferAdmin(u) && normalizeSalaryName(u.name) !== "krunal") {
        // Keep Krunal on payroll if applicable, skip generic test admin logins unless salaried
        if (!u.salary && !u.basicSalary) return false;
      }
      if (hasEmployeeLeftBeforeMonth(u, monthLabel)) return false;
      return true;
    })
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));

  const employeeRows: SalarySheetRow[] = staff.map((emp, idx) => {
    const normName = normalizeSalaryName(emp.name);
    const empCodeRaw = String(emp.employeeCode || emp.empCode || "").trim();
    const prof =
      profileByUserId.get(emp.id) ??
      profileByName.get(normName) ??
      profiles.find((p) => p.name && fuzzySalaryNameMatch(p.name, emp.name));

    const prevRow =
      existingByUserId.get(emp.id) ??
      existingByName.get(normName) ??
      (existingDoc?.rows ?? []).find(
        (r) => r.rowType === "employee" && r.name && fuzzySalaryNameMatch(r.name, emp.name)
      );

    const attRec = (monthAtt?.records ?? []).find(
      (r) =>
        (empCodeRaw && String(r.employeeCode || "").trim().toLowerCase() === empCodeRaw.toLowerCase()) ||
        normalizeSalaryName(r.employeeName) === normName ||
        fuzzySalaryNameMatch(r.employeeName, emp.name)
    );

    const slip = monthPayslips.find(
      (p) =>
        p.employeeId === emp.id ||
        normalizeSalaryName(p.employeeName) === normName ||
        fuzzySalaryNameMatch(p.employeeName, emp.name)
    );

    const ov = slip
      ? (
          overrides.find((o) => o.recordId === slip.id) ??
          overrides.find(
            (o) =>
              o.monthLabel === monthLabel &&
              fuzzySalaryNameMatch(String(o.employeeName ?? ""), emp.name)
          )
        )?.overrides
      : undefined;

    const salSummary = getEmployeeSalarySummary(emp);
    const masterBasic =
      typeof ov?.basic === "number"
        ? ov.basic
        : salSummary.basic > 0
        ? salSummary.basic
        : slip?.master?.basic ?? slip?.basicSalary ?? 0;
    const masterHra =
      typeof ov?.hra === "number"
        ? ov.hra
        : salSummary.hra > 0
        ? salSummary.hra
        : slip?.master?.hra ?? 0;
    const masterOther =
      typeof ov?.other === "number"
        ? ov.other
        : salSummary.otherAllowances > 0
        ? salSummary.otherAllowances
        : slip?.master?.other ?? 0;

    const lopDays =
      typeof attRec?.absent === "number"
        ? Math.max(0, attRec.absent)
        : typeof slip?.attendance?.absentDays === "number"
        ? Math.max(0, slip.attendance.absentDays)
        : prevRow?.lopDays ?? 0;

    const reimbSum = Array.isArray(ov?.reimbursements)
      ? ov.reimbursements.reduce((s: number, item: any) => s + Math.max(0, Number(item?.amount) || 0), 0)
      : 0;

    const leaveStats = calculateEmployeeLeaveStats({
      employeeName: emp.name,
      userId: emp.id,
      userTotalLeaves: emp.totalLeaves,
      policies: policiesDoc,
      monthlyAttendance,
      leaveRequests: leaves,
      targetYear,
    });

    const doj = formatDateToYmd(prevRow?.doj || prof?.doj || emp.dateOfJoining || emp.doj || "");
    const confirmationDate = prevRow?.confirmationDate || (doj ? computeConfirmationDateYmd(doj) : "");
    const grossPackage = masterBasic + masterHra + masterOther;
    const defaultPt = emp.employmentType === "intern" || grossPackage <= 10000 ? 0 : 200;

    const baseRow: SalarySheetRow = {
      id: prevRow?.id || `emp_${emp.id}`,
      rowType: "employee",
      srNo: idx + 1,
      empCode: prevRow?.empCode || prof?.empCode || empCodeRaw || "",
      name: emp.name,
      department: prevRow?.department || prof?.department || emp.department || "NEXGEN",
      designation: prevRow?.designation || prof?.designation || emp.designation || "",
      doj,
      confirmationDate,
      gender: prevRow?.gender || prof?.gender || "",
      status: prevRow?.status || (emp.isExEmployee ? "Ex-Employee" : "Active"),
      monthDays,
      lopDays,
      masterBasic,
      masterHra,
      masterOther,
      telephoneExpenses:
        typeof prevRow?.telephoneExpenses === "number"
          ? prevRow.telephoneExpenses
          : typeof prof?.telephoneExpenses === "number"
          ? prof.telephoneExpenses
          : 0,
      foodTaArrears:
        typeof prevRow?.foodTaArrears === "number"
          ? prevRow.foodTaArrears
          : reimbSum,
      pf:
        typeof prevRow?.pf === "number"
          ? prevRow.pf
          : typeof prof?.pf === "number"
          ? prof.pf
          : 0,
      esic:
        typeof prevRow?.esic === "number"
          ? prevRow.esic
          : typeof prof?.esic === "number"
          ? prof.esic
          : 0,
      pt:
        typeof ov?.pt === "number"
          ? ov.pt
          : typeof prevRow?.pt === "number"
          ? prevRow.pt
          : typeof prof?.pt === "number"
          ? prof.pt
          : defaultPt,
      otherDeductions:
        typeof ov?.otherDeductions === "number"
          ? ov.otherDeductions
          : prevRow?.otherDeductions ?? 0,
      employerEsic: prevRow?.employerEsic ?? 0,
      bankAccount: prevRow?.bankAccount || prof?.bankAccount || emp.bankAccount || "",
      ifscCode: prevRow?.ifscCode || prof?.ifscCode || emp.ifscCode || "",
      beneficiaryName: prevRow?.beneficiaryName || prof?.beneficiaryName || emp.name,
      panNo: prevRow?.panNo || prof?.panNo || "",
      uanNo: prevRow?.uanNo || prof?.uanNo || "",
      hrRemark: prevRow?.hrRemark || "",
      words: "",
      closingAl: prevRow?.closingAl ?? leaveStats.annualRemaining,
      closingCl: prevRow?.closingCl ?? leaveStats.clRemaining,
      closingSl: prevRow?.closingSl ?? leaveStats.slRemaining,
      dob: prevRow?.dob || prof?.dob || "",
      salaryRevisionDate: prevRow?.salaryRevisionDate || prof?.salaryRevisionDate || "",
      highlight: prevRow?.highlight || "none",
      userId: emp.id,
    };

    return {
      ...baseRow,
      words: prevRow?.words || numberToIndianRupeesWords(Math.max(0, grossPackage)),
    };
  });

  const extraRows = includeSavedExtras
    ? (existingDoc?.rows ?? []).filter((r) => r.rowType === "expense")
    : [];

  return {
    id: toDocId(monthLabel),
    monthLabel,
    monthKey: toMonthKey(monthLabel),
    sheetName: existingDoc?.sheetName || defaultSalarySheetName(monthLabel),
    companyName: existingDoc?.companyName || NEXGEN_ENTITY_NAME,
    rows: [...employeeRows, ...extraRows],
  };
}

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    if (!isKrunalOfferAdmin(auth.user)) {
      return NextResponse.json(
        { error: "Forbidden. Only Krunal admin can access the Salary Sheet builder." },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(req.url);
    const requestedMonth = (searchParams.get("monthLabel") || "").trim() || defaultCurrentMonthLabel();
    const refreshFromHris = searchParams.get("refreshFromHris") === "1";

    const allSaved = await getCollection<SalarySheetDocument>("salarySheets", undefined, true).catch(() => []);
    const docId = toDocId(requestedMonth);
    const saved = allSaved.find((s) => s.id === docId || s.monthLabel === requestedMonth) ?? null;

    let sheet: SalarySheetDocument;
    if (saved && !refreshFromHris) {
      sheet = saved;
    } else {
      // Optionally inherit extra expense rows from most recent saved sheet if this month has none yet
      const fallbackPrevious =
        saved ??
        [...allSaved].sort((a, b) => String(b.monthKey || "").localeCompare(String(a.monthKey || "")))[0] ??
        null;
      sheet = await buildSalarySheetFromHris({
        monthLabel: requestedMonth,
        existingDoc: saved ?? (fallbackPrevious ? { ...fallbackPrevious, monthLabel: requestedMonth } : null),
        includeSavedExtras: true,
      });
    }

    const savedMonths = allSaved
      .map((s) => ({
        id: s.id || toDocId(s.monthLabel),
        monthLabel: s.monthLabel,
        monthKey: s.monthKey || toMonthKey(s.monthLabel),
        sheetName: s.sheetName,
        updatedAt: s.updatedAt,
        rowCount: Array.isArray(s.rows) ? s.rows.length : 0,
      }))
      .sort((a, b) => String(b.monthKey).localeCompare(String(a.monthKey)));

    return NextResponse.json(
      {
        sheet,
        isSaved: Boolean(saved),
        savedMonths,
      },
      { status: 200, headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (error) {
    console.error("GET /api/salary-sheet error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    if (!isKrunalOfferAdmin(auth.user)) {
      return NextResponse.json(
        { error: "Forbidden. Only Krunal admin can manage the Salary Sheet." },
        { status: 403 }
      );
    }

    const contentType = req.headers.get("content-type") || "";

    // Branch A: Import existing .xlsx sample file
    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const file = formData.get("file");
      const monthLabel = String(formData.get("monthLabel") || "").trim() || defaultCurrentMonthLabel();

      if (!(file instanceof File)) {
        return NextResponse.json({ error: "Excel (.xlsx) file is required." }, { status: 400 });
      }

      const buf = new Uint8Array(await file.arrayBuffer());
      const parsed = await parseSalarySheetWorkbookBuffer(buf);
      const docId = toDocId(monthLabel);

      const sheet: SalarySheetDocument = {
        id: docId,
        monthLabel,
        monthKey: toMonthKey(monthLabel),
        sheetName: parsed.sheetName || defaultSalarySheetName(monthLabel),
        companyName: NEXGEN_ENTITY_NAME,
        rows: parsed.rows,
        updatedAt: new Date().toISOString(),
        updatedBy: auth.user.name || "Krunal Mistry",
      };

      await updateDoc("salarySheets", docId, sheet as unknown as Record<string, unknown>);
      return NextResponse.json(
        { message: `Imported ${parsed.rows.length} rows into ${monthLabel}.`, sheet },
        { status: 200 }
      );
    }

    // Branch B: Save JSON SalarySheetDocument + update reusable HR profiles
    const body = await req.json();
    const rawSheet = (body?.sheet ?? body) as Partial<SalarySheetDocument>;
    const monthLabel = String(rawSheet.monthLabel || "").trim();
    if (!monthLabel || !Array.isArray(rawSheet.rows)) {
      return NextResponse.json({ error: "monthLabel and rows are required." }, { status: 400 });
    }

    const docId = toDocId(monthLabel);
    const cleanedDoc: SalarySheetDocument = {
      id: docId,
      monthLabel,
      monthKey: toMonthKey(monthLabel),
      sheetName: String(rawSheet.sheetName || defaultSalarySheetName(monthLabel)).trim(),
      companyName: String(rawSheet.companyName || NEXGEN_ENTITY_NAME).trim(),
      rows: rawSheet.rows,
      updatedAt: new Date().toISOString(),
      updatedBy: auth.user.name || "Krunal Mistry",
    };

    await updateDoc("salarySheets", docId, cleanedDoc as unknown as Record<string, unknown>);

    // Persist static HR fields (PAN, UAN, DOB, Gender, Beneficiary Name, Emp Code) per employee for future months
    for (const row of cleanedDoc.rows) {
      if (row.rowType !== "employee" || !row.name) continue;
      const pId = profileKey(row.empCode, row.name, row.userId);
      await updateDoc("salarySheetEmployeeProfiles", pId, {
        userId: row.userId || "",
        name: row.name,
        empCode: row.empCode,
        department: row.department,
        designation: row.designation,
        doj: row.doj,
        gender: row.gender,
        bankAccount: row.bankAccount,
        ifscCode: row.ifscCode,
        beneficiaryName: row.beneficiaryName,
        panNo: row.panNo,
        uanNo: row.uanNo,
        dob: row.dob,
        salaryRevisionDate: row.salaryRevisionDate,
        telephoneExpenses: row.telephoneExpenses,
        pf: row.pf,
        esic: row.esic,
        pt: row.pt,
        updatedAt: new Date().toISOString(),
      });
    }

    return NextResponse.json(
      { message: `Salary sheet for ${monthLabel} saved successfully.`, sheet: cleanedDoc },
      { status: 200 }
    );
  } catch (error) {
    console.error("POST /api/salary-sheet error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

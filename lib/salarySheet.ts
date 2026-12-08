export type SalarySheetRowType = "employee" | "expense";
export type SalarySheetHighlight = "none" | "red" | "yellow";

export interface SalarySheetRow {
  id: string;
  rowType: SalarySheetRowType;
  srNo: number | null;
  empCode: string;
  name: string;
  department: string;
  designation: string;
  doj: string; // YYYY-MM-DD or display string
  confirmationDate: string; // YYYY-MM-DD (or auto EDATE(DOJ, 6) - 1)
  gender: string;
  status: string;
  monthDays: number;
  lopDays: number;
  masterBasic: number;
  masterHra: number;
  masterOther: number;
  telephoneExpenses: number;
  foodTaArrears: number;
  pf: number;
  esic: number;
  pt: number;
  otherDeductions: number;
  employerEsic: number;
  /** Used on non-employee expense/payout rows (e.g. Rent, Loan, Tea Exp) */
  manualNetTotal?: number;
  bankAccount: string;
  ifscCode: string;
  beneficiaryName: string;
  panNo: string;
  uanNo: string;
  hrRemark: string;
  words: string;
  closingAl: number | "";
  closingCl: number | "";
  closingSl: number | "";
  dob: string; // YYYY-MM-DD
  salaryRevisionDate: string; // e.g. "Oct-24"
  highlight?: SalarySheetHighlight;
  userId?: string;
}

export interface ComputedSalarySheetRow extends SalarySheetRow {
  empWorkDays: number;
  totalGrossSalary: number;
  earnedBasic: number;
  earnedHra: number;
  earnedOther: number;
  gross: number;
  totalDed: number;
  netTotal: number;
  employerPf: number;
  monthlyCtc: number;
}

export interface SalarySheetDocument {
  id?: string;
  monthLabel: string; // e.g. "Oct 2026"
  monthKey: string; // e.g. "2026-10"
  sheetName: string; // e.g. "Nexgen Consumers OCT 26"
  companyName: string;
  rows: SalarySheetRow[];
  updatedAt?: string;
  updatedBy?: string;
}

export interface SalarySheetTotals {
  monthDays: number;
  lopDays: number;
  empWorkDays: number;
  masterBasic: number;
  masterHra: number;
  masterOther: number;
  totalGrossSalary: number;
  earnedBasic: number;
  earnedHra: number;
  earnedOther: number;
  telephoneExpenses: number;
  foodTaArrears: number;
  gross: number;
  pf: number;
  esic: number;
  pt: number;
  otherDeductions: number;
  totalDed: number;
  employeeNetTotal: number;
  expenseNetTotal: number;
  netTotal: number;
  employerPf: number;
  employerEsic: number;
  monthlyCtc: number;
}

export const SAMPLE_SHEET_COLORS = {
  headerMaster: "FF44546A",
  headerPayroll: "FF002060",
  headerNetTotal: "FFFFD966",
  payrollBand: "FFD0CECE",
  totalsRow: "FFBFBFBF",
  highlightYellow: "FFFFFF00",
  highlightRed: "FFFF0000",
  white: "FFFFFFFF",
  black: "FF000000",
  borderThin: "FFD9D9D9",
} as const;

export const SALARY_SHEET_COLUMNS = [
  "Sr.No.",
  "EMP CODE",
  "Name of Employee",
  "Department",
  "Designation",
  "DOJ",
  "Confirmation Date",
  "Gender",
  "Status",
  "Month Days",
  "LOP Days",
  "Emp. Work Days",
  "Basic",
  "HRA",
  "Other Allwances/LTA",
  "Total Gross Salary",
  " Basic ",
  " HRA ",
  " Other Allwances/LTA ",
  " Telephone expenses ",
  " Food Allwances/ TA / Assets Allwance/Arrers ",
  " Gross ",
  " PF ",
  " ESIC ",
  " PT ",
  " Other Dedu ",
  " Total Ded ",
  "Net Total",
  " EMPLOYER PF 12% ",
  " Employer ESIC 3.25% ",
  " Monthly CTC ",
  "Bank Account No",
  " IFSC Code ",
  " Beneficiary Name ",
  " Pan No ",
  " UAN No ",
  " HR Remark ",
  " words ",
  " Closing AL ",
  " Closing CL ",
  " Closing SL ",
  " DOB ",
  " Salary Revision date ",
] as const;

const ONES = [
  "",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Eleven",
  "Twelve",
  "Thirteen",
  "Fourteen",
  "Fifteen",
  "Sixteen",
  "Seventeen",
  "Eighteen",
  "Nineteen",
];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function twoDigitsToWords(n: number): string {
  if (n < 20) return ONES[n];
  const t = Math.floor(n / 10);
  const u = n % 10;
  return u > 0 ? `${TENS[t]} ${ONES[u]}` : TENS[t];
}

function threeDigitsToWords(n: number): string {
  const h = Math.floor(n / 100);
  const rem = n % 100;
  const parts: string[] = [];
  if (h > 0) parts.push(`${ONES[h]} Hundred`);
  if (rem > 0) parts.push(twoDigitsToWords(rem));
  return parts.join(" ");
}

/** Convert integer INR amount into Indian numbering words ("Rupees Eighty Four Thousand Eight Hundred Only"). */
export function numberToIndianRupeesWords(amount: number): string {
  const n = Math.round(Math.max(0, Number(amount) || 0));
  if (n === 0) return "Rupees Zero Only";

  const crore = Math.floor(n / 10_000_000);
  const lakh = Math.floor((n % 10_000_000) / 100_000);
  const thousand = Math.floor((n % 100_000) / 1000);
  const rest = n % 1000;

  const parts: string[] = [];
  if (crore > 0) parts.push(`${twoDigitsToWords(crore)} Crore`);
  if (lakh > 0) parts.push(`${twoDigitsToWords(lakh)} Lakh`);
  if (thousand > 0) parts.push(`${twoDigitsToWords(thousand)} Thousand`);
  if (rest > 0) parts.push(threeDigitsToWords(rest));

  return `Rupees ${parts.join(" ")} Only`;
}

/** Compute Confirmation Date as EDATE(DOJ, 6) - 1 in YYYY-MM-DD format when DOJ is valid ISO/parsable date. */
export function computeConfirmationDateYmd(dojStr: string): string {
  const parsed = parseFlexibleDate(dojStr);
  if (!parsed) return "";
  const y = parsed.getUTCFullYear();
  const m = parsed.getUTCMonth();
  const d = parsed.getUTCDate();
  // Add 6 months, clamp to end of target month, then subtract 1 day (matches Excel EDATE(date, 6) - 1)
  const targetMonthLastDay = new Date(Date.UTC(y, m + 7, 0)).getUTCDate();
  const clampedDay = Math.min(d, targetMonthLastDay);
  const edate = new Date(Date.UTC(y, m + 6, clampedDay));
  edate.setUTCDate(edate.getUTCDate() - 1);
  return edate.toISOString().slice(0, 10);
}

const MONTH_INDEX: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  sept: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};

/** Parse YYYY-MM-DD or Excel-style dates ("10-Oct-22", "Thursday, July 5, 1973") into a UTC Date. */
export function parseFlexibleDate(value: unknown): Date | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return new Date(Date.UTC(value.getFullYear(), value.getMonth(), value.getDate()));
  }
  if (typeof value === "number" && Number.isFinite(value) && value > 20000 && value < 80000) {
    // Excel 1900 date serial number
    const epoch = Date.UTC(1899, 11, 30);
    return new Date(epoch + Math.round(value) * 86_400_000);
  }
  const raw = String(value ?? "").trim();
  if (!raw) return null;

  const isoMatch = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    const dt = new Date(Date.UTC(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3])));
    return Number.isNaN(dt.getTime()) ? null : dt;
  }

  const dmyMatch = raw.match(/^(\d{1,2})[-/\s]([A-Za-z]{3,9})[-/\s](\d{2,4})$/);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const monKey = dmyMatch[2].slice(0, 4).toLowerCase();
    const mon = MONTH_INDEX[monKey] ?? MONTH_INDEX[monKey.slice(0, 3)];
    let yr = Number(dmyMatch[3]);
    if (yr < 100) yr += yr >= 50 ? 1900 : 2000;
    if (mon !== undefined) {
      const dt = new Date(Date.UTC(yr, mon, day));
      return Number.isNaN(dt.getTime()) ? null : dt;
    }
  }

  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) {
    return new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()));
  }
  return null;
}

export function formatDateToYmd(value: unknown): string {
  const dt = parseFlexibleDate(value);
  return dt ? dt.toISOString().slice(0, 10) : String(value ?? "").trim();
}

export function getMonthDaysCount(monthLabel: string): number {
  const parsed = new Date("01 " + String(monthLabel || "").trim());
  if (Number.isNaN(parsed.getTime())) return 30;
  return new Date(parsed.getFullYear(), parsed.getMonth() + 1, 0).getDate();
}

export function defaultSalarySheetName(monthLabel: string): string {
  const parsed = new Date("01 " + String(monthLabel || "").trim());
  if (Number.isNaN(parsed.getTime())) {
    return "Nexgen Consumers Sheet".slice(0, 31);
  }
  const mon = parsed.toLocaleString("en-US", { month: "short" }).toUpperCase();
  const yr = String(parsed.getFullYear()).slice(-2);
  return `Nexgen Consumers ${mon} ${yr}`.slice(0, 31);
}

export function computeSalarySheetRowMetrics(row: SalarySheetRow): ComputedSalarySheetRow {
  if (row.rowType === "expense") {
    const netTotal = Math.round((Number(row.manualNetTotal) || 0) * 100) / 100;
    return {
      ...row,
      empWorkDays: 0,
      totalGrossSalary: 0,
      earnedBasic: 0,
      earnedHra: 0,
      earnedOther: 0,
      gross: 0,
      totalDed: 0,
      netTotal,
      employerPf: Number(row.pf) || 0,
      monthlyCtc: 0,
    };
  }

  const monthDays = Math.max(1, Number(row.monthDays) || 30);
  const lopDays = Math.max(0, Math.min(monthDays, Number(row.lopDays) || 0));
  const empWorkDays = Math.round((monthDays - lopDays) * 10) / 10;

  const masterBasic = Math.max(0, Number(row.masterBasic) || 0);
  const masterHra = Math.max(0, Number(row.masterHra) || 0);
  const masterOther = Math.max(0, Number(row.masterOther) || 0);
  const totalGrossSalary = masterBasic + masterHra + masterOther;

  const earnedBasic = Math.round((masterBasic * empWorkDays) / monthDays);
  const earnedHra = Math.round((masterHra * empWorkDays) / monthDays);
  const earnedOther = Math.round((masterOther * empWorkDays) / monthDays);

  const telephoneExpenses = Math.max(0, Number(row.telephoneExpenses) || 0);
  const foodTaArrears = Math.max(0, Number(row.foodTaArrears) || 0);
  const gross = earnedBasic + earnedHra + earnedOther + telephoneExpenses + foodTaArrears;

  const pf = Math.max(0, Number(row.pf) || 0);
  const esic = Math.max(0, Number(row.esic) || 0);
  const pt = Math.max(0, Number(row.pt) || 0);
  const otherDeductions = Math.max(0, Number(row.otherDeductions) || 0);
  const totalDed = pf + esic + pt + otherDeductions;

  const netTotal = Math.max(0, Math.round((gross - totalDed) * 100) / 100);
  const employerPf = pf;
  const employerEsic = Math.max(0, Number(row.employerEsic) || 0);
  const monthlyCtc = gross + employerPf + employerEsic;

  const autoConfirmation = row.confirmationDate || computeConfirmationDateYmd(row.doj);

  return {
    ...row,
    confirmationDate: autoConfirmation,
    empWorkDays,
    totalGrossSalary,
    earnedBasic,
    earnedHra,
    earnedOther,
    gross,
    totalDed,
    netTotal,
    employerPf,
    monthlyCtc,
  };
}

export function computeSalarySheetTotals(rows: SalarySheetRow[]): SalarySheetTotals {
  const totals: SalarySheetTotals = {
    monthDays: 0,
    lopDays: 0,
    empWorkDays: 0,
    masterBasic: 0,
    masterHra: 0,
    masterOther: 0,
    totalGrossSalary: 0,
    earnedBasic: 0,
    earnedHra: 0,
    earnedOther: 0,
    telephoneExpenses: 0,
    foodTaArrears: 0,
    gross: 0,
    pf: 0,
    esic: 0,
    pt: 0,
    otherDeductions: 0,
    totalDed: 0,
    employeeNetTotal: 0,
    expenseNetTotal: 0,
    netTotal: 0,
    employerPf: 0,
    employerEsic: 0,
    monthlyCtc: 0,
  };

  for (const raw of rows) {
    const c = computeSalarySheetRowMetrics(raw);
    if (c.rowType === "expense") {
      totals.expenseNetTotal += c.netTotal;
      totals.netTotal += c.netTotal;
      continue;
    }
    totals.monthDays += Number(c.monthDays) || 0;
    totals.lopDays += Number(c.lopDays) || 0;
    totals.empWorkDays += c.empWorkDays;
    totals.masterBasic += Number(c.masterBasic) || 0;
    totals.masterHra += Number(c.masterHra) || 0;
    totals.masterOther += Number(c.masterOther) || 0;
    totals.totalGrossSalary += c.totalGrossSalary;
    totals.earnedBasic += c.earnedBasic;
    totals.earnedHra += c.earnedHra;
    totals.earnedOther += c.earnedOther;
    totals.telephoneExpenses += Number(c.telephoneExpenses) || 0;
    totals.foodTaArrears += Number(c.foodTaArrears) || 0;
    totals.gross += c.gross;
    totals.pf += Number(c.pf) || 0;
    totals.esic += Number(c.esic) || 0;
    totals.pt += Number(c.pt) || 0;
    totals.otherDeductions += Number(c.otherDeductions) || 0;
    totals.totalDed += c.totalDed;
    totals.employeeNetTotal += c.netTotal;
    totals.netTotal += c.netTotal;
    totals.employerPf += c.employerPf;
    totals.employerEsic += Number(c.employerEsic) || 0;
    totals.monthlyCtc += c.monthlyCtc;
  }

  return totals;
}

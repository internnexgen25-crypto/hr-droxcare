/**
 * lib/salaryBreakdown.ts
 * Client- and server-safe salary resolution and breakdown helpers.
 * Single source of truth for master salary components across UI and payroll APIs.
 */

import type { EmploymentType } from "@/lib/types";

export type PayrollUser = {
  id: string;
  name: string;
  department?: string;
  designation?: string;
  doj?: string;
  dateOfJoining?: string;
  bankAccount?: string;
  ifscCode?: string;
  employmentType?: EmploymentType;
  stipend?: number;
  basicSalary?: number;
  basic?: number;
  hra?: number;
  otherAllowances?: number;
  other?: number;
  salary?: number;
  employeeCode?: string;
  empCode?: string;
  deductions?: { amount: number; reason: string }[];
};

export type MasterSalaryConfig = {
  basic: number;
  hra: number;
  other: number;
  deductions?: { amount: number; reason: string }[];
  doj?: string;
  designation?: string;
  department?: string;
  bankAccount?: string;
  ifscCode?: string;
  employmentType?: EmploymentType;
  email?: string;
};

export const DIRECT_PAYSLIP_EMPLOYEES = [
  "Yash Parmar",
  "Neel Chothani",
  "Jinansh Shah",
  "Kamlesh Dwarkadas Muni",
  "Devarsh Kamlesh Muni",
  "Hasmukh Bhai",
  "Ketan Sir",
];

export const HARDCODED_SALARY_CONFIG: Record<string, MasterSalaryConfig> = {
  "Akshay Parakh": { basic: 42600, hra: 21300, other: 21100, doj: "2019-05-01", designation: "Sr Manager Sales", department: "Nexgen", bankAccount: "50100040054868", ifscCode: "HDFC0000411", email: "akshayparakh1988@gmail.com" },
  "Kunal Poojari": { basic: 38500, hra: 30800, other: 7700, doj: "2022-10-10", designation: "Project Manager", department: "Nexgen", bankAccount: "2251234043473210", ifscCode: "AUBL0002340" },
  "Shweta Tiwari": { basic: 13250, hra: 10600, other: 2650, doj: "2022-10-27", designation: "Hitachi-Accounts Manager", department: "Nexgen", bankAccount: "2251234044663336", ifscCode: "AUBL0002340" },
  "Priya Sharma": { basic: 13500, hra: 10800, other: 2700, doj: "2022-11-01", designation: "Accounts Manager", department: "Nexgen", bankAccount: "2251234044664069", ifscCode: "AUBL0002340" },
  "Anaya Anand Dhuri": { basic: 22600, hra: 18080, other: 4520, doj: "2023-06-16", designation: "Project Manager", department: "Nexgen", bankAccount: "2151234034098304", ifscCode: "AUBL0002340" },
  "Vaishali vemdala": { basic: 19350, hra: 15480, other: 3870, doj: "2023-08-01", designation: "Manager -Assets Management", department: "Nexgen", bankAccount: "5043970127", ifscCode: "UTIB0005115" },
  "Abhishek Mishra": { basic: 15200, hra: 7000, other: 3000, doj: "2024-08-06", designation: "Asset Movement coordinator", department: "Nexgen", bankAccount: "013418210008857", ifscCode: "BKID0000134" },
  "Vishal Sahu": { basic: 12600, hra: 10080, other: 2520, doj: "2024-08-22", designation: "Sr Operation Executive", department: "Nexgen", bankAccount: "39992826154", ifscCode: "SBIN0000551" },
  "Amol Ramchandra halde": { basic: 13600, hra: 10880, other: 2720, doj: "2024-10-29", designation: "DTP-Executive-Interior Solution", department: "Nexgen", bankAccount: "60435375015", ifscCode: "MAHB0001187" },
  "Dharam Mehra": { basic: 28600, hra: 22880, other: 5720, doj: "2024-12-30", designation: "Project Asssitant Manager", department: "Nexgen", bankAccount: "60479498945", ifscCode: "MAHB0001187" },
  "Juhi Singh": { basic: 10500, hra: 8400, other: 2100, doj: "2024-04-02", designation: "Sr Executive", department: "Nexgen", bankAccount: "5232500101348601", ifscCode: "KARB0000523" },
  "Raj Ranka": { basic: 45100, hra: 36080, other: 9020, doj: "2025-07-01", designation: "AC& AMC Operations - Project Head ", department: "Nexgen", bankAccount: "50100556630780", ifscCode: "HDFC0006992" },
  "Maid": { basic: 8000, hra: 6000, other: 0, doj: "2026-04-30", designation: "office maid", department: "Nexgen", bankAccount: "925010027396132", ifscCode: "UTIB0004801" },
  "Sushila Parasnath boudh": { basic: 8000, hra: 6000, other: 0, doj: "2026-04-30", designation: "office maid", department: "Nexgen", bankAccount: "925010027396132", ifscCode: "UTIB0004801" },
  "Pandurang R. Darute": { basic: 12000, hra: 9600, other: 2400, doj: "2026-01-12", designation: "Senior Executive", department: "Nexgen", bankAccount: "093810110004996", ifscCode: "BKID0000938" },
  "Sunny S.Gupta": { basic: 11000, hra: 8800, other: 2200, doj: "2026-01-29", designation: "Senior Executive", department: "Nexgen", bankAccount: "9149601062", ifscCode: "KKBK0000629" },
  "Pralhad bhiku khot": { basic: 19100, hra: 15280, other: 3820, doj: "2026-02-09", designation: "Senior Manager", department: "Nexgen", bankAccount: "344901504991", ifscCode: "ICIC0003449" },
  "Nilesh Mistry": { basic: 27600, hra: 22080, other: 5520, doj: "2026-11-30", designation: "Project Associate", department: "Nexgen", bankAccount: "—", ifscCode: "—" },
  "Nilesh Ramanlal Mistry": { basic: 27600, hra: 22080, other: 5520, doj: "2026-11-30", designation: "Project Associate", department: "Nexgen", bankAccount: "—", ifscCode: "—" },
  "Krunal": { basic: 20500, hra: 16400, other: 4100, doj: "2026-10-31", designation: "Senior Account Executive", department: "Nexgen", bankAccount: "—", ifscCode: "—" },
  "Krunal Mistry": { basic: 20500, hra: 16400, other: 4100, doj: "2026-10-31", designation: "Senior Account Executive", department: "Nexgen", bankAccount: "—", ifscCode: "—" },
  "Yash Parmar": { basic: 1500, hra: 0, other: 0, doj: "-", designation: "software developers", department: "-", bankAccount: "25320100048258", ifscCode: "BARB0BHAEAS" },
  "Neel Chothani": { basic: 1500, hra: 0, other: 0, doj: "-", designation: "software developers", department: "-", bankAccount: "07120100049607", ifscCode: "BARB0DAHISA" },
  "Jinansh Shah": { basic: 1500, hra: 0, other: 0, doj: "-", designation: "software developers", department: "-", bankAccount: "159320775550", ifscCode: "INDB0001027" },
  "Jash Bharat Chothani": { basic: 1500, hra: 0, other: 0, doj: "2026-12-01", designation: "Full Stack Developer", department: "Nexgen", employmentType: "intern", email: "jashthakkar77@gmail.com" },
  "Kamlesh Dwarkadas Muni": { basic: 55519, hra: 0, other: 0, doj: "-", designation: "Rent", department: "-", bankAccount: "00471000026380", ifscCode: "HDFC0000047" },
  "Devarsh Kamlesh Muni": { basic: 55519, hra: 0, other: 0, doj: "-", designation: "Rent", department: "-", bankAccount: "50100364793760", ifscCode: "HDFC0000322" },
};

export function normalizeSalaryName(value: string): string {
  const norm = (value || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (norm === "vishal shau") return "vishal sahu";
  if (norm === "dharam" || norm === "dharam mehera") return "dharam mehra";
  return norm;
}

export function resolveConfiguredEmployeeEmail(name: string): string {
  for (const [key, cfg] of Object.entries(HARDCODED_SALARY_CONFIG)) {
    if (cfg.email && (normalizeSalaryName(key) === normalizeSalaryName(name) || fuzzySalaryNameMatch(key, name))) {
      return cfg.email;
    }
  }
  return "";
}

export function fuzzySalaryNameMatch(name1: string, name2: string): boolean {
  const n1 = normalizeSalaryName(name1);
  const n2 = normalizeSalaryName(name2);
  if (!n1 || !n2) return false;
  if (n1 === n2) return true;

  const words1 = n1.split(" ").filter((w) => w.length > 1);
  const words2 = n2.split(" ").filter((w) => w.length > 1);

  if (words1.length === 0 || words2.length === 0) return false;

  const [shorter, longer] = words1.length < words2.length ? [words1, words2] : [words2, words1];
  return shorter.every((word) => longer.includes(word));
}

export function isDirectPayslipEmployee(name: string): boolean {
  return DIRECT_PAYSLIP_EMPLOYEES.some((directName) => fuzzySalaryNameMatch(directName, name));
}

/** Split a total monthly package into Basic (50%), HRA (40%), Other (10%) unless direct-payslip. */
export function splitTotalSalaryPackage(
  totalSalary: number,
  isDirect = false
): { basic: number; hra: number; other: number } {
  const safeTotal = Math.max(0, Math.round(Number(totalSalary) || 0));
  if (safeTotal === 0) return { basic: 0, hra: 0, other: 0 };
  if (isDirect) return { basic: safeTotal, hra: 0, other: 0 };
  const basic = Math.round(safeTotal * 0.5);
  const hra = Math.round(safeTotal * 0.4);
  const other = Math.max(0, safeTotal - basic - hra);
  return { basic, hra, other };
}

/** Proportionally scale existing components so their sum matches `targetTotal` exactly. */
export function scaleSalaryComponents(
  basic: number,
  hra: number,
  other: number,
  targetTotal: number,
  isDirect = false
): { basic: number; hra: number; other: number } {
  const safeTarget = Math.max(0, Math.round(Number(targetTotal) || 0));
  if (safeTarget === 0) return { basic: 0, hra: 0, other: 0 };
  if (isDirect) return { basic: safeTarget, hra: 0, other: 0 };

  const currentTotal = Math.max(0, Number(basic) || 0) + Math.max(0, Number(hra) || 0) + Math.max(0, Number(other) || 0);
  if (currentTotal <= 0) {
    return splitTotalSalaryPackage(safeTarget, isDirect);
  }

  const ratio = safeTarget / currentTotal;
  const scaledBasic = Math.round(Math.max(0, Number(basic) || 0) * ratio);
  const scaledHra = Math.round(Math.max(0, Number(hra) || 0) * ratio);
  const scaledOther = Math.max(0, safeTarget - scaledBasic - scaledHra);
  return { basic: scaledBasic, hra: scaledHra, other: scaledOther };
}

export function resolveSalaryConfig(
  user: PayrollUser | null | undefined,
  fallbackName?: string,
  fallbackCode?: string
): MasterSalaryConfig {
  const displayName = user?.name || fallbackName || "";
  const isIntern = user?.employmentType === "intern";
  const isDirect = isDirectPayslipEmployee(displayName);
  const nameKey = user?.name ? normalizeSalaryName(user.name) : fallbackName ? normalizeSalaryName(fallbackName) : "";
  const idKey = user?.id ? normalizeSalaryName(String(user.id)) : "";
  const codeKey = user?.employeeCode
    ? normalizeSalaryName(user.employeeCode)
    : user?.empCode
      ? normalizeSalaryName(user.empCode)
      : fallbackCode
        ? normalizeSalaryName(fallbackCode)
        : "";

  let baseConfig: MasterSalaryConfig | null = null;

  // 0. Intern accounts pay a flat monthly stipend (no Basic/HRA/Other split)
  if (isIntern) {
    const stipendVal = Math.max(
      0,
      Math.round(Number(user?.stipend ?? user?.salary ?? user?.basicSalary ?? user?.basic ?? 0) || 0)
    );
    return {
      basic: stipendVal,
      hra: 0,
      other: 0,
      employmentType: "intern",
      deductions: user?.deductions,
      doj: user?.dateOfJoining || user?.doj,
      designation: user?.designation || "Intern",
      department: user?.department || "Nexgen",
      bankAccount: user?.bankAccount || "—",
      ifscCode: user?.ifscCode || "—",
    };
  }

  // 1. If user in DB has explicit basic/basicSalary (> 0), use DB components
  const userBasic = user?.basic ?? user?.basicSalary;
  const userHra = user?.hra;
  const userOther = user?.other ?? user?.otherAllowances;

  if (userBasic !== undefined && Number.isFinite(Number(userBasic)) && Number(userBasic) > 0) {
    const basicVal = Math.round(Number(userBasic));
    const hasExplicitHra = userHra !== undefined && Number.isFinite(Number(userHra));
    const hasExplicitOther = userOther !== undefined && Number.isFinite(Number(userOther));
    baseConfig = {
      basic: basicVal,
      hra: isDirect ? 0 : hasExplicitHra ? Math.round(Number(userHra)) : Math.round(basicVal * 0.8),
      other: isDirect ? 0 : hasExplicitOther ? Math.round(Number(userOther)) : Math.round(basicVal * 0.2),
      doj: user?.dateOfJoining || user?.doj,
      designation: user?.designation,
      department: user?.department,
      bankAccount: user?.bankAccount,
      ifscCode: user?.ifscCode,
      deductions: user?.deductions,
    };
  }

  // 2. Fall back to HARDCODED_SALARY_CONFIG if not explicitly in DB
  if (!baseConfig && (nameKey || idKey || codeKey)) {
    for (const [key, config] of Object.entries(HARDCODED_SALARY_CONFIG)) {
      if (
        fuzzySalaryNameMatch(key, nameKey) ||
        (idKey && normalizeSalaryName(key) === idKey) ||
        (codeKey && normalizeSalaryName(key) === codeKey)
      ) {
        baseConfig = config;
        break;
      }
    }
  }

  // 3. Fallback if only user.salary (total monthly package) is stored
  if (!baseConfig) {
    const split = splitTotalSalaryPackage(Number(user?.salary ?? 0), isDirect);
    baseConfig = {
      basic: split.basic,
      hra: split.hra,
      other: split.other,
    };
  }

  const dbTotal = Math.round(Number(user?.salary ?? 0));
  const baseTotal = baseConfig.basic + baseConfig.hra + baseConfig.other;

  // If DB total is set and differs from baseTotal (e.g. increment or manual salary edit), scale components cleanly
  if (dbTotal > 0 && Math.abs(dbTotal - baseTotal) > 1) {
    const scaled = scaleSalaryComponents(baseConfig.basic, baseConfig.hra, baseConfig.other, dbTotal, isDirect);
    return {
      basic: scaled.basic,
      hra: scaled.hra,
      other: scaled.other,
      deductions: user?.deductions ?? baseConfig.deductions,
      doj: user?.dateOfJoining || user?.doj || baseConfig.doj,
      designation: user?.designation || baseConfig.designation,
      department: user?.department || baseConfig.department,
      bankAccount: user?.bankAccount || baseConfig.bankAccount,
      ifscCode: user?.ifscCode || baseConfig.ifscCode,
    };
  }

  return {
    ...baseConfig,
    deductions: user?.deductions ?? baseConfig.deductions,
    doj: user?.dateOfJoining || user?.doj || baseConfig.doj,
    designation: user?.designation || baseConfig.designation,
    department: user?.department || baseConfig.department,
    bankAccount: user?.bankAccount || baseConfig.bankAccount,
    ifscCode: user?.ifscCode || baseConfig.ifscCode,
  };
}

/** Consistent summary for Employee Dashboard & Admin display */
export function getEmployeeSalarySummary(user: PayrollUser | null | undefined): {
  basic: number;
  hra: number;
  otherAllowances: number;
  totalMonthlySalary: number;
  isDirect: boolean;
} {
  const cfg = resolveSalaryConfig(user);
  const isDirect = isDirectPayslipEmployee(user?.name ?? "");
  const basic = Math.max(0, Math.round(cfg.basic || 0));
  const hra = isDirect ? 0 : Math.max(0, Math.round(cfg.hra || 0));
  const otherAllowances = isDirect ? 0 : Math.max(0, Math.round(cfg.other || 0));
  return {
    basic,
    hra,
    otherAllowances,
    totalMonthlySalary: basic + hra + otherAllowances,
    isDirect,
  };
}

export interface InHandSalaryDisplay {
  netPayable: number;
  grossAmount: number;
  basicAmount: number;
  deductions: number;
  sourceMonth: string | null;
  isFromPayslip: boolean;
}

export type PayslipLookupLike = {
  monthLabel: string;
  employeeId?: string;
  employeeCode?: string;
  employeeName?: string;
  netSalary?: number;
  basicSalary?: number;
  earnings?: { grossSalary?: number };
  deductions?: { totalDeductions?: number };
};

export type PayslipGroupLookupLike = {
  monthLabel: string;
  records: PayslipLookupLike[];
};

/**
 * Compute Net Amount Payable (in-hand salary, subject to TDS as applicable)
 * using the generated payslip record when available, or full-month statutory PT/deductions fallback.
 */
export function resolveEmployeeInHandSalary(params: {
  user: PayrollUser | null | undefined;
  empName: string;
  empCode?: string;
  payslipGroups?: PayslipGroupLookupLike[];
  monthFilter?: string | null;
}): InHandSalaryDisplay {
  const { user, empName, empCode, payslipGroups = [], monthFilter = null } = params;
  const sal = getEmployeeSalarySummary(user ?? { id: empCode || empName, name: empName, employeeCode: empCode });
  const targetUserId = user?.id;
  const targetNameNorm = normalizeSalaryName(user?.name || empName);
  const targetCodeNorm = normalizeSalaryName(String(user?.employeeCode || user?.empCode || empCode || ""));
  const hasRealCode = Boolean(targetCodeNorm) && targetCodeNorm !== "—" && targetCodeNorm !== "-";

  const matchesRecord = (rec: PayslipLookupLike): boolean => {
    if (targetUserId && rec.employeeId === targetUserId) return true;
    const rCode = normalizeSalaryName(String(rec.employeeCode || ""));
    if (hasRealCode && rCode === targetCodeNorm) return true;
    const rName = normalizeSalaryName(rec.employeeName || "");
    return Boolean(rName && targetNameNorm && (rName === targetNameNorm || fuzzySalaryNameMatch(rName, targetNameNorm)));
  };

  let matchedRecord: PayslipLookupLike | undefined;
  if (monthFilter) {
    const group = payslipGroups.find((g) => g.monthLabel === monthFilter);
    matchedRecord = group?.records.find(matchesRecord);
  } else {
    for (const group of payslipGroups) {
      const candidate = group.records.find(matchesRecord);
      if (candidate && (candidate.netSalary ?? 0) > 0) {
        matchedRecord = candidate;
        break;
      }
    }
  }

  if (matchedRecord && ((matchedRecord.netSalary ?? 0) > 0 || Boolean(monthFilter))) {
    const netPayable = Math.max(0, Math.round(matchedRecord.netSalary ?? 0));
    const grossAmount = Math.max(
      netPayable,
      Math.round(matchedRecord.earnings?.grossSalary ?? sal.totalMonthlySalary)
    );
    const deductions = Math.max(0, Math.round(matchedRecord.deductions?.totalDeductions ?? (grossAmount - netPayable)));
    return {
      netPayable,
      grossAmount,
      basicAmount: sal.basic || Math.round(matchedRecord.basicSalary ?? 0),
      deductions,
      sourceMonth: matchedRecord.monthLabel,
      isFromPayslip: true,
    };
  }

  // Fallback: Full-month in-hand net payable = Gross - PT (300 in Feb, 200 otherwise if basic >= 7500) - configured deductions
  const isFeb = monthFilter ? monthFilter.toLowerCase().includes("feb") : new Date().getMonth() === 1;
  const pt = !sal.isDirect && sal.basic >= 7500 && sal.totalMonthlySalary > 0 ? (isFeb ? 300 : 200) : 0;
  const manualDeductions = Math.round(
    (user?.deductions ?? []).reduce((sum, d) => sum + (Number(d?.amount) || 0), 0)
  );
  const deductions = pt + manualDeductions;
  const netPayable = Math.max(0, Math.round(sal.totalMonthlySalary - deductions));

  return {
    netPayable,
    grossAmount: sal.totalMonthlySalary,
    basicAmount: sal.basic,
    deductions,
    sourceMonth: monthFilter || null,
    isFromPayslip: false,
  };
}

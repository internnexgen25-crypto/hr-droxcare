import type { EmploymentType } from "@/lib/types";

export interface ExistingCodeSource {
  users?: Array<{ employeeCode?: string; empCode?: string; isExEmployee?: boolean }>;
  monthlyAttendance?: Array<{
    records?: Array<{ employeeCode?: string }>;
  }>;
}

/**
 * Collects all normalized non-empty employee codes across users and uploaded attendance sheets.
 */
export function collectAllEmployeeCodes(sources: ExistingCodeSource): Set<string> {
  const used = new Set<string>();
  const addIfValid = (raw?: string) => {
    const clean = String(raw ?? "").trim();
    if (!clean || clean === "—" || clean === "-" || clean === "null" || clean === "undefined") {
      return;
    }
    used.add(clean.toUpperCase());
  };

  for (const u of sources.users || []) {
    addIfValid(u.employeeCode);
    addIfValid(u.empCode);
  }
  for (const m of sources.monthlyAttendance || []) {
    for (const r of m.records || []) {
      addIfValid(r.employeeCode);
    }
  }
  return used;
}

/**
 * Automatically generates the next unique code based on role/employmentType:
 * - Admin: ADM-01, ADM-02, ...
 * - Intern: INT-01, INT-02, ...
 * - Full-Time Employee: next sequential numeric code following existing attendance/user codes (e.g. 32)
 */
export function generateNextEmployeeCode(params: {
  existingCodes: Set<string>;
  employmentType?: EmploymentType;
  role?: "admin" | "employee";
}): string {
  const { existingCodes, employmentType = "employee", role = "employee" } = params;

  if (role === "admin") {
    let maxNum = 0;
    existingCodes.forEach((c) => {
      const m = c.match(/^ADM-(\d+)$/i);
      if (m) maxNum = Math.max(maxNum, Number(m[1]));
    });
    let next = maxNum + 1;
    while (existingCodes.has(`ADM-${String(next).padStart(2, "0")}`)) {
      next += 1;
    }
    return `ADM-${String(next).padStart(2, "0")}`;
  }

  if (employmentType === "intern") {
    let maxNum = 0;
    existingCodes.forEach((c) => {
      const m = c.match(/^INT-(\d+)$/i);
      if (m) maxNum = Math.max(maxNum, Number(m[1]));
    });
    let next = maxNum + 1;
    while (existingCodes.has(`INT-${String(next).padStart(2, "0")}`)) {
      next += 1;
    }
    return `INT-${String(next).padStart(2, "0")}`;
  }

  let maxNumeric = 0;
  existingCodes.forEach((c) => {
    if (/^\d{1,4}$/.test(c)) {
      maxNumeric = Math.max(maxNumeric, Number(c));
    }
  });
  let nextNum = maxNumeric > 0 ? maxNumeric + 1 : 101;
  while (existingCodes.has(String(nextNum))) {
    nextNum += 1;
  }
  return String(nextNum);
}

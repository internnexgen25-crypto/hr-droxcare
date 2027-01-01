import { NextRequest, NextResponse } from "next/server";
import { getCollection, getDoc, updateDoc, deleteDoc, addDoc } from "@/lib/localdb";
import { isOfferExpired } from "@/lib/offerValidity";
import { OfferLetterRecord, User } from "@/lib/types";
import { ensurePayslipsForAllEmployees, recalculatePayslipsForEmployee } from "@/lib/payroll";
import { requireAdmin, requireAuth } from "@/lib/authServer";
import { hashPassword } from "@/lib/password";
import { syncScheduledResignations } from "@/lib/resignationService";
import { sendSalaryAdjustmentEmail } from "@/lib/emailService";
import { recordAuditLog } from "@/lib/auditLogger";
import { purgeExpiredOffers } from "@/lib/offerLetterService";
import { collectAllEmployeeCodes, generateNextEmployeeCode } from "@/lib/employeeCode";
import {
  isDirectPayslipEmployee,
  resolveSalaryConfig,
  scaleSalaryComponents,
  splitTotalSalaryPackage,
} from "@/lib/salaryBreakdown";

export const dynamic = "force-dynamic";

// GET /api/users — list all users (admin) or self (employee)
export async function GET(req: NextRequest) {
  try {
    await Promise.all([
      syncScheduledResignations(),
      purgeExpiredOffers().catch(() => {}),
    ]);
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;

    if (auth.user.role !== "admin") {
      return NextResponse.json({ users: [auth.user] }, { status: 200 });
    }

    const fresh = new URL(req.url).searchParams.get("fresh") === "1";
    const users = await getCollection<Omit<User, "id">>("users", undefined, fresh);

    // Strip passwords before sending
    const safeUsers = users.map(({ password: _p, ...rest }) => rest);
    return NextResponse.json(
      { users: safeUsers },
      { status: 200, headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (error) {
    console.error("Get users error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

// POST /api/users — create a new employee (admin only)
export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    const body = await req.json();
    const {
      name,
      employeeCode,
      email,
      password,
      role = "employee",
      employmentType = "employee",
      stipend,
      designation,
      department,
      dateOfJoining,
      address,
      candidateAddress,
      officeLocation,
      basicSalary,
      basic,
      hra,
      otherAllowances,
      other,
      salary,
      bankAccount,
      ifscCode,
      totalLeaves,
    } = body;

    const normalizedName = String(name ?? "").trim();
    const normalizedEmail = String(email ?? "").trim().toLowerCase();
    const rawCode = String(employeeCode ?? "").trim();
    const rawInputPassword = String(password ?? "").trim();
    const resolvedRole = role === "admin" ? "admin" : "employee";
    const resolvedEmploymentType = employmentType === "intern" ? "intern" : "employee";
    const normalizedPassword = rawInputPassword;

    if (!normalizedName) {
      return NextResponse.json({ error: "Employee Name is required." }, { status: 400 });
    }
    if (!normalizedEmail) {
      return NextResponse.json({ error: "Email address is required." }, { status: 400 });
    }
    if (!normalizedPassword) {
      return NextResponse.json({ error: "Password is required." }, { status: 400 });
    }

    await purgeExpiredOffers().catch(() => {});
    const allUsers = await getCollection<Omit<User, "id">>("users", undefined, true);
    const activeOffers = await getCollection<OfferLetterRecord>("offerLetters", undefined, true).catch(() => []);

    // Check email uniqueness against permanent users & active pending offers
    const matchedEmailUser = allUsers.find(
      (u) => String(u.email ?? "").trim().toLowerCase() === normalizedEmail
    );
    if (matchedEmailUser) {
      return NextResponse.json(
        {
          error: matchedEmailUser.isExEmployee
            ? "This email belongs to an ex-employee account and cannot be reused. Rejoining employees must use a new Login ID (email) and password."
            : "An employee with this email already exists.",
        },
        { status: 409 }
      );
    }

    const matchedPendingOffer = activeOffers.find(
      (o) =>
        o.status !== "revoked" &&
        o.status !== "signed" &&
        !o.employeeSignedAt &&
        !isOfferExpired(o) &&
        String(o.employeeEmail ?? "").trim().toLowerCase() === normalizedEmail
    );
    if (matchedPendingOffer) {
      return NextResponse.json(
        {
          error: `An active Onboarding Offer (${matchedPendingOffer.temporaryEmployeeId || matchedPendingOffer.verificationCode}) already exists for this email.`,
        },
        { status: 409 }
      );
    }

    let normalizedCode = rawCode;
    if (!normalizedCode || normalizedCode.toUpperCase() === "AUTO") {
      const monthlyAtt = await getCollection<{ records?: Array<{ employeeCode?: string }> }>(
        "monthlyAttendance"
      ).catch(() => []);
      const existingCodes = collectAllEmployeeCodes({
        users: allUsers,
        monthlyAttendance: monthlyAtt,
      });
      normalizedCode = generateNextEmployeeCode({
        existingCodes,
        employmentType: resolvedEmploymentType,
        role: resolvedRole,
      });
    } else {
      const codeExists = allUsers.some(
        (u) =>
          !u.isExEmployee &&
          String((u as any).employeeCode ?? (u as any).empCode ?? "").trim().toLowerCase() ===
            normalizedCode.toLowerCase()
      );
      if (codeExists) {
        return NextResponse.json(
          { error: `Employee code "${normalizedCode}" is already in use.` },
          { status: 409 }
        );
      }
    }

    // If this email was previously deleted, unblock it
    try {
      const deletedAccounts = await getCollection<{ id: string; email: string }>("deletedAccounts");
      const matched = deletedAccounts.filter(
        (d) => String(d.email ?? "").trim().toLowerCase() === normalizedEmail
      );
      for (const d of matched) {
        await deleteDoc("deletedAccounts", d.id);
      }
    } catch (e) {
      console.warn("Could not clean up deletedAccounts:", e);
    }

    let basicNum = Math.max(0, Math.round(Number(basicSalary ?? basic ?? 0) || 0));
    let hraNum = Math.max(0, Math.round(Number(hra ?? 0) || 0));
    let otherNum = Math.max(0, Math.round(Number(otherAllowances ?? other ?? 0) || 0));
    const isDirect = isDirectPayslipEmployee(normalizedName);
    let totalSalary = Math.max(0, Math.round(Number(salary) || (basicNum + hraNum + otherNum)));

    if (resolvedEmploymentType === "intern") {
      const stipendVal = Math.max(
        0,
        Math.round(Number(stipend ?? salary ?? basicSalary ?? basic ?? 0) || 0)
      );
      basicNum = stipendVal;
      hraNum = 0;
      otherNum = 0;
      totalSalary = stipendVal;
    } else if (totalSalary > 0 && basicNum === 0 && hraNum === 0 && otherNum === 0) {
      const split = splitTotalSalaryPackage(totalSalary, isDirect);
      basicNum = split.basic;
      hraNum = split.hra;
      otherNum = split.other;
    } else if (isDirect && totalSalary > 0) {
      basicNum = totalSalary;
      hraNum = 0;
      otherNum = 0;
    } else if (basicNum + hraNum + otherNum > 0 && !Number(salary)) {
      totalSalary = basicNum + hraNum + otherNum;
    }
    const policiesDoc = await getDoc<{ annualLeaves?: number }>("policies", "default");
    const policyAnnual = typeof policiesDoc?.annualLeaves === "number" && policiesDoc.annualLeaves > 0 ? policiesDoc.annualLeaves : 22;
    const parsedLeaves = Number(totalLeaves);
    const resolvedLeaves = Number.isFinite(parsedLeaves) && parsedLeaves >= 0 ? parsedLeaves : policyAnnual;

    const dojStr = dateOfJoining ? String(dateOfJoining).trim() : "";
    const desigStr = designation ? String(designation).trim() : "";
    const deptStr = department ? String(department).trim() : "";
    const addrStr = String(candidateAddress ?? address ?? "").trim();
    const locStr = String(officeLocation ?? "").trim();
    const bankStr = bankAccount ? String(bankAccount).trim() : "";
    const ifscStr = ifscCode ? String(ifscCode).trim().toUpperCase() : "";

    const newUserDoc: Record<string, unknown> = {
      name: normalizedName,
      employeeCode: normalizedCode,
      empCode: normalizedCode,
      email: normalizedEmail,
      password: hashPassword(normalizedPassword),
      role: resolvedRole,
      employmentType: resolvedEmploymentType,
      ...(resolvedEmploymentType === "intern" ? { stipend: totalSalary } : {}),
      ...(addrStr ? { address: addrStr } : {}),
      ...(locStr ? { officeLocation: locStr } : {}),
      offerSigned: true,
      dateOfJoining: dojStr,
      doj: dojStr,
      designation: desigStr,
      department: deptStr,
      bankAccount: bankStr,
      ifscCode: ifscStr,
      basicSalary: basicNum,
      basic: basicNum,
      hra: hraNum,
      otherAllowances: otherNum,
      other: otherNum,
      salary: totalSalary,
      totalLeaves: resolvedLeaves,
      leavesTaken: 0,
      absentDays: 0,
      createdAt: new Date().toISOString(),
    };

    const id = await addDoc("users", newUserDoc);
    const createdUser: User = { id, ...(newUserDoc as unknown as Omit<User, "id">) };

    // 1. Sync with monthlyAttendance collection & ensure payslips for all months
    try {
      await ensurePayslipsForAllEmployees();
    } catch (attErr) {
      console.warn("Could not sync employee with monthly attendance and payslips:", attErr);
    }

    const { password: _p, ...safeUser } = createdUser;
    return NextResponse.json(
      {
        message: "Employee added successfully.",
        tempStage: false,
        user: safeUser,
        offerLetter: null,
        offerEmailSent: false,
        offerEmailError: null,
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("Add employee error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

// PATCH /api/users — update salary, components, deductions, or profile fields for a user
export async function PATCH(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    const {
      userId,
      salary,
      totalLeaves,
      deductions,
      role,
      employmentType,
      stipend,
      designation,
      department,
      bankAccount,
      ifscCode,
      dateOfJoining,
      doj,
      basicSalary,
      basic,
      hra,
      otherAllowances,
      other,
      isExEmployee,
      exEmployeeAt,
      exEmployeeReason,
      photoUrl,
    } = await req.json();

    if (!userId) {
      return NextResponse.json({ error: "userId is required." }, { status: 400 });
    }

    if (isExEmployee === false) {
      return NextResponse.json(
        {
          error:
            "Ex-employee accounts cannot be reactivated. Please register the rejoining employee with a new Login ID and password.",
        },
        { status: 400 }
      );
    }

    const existingUser = await getDoc<User>("users", userId);
    if (!existingUser) {
      return NextResponse.json({ error: "User not found." }, { status: 404 });
    }

    if (isExEmployee === true && existingUser.id === auth.user.id) {
      return NextResponse.json(
        { error: "You cannot mark your own active admin account as an ex-employee." },
        { status: 400 }
      );
    }

    const updates: Record<string, any> = {};
    const hasBasicInput = basicSalary !== undefined || basic !== undefined;
    const hasHraInput = hra !== undefined;
    const hasOtherInput = otherAllowances !== undefined || other !== undefined;
    const hasSalaryInput = salary !== undefined;
    const isDirect = isDirectPayslipEmployee(existingUser.name ?? "");
    const targetEmpType =
      employmentType === "intern" || employmentType === "employee"
        ? employmentType
        : existingUser.employmentType || "employee";
    const isInternUser = targetEmpType === "intern";

    if (employmentType === "intern" || employmentType === "employee") {
      updates.employmentType = targetEmpType;
    }

    if (isInternUser && (stipend !== undefined || hasSalaryInput || hasBasicInput)) {
      const nextStipend = Math.max(
        0,
        Math.round(Number(stipend ?? salary ?? basicSalary ?? basic ?? 0) || 0)
      );
      updates.stipend = nextStipend;
      updates.basicSalary = nextStipend;
      updates.basic = nextStipend;
      updates.hra = 0;
      updates.otherAllowances = 0;
      updates.other = 0;
      updates.salary = nextStipend;
    } else if (hasBasicInput || hasHraInput || hasOtherInput) {
      const currentCfg = resolveSalaryConfig(existingUser);
      const nextBasic = hasBasicInput
        ? Math.max(0, Math.round(Number(basicSalary ?? basic) || 0))
        : Math.round(currentCfg.basic);
      const nextHra = isDirect
        ? 0
        : hasHraInput
          ? Math.max(0, Math.round(Number(hra) || 0))
          : Math.round(currentCfg.hra);
      const nextOther = isDirect
        ? 0
        : hasOtherInput
          ? Math.max(0, Math.round(Number(otherAllowances ?? other) || 0))
          : Math.round(currentCfg.other);

      updates.basicSalary = nextBasic;
      updates.basic = nextBasic;
      updates.hra = nextHra;
      updates.otherAllowances = nextOther;
      updates.other = nextOther;
      updates.salary = hasSalaryInput
        ? Math.max(0, Math.round(Number(salary) || 0))
        : nextBasic + nextHra + nextOther;
    } else if (hasSalaryInput) {
      const targetSalary = Math.max(0, Math.round(Number(salary) || 0));
      const currentCfg = resolveSalaryConfig(existingUser);
      const scaled = scaleSalaryComponents(
        currentCfg.basic,
        currentCfg.hra,
        currentCfg.other,
        targetSalary,
        isDirect
      );
      updates.salary = targetSalary;
      updates.basicSalary = scaled.basic;
      updates.basic = scaled.basic;
      updates.hra = scaled.hra;
      updates.otherAllowances = scaled.other;
      updates.other = scaled.other;
    }

    if (totalLeaves !== undefined) updates.totalLeaves = totalLeaves;
    if (deductions !== undefined) updates.deductions = deductions;
    if (role !== undefined) updates.role = role;
    if (designation !== undefined) updates.designation = designation;
    if (department !== undefined) updates.department = department;
    if (bankAccount !== undefined) updates.bankAccount = bankAccount;
    if (ifscCode !== undefined) updates.ifscCode = ifscCode;
    if (dateOfJoining !== undefined || doj !== undefined) {
      const dojVal = String(dateOfJoining ?? doj ?? "").trim();
      updates.dateOfJoining = dojVal;
      updates.doj = dojVal;
    }
    if (isExEmployee === true) {
      updates.isExEmployee = true;
      updates.exEmployeeAt = exEmployeeAt
        ? String(exEmployeeAt).trim()
        : new Date().toISOString().slice(0, 10);
      if (exEmployeeReason !== undefined) {
        updates.exEmployeeReason = String(exEmployeeReason).trim();
      }
    } else if (existingUser.isExEmployee) {
      if (exEmployeeAt !== undefined && String(exEmployeeAt).trim()) {
        updates.exEmployeeAt = String(exEmployeeAt).trim();
      }
      if (exEmployeeReason !== undefined) {
        updates.exEmployeeReason = String(exEmployeeReason).trim();
      }
    }
    if (photoUrl !== undefined) {
      const normalizedPhoto = String(photoUrl ?? "").trim();
      if (normalizedPhoto && (!normalizedPhoto.startsWith("data:image/") || normalizedPhoto.length > 260_000)) {
        return NextResponse.json(
          { error: "Profile image must be a compact JPEG/PNG data URL (under 250KB)." },
          { status: 400 }
        );
      }
      updates.photoUrl = normalizedPhoto;
    }

    const existingSalaryCfg = resolveSalaryConfig(existingUser);
    const previousSalaryTotal = Math.round(
      existingSalaryCfg.basic + existingSalaryCfg.hra + existingSalaryCfg.other
    );
    const existingDeductions = Array.isArray(existingUser.deductions)
      ? existingUser.deductions.map((d) => ({
          amount: Math.round(Number(d?.amount) || 0),
          reason: String(d?.reason ?? ""),
        }))
      : [];

    if (Object.keys(updates).length === 0) {
      return NextResponse.json({ error: "Nothing to update." }, { status: 400 });
    }

    await updateDoc("users", userId, updates);

    // Recalculate payslips for this employee whenever salary, deductions, or payslip metadata change
    const affectsPayslip =
      hasSalaryInput ||
      hasBasicInput ||
      hasHraInput ||
      hasOtherInput ||
      deductions !== undefined ||
      designation !== undefined ||
      department !== undefined ||
      bankAccount !== undefined ||
      ifscCode !== undefined ||
      dateOfJoining !== undefined ||
      doj !== undefined;

    if (affectsPayslip) {
      try {
        await recalculatePayslipsForEmployee(userId);
      } catch (pe) {
        console.warn("Could not recalculate payslips after user update:", pe);
      }
    }

    // Immediate email + audit log for Salary Increments / Revisions and Deductions
    const emailStatuses: { kind: string; success: boolean; sentTo?: string; error?: string }[] = [];
    const todayIso = new Date().toISOString().split("T")[0];
    const empCodeStr = existingUser.employeeCode || existingUser.empCode || "—";

    const hasSalaryAdjustment =
      (hasSalaryInput || hasBasicInput || hasHraInput || hasOtherInput) &&
      updates.salary !== undefined &&
      Math.round(Number(updates.salary)) !== previousSalaryTotal;

    if (hasSalaryAdjustment) {
      const nextTotal = Math.round(Number(updates.salary));
      const kind = nextTotal > previousSalaryTotal ? "increment" : "salary_revision";
      await recordAuditLog({
        editorId: auth.user.id,
        editorName: auth.user.name || "Administrator",
        employeeCode: empCodeStr,
        employeeName: existingUser.name || "Employee",
        date: todayIso,
        field: kind === "increment" ? "Salary Increment" : "Salary Revision",
        fromState: `₹${previousSalaryTotal.toLocaleString("en-IN")}`,
        toState: `₹${nextTotal.toLocaleString("en-IN")}`,
        changeType: "summary",
      });

      const resMail = await sendSalaryAdjustmentEmail({
        kind,
        employeeName: existingUser.name || "Employee",
        employeeEmail: existingUser.email || "",
        employeeCode: empCodeStr,
        designation: (updates.designation as string) ?? existingUser.designation,
        department: (updates.department as string) ?? existingUser.department,
        previousTotal: previousSalaryTotal,
        newTotal: nextTotal,
        delta: nextTotal - previousSalaryTotal,
        previousComponents: {
          basic: Math.round(existingSalaryCfg.basic),
          hra: Math.round(existingSalaryCfg.hra),
          other: Math.round(existingSalaryCfg.other),
        },
        newComponents: {
          basic: Math.round(Number(updates.basicSalary ?? existingSalaryCfg.basic)),
          hra: Math.round(Number(updates.hra ?? existingSalaryCfg.hra)),
          other: Math.round(Number(updates.otherAllowances ?? existingSalaryCfg.other)),
        },
        actorName: auth.user.name || "HR Administration",
        actorEmail: auth.user.email,
        effectiveDate: todayIso,
      });
      emailStatuses.push({ kind, ...resMail });
    }

    if (deductions !== undefined && Array.isArray(deductions)) {
      const nextDeductions = deductions.map((d: { amount?: unknown; reason?: unknown }) => ({
        amount: Math.round(Number(d?.amount) || 0),
        reason: String(d?.reason ?? "").trim(),
      }));
      const activeTotal = nextDeductions.reduce((s, d) => s + d.amount, 0);

      // Compute added vs removed deduction rows preserving duplicate amounts/reasons cleanly
      const poolPrev = [...existingDeductions];
      const addedItems: { amount: number; reason: string }[] = [];
      for (const item of nextDeductions) {
        const idx = poolPrev.findIndex(
          (p) => p.amount === item.amount && p.reason === item.reason
        );
        if (idx >= 0) {
          poolPrev.splice(idx, 1);
        } else {
          addedItems.push(item);
        }
      }
      const removedItems = poolPrev;

      if (addedItems.length > 0) {
        const addedSum = addedItems.reduce((s, d) => s + d.amount, 0);
        await recordAuditLog({
          editorId: auth.user.id,
          editorName: auth.user.name || "Administrator",
          employeeCode: empCodeStr,
          employeeName: existingUser.name || "Employee",
          date: todayIso,
          field: "Payroll Deduction",
          fromState: `₹${existingDeductions.reduce((s, d) => s + d.amount, 0).toLocaleString("en-IN")}`,
          toState: `₹${activeTotal.toLocaleString("en-IN")} (+₹${addedSum.toLocaleString("en-IN")}: ${addedItems.map((i) => i.reason).join(", ")})`,
          changeType: "summary",
        });

        const resMail = await sendSalaryAdjustmentEmail({
          kind: "deduction",
          employeeName: existingUser.name || "Employee",
          employeeEmail: existingUser.email || "",
          employeeCode: empCodeStr,
          designation: (updates.designation as string) ?? existingUser.designation,
          department: (updates.department as string) ?? existingUser.department,
          adjustmentItems: addedItems,
          activeTotalDeductions: activeTotal,
          actorName: auth.user.name || "HR Administration",
          actorEmail: auth.user.email,
          effectiveDate: todayIso,
        });
        emailStatuses.push({ kind: "deduction", ...resMail });
      } else if (removedItems.length > 0) {
        await recordAuditLog({
          editorId: auth.user.id,
          editorName: auth.user.name || "Administrator",
          employeeCode: empCodeStr,
          employeeName: existingUser.name || "Employee",
          date: todayIso,
          field: "Payroll Deduction Removed",
          fromState: `₹${existingDeductions.reduce((s, d) => s + d.amount, 0).toLocaleString("en-IN")}`,
          toState: `₹${activeTotal.toLocaleString("en-IN")}`,
          changeType: "summary",
        });

        const resMail = await sendSalaryAdjustmentEmail({
          kind: "deduction_removed",
          employeeName: existingUser.name || "Employee",
          employeeEmail: existingUser.email || "",
          employeeCode: empCodeStr,
          designation: (updates.designation as string) ?? existingUser.designation,
          department: (updates.department as string) ?? existingUser.department,
          adjustmentItems: removedItems,
          activeTotalDeductions: activeTotal,
          actorName: auth.user.name || "HR Administration",
          actorEmail: auth.user.email,
          effectiveDate: todayIso,
        });
        emailStatuses.push({ kind: "deduction_removed", ...resMail });
      }
    }

    const emailSent = emailStatuses.some((e) => e.success);
    const emailRecipient = emailStatuses.find((e) => e.sentTo)?.sentTo;
    const emailError = emailStatuses.find((e) => !e.success && e.error)?.error;

    return NextResponse.json(
      {
        message: "User updated successfully.",
        emailSent,
        emailRecipient,
        emailError,
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("Update user error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

// DELETE /api/users?userId=X&empName=Y&email=Z
// Removes user account, wipes from all monthly attendance, blocks email on login
export async function DELETE(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    const { searchParams } = new URL(req.url);
    const userId = searchParams.get("userId");
    const empName = searchParams.get("empName");
    const email   = searchParams.get("email");

    // 1. Remove registered user account
    if (userId) {
      await deleteDoc("users", userId);
    }

    // 2. Block email so login returns "account deleted" message
    if (email) {
      await addDoc("deletedAccounts", { email: email.trim().toLowerCase() });
    }

    // 3. Remove this employee's records from every uploaded month
    if (empName) {
      const nameLower = empName.trim().toLowerCase();
      const months = await getCollection<{ monthLabel: string; rawRange: string; fileName: string; records: unknown[] }>("monthlyAttendance");
      for (const month of months) {
        const records = Array.isArray(month.records) ? month.records : [];
        const filtered = (records as Record<string, unknown>[]).filter(
          (r) => String(r["employeeName"] ?? "").trim().toLowerCase() !== nameLower
        );
        if (filtered.length !== records.length) {
          await updateDoc("monthlyAttendance", month.id, { records: filtered });
        }
      }
    }

    return NextResponse.json({ message: "Employee deleted successfully." }, { status: 200 });
  } catch (error) {
    console.error("Delete employee error:", error);
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

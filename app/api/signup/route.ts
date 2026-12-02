import { NextRequest, NextResponse } from "next/server";
import { getCollection, addDoc, getDoc, isFirestoreQuotaError } from "@/lib/localdb";
import { User } from "@/lib/types";
import { ensurePayslipsForAllEmployees } from "@/lib/payroll";
import { hashPassword } from "@/lib/password";
import { getSessionUser, setSessionCookie } from "@/lib/authServer";
import { resolveSalaryConfig } from "@/lib/salaryBreakdown";

function mapSignupError(error: unknown): { status: number; message: string } {
  const code = (error as { code?: number | string })?.code;
  const details = (error as { details?: string })?.details ?? "";
  const message = String((error as { message?: string })?.message ?? "");

  if (code === 5 || message.includes("NOT_FOUND")) {
    return {
      status: 503,
      message:
        "Firestore database not found for this project. Open Firebase Console -> Firestore Database -> Create database (Native mode), then retry.",
    };
  }

  if (code === 7 || details.includes("SERVICE_DISABLED") || message.includes("PERMISSION_DENIED")) {
    return {
      status: 503,
      message:
        "Firestore API is disabled or the service account lacks access. Enable Cloud Firestore API and verify IAM permissions, then retry.",
    };
  }

  if (isFirestoreQuotaError(error)) {
    return {
      status: 503,
      message: "Firestore daily/rate quota reached for this Firebase project. Wait for quota reset or upgrade the Firebase plan.",
    };
  }

  return { status: 500, message: "Internal server error." };
}

export async function POST(req: NextRequest) {
  try {
    const { name, email, password, role, employeeCode, dateOfJoining, designation, department, bankAccount, ifscCode } = await req.json();
    const normalizedName = String(name ?? "").trim();
    const normalizedEmail = String(email ?? "").trim().toLowerCase();
    const normalizedPassword = String(password ?? "").trim();

    if (!normalizedName || !normalizedEmail || !normalizedPassword || !role) {
      return NextResponse.json(
        { error: "All fields are required." },
        { status: 400 }
      );
    }

    if (role !== "admin" && role !== "employee") {
      return NextResponse.json(
        { error: "Role must be admin or employee." },
        { status: 400 }
      );
    }

    const allUsers = await getCollection<Omit<User, "id">>("users");
    const hasExistingAdmin = allUsers.some((u) => u.role === "admin");
    if (role === "admin" && hasExistingAdmin) {
      const sessionUser = await getSessionUser(req);
      if (!sessionUser || sessionUser.role !== "admin") {
        return NextResponse.json(
          { error: "Admin signup is restricted. Please sign up as an employee or contact an administrator." },
          { status: 403 }
        );
      }
    }

    const matchedEmailUser = allUsers.find(
      (u) => String(u.email ?? "").trim().toLowerCase() === normalizedEmail
    );

    if (matchedEmailUser) {
      return NextResponse.json(
        {
          error: matchedEmailUser.isExEmployee
            ? "This email belongs to an ex-employee account and cannot be reused. To rejoin, please register with a new Login ID (email) and password."
            : "An account with this email already exists.",
        },
        { status: 409 }
      );
    }

    const policiesDoc = await getDoc<{ annualLeaves?: number }>("policies", "default");
    const defaultLeaves = typeof policiesDoc?.annualLeaves === "number" && policiesDoc.annualLeaves > 0
      ? policiesDoc.annualLeaves
      : 22;

    const normalizedCode = String(employeeCode ?? "").trim();
    const resolvedSalary = resolveSalaryConfig(null, normalizedName, normalizedCode);
    const initialTotalSalary = role === "employee"
      ? resolvedSalary.basic + resolvedSalary.hra + resolvedSalary.other
      : 0;

    const newUser: Omit<User, "id"> = {
      name: normalizedName,
      email: normalizedEmail,
      password: hashPassword(normalizedPassword),
      role,
      ...(normalizedCode ? { employeeCode: normalizedCode } : {}),
      totalLeaves: defaultLeaves,
      leavesTaken: 0,
      absentDays: 0,
      salary: initialTotalSalary,
      ...(role === "employee"
        ? {
            basicSalary: resolvedSalary.basic,
            hra: resolvedSalary.hra,
            otherAllowances: resolvedSalary.other,
          }
        : {}),
      dateOfJoining: dateOfJoining || resolvedSalary.doj || "",
      designation: designation || resolvedSalary.designation || "",
      department: department || resolvedSalary.department || "",
      bankAccount: bankAccount || resolvedSalary.bankAccount || "",
      ifscCode: ifscCode || resolvedSalary.ifscCode || "",
    };

    const id = await addDoc("users", newUser as Record<string, unknown>);
    const user: User = { id, ...newUser };

    if (user.role !== "admin") {
      try {
        await ensurePayslipsForAllEmployees();
      } catch (e) {
        console.warn("Could not ensure initial payslips for new signup:", e);
      }
    }

    const { password: _p, ...safeUser } = user;

    const response = NextResponse.json({ user: safeUser }, { status: 201 });
    setSessionCookie(response, safeUser);

    return response;
  } catch (error) {
    console.error("Signup error:", error);
    const mapped = mapSignupError(error);
    return NextResponse.json(
      { error: mapped.message },
      { status: mapped.status }
    );
  }
}

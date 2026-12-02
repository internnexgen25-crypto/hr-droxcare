import { randomInt } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  addDoc,
  getCollection,
  getDoc,
  isFirestoreQuotaError,
  queryCollection,
  updateDoc,
} from "@/lib/localdb";
import { requireAdmin } from "@/lib/authServer";
import { sendAdminEmailChangeOtpEmail } from "@/lib/emailService";
import { recordAuditLog } from "@/lib/auditLogger";
import type { User } from "@/lib/types";

interface AdminEmailChangeTokenDoc {
  id?: string;
  userId: string;
  adminId: string;
  newEmail: string;
  code: string;
  createdAt: string;
  expiresAt: string;
  used: boolean;
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

/**
 * POST /api/users/email (Admin only)
 * Changes an employee's registered email by sending a verification OTP email to the NEW email ID.
 * - action: "send_new_email_otp"   -> sends 6-digit OTP to newEmail
 * - action: "verify_new_email_otp" -> verifies OTP and updates user's email
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;

    const { action, userId, newEmail, code } = (await req.json()) as {
      action?: string;
      userId?: string;
      newEmail?: string;
      code?: string;
    };

    if (!userId) {
      return NextResponse.json({ error: "userId is required." }, { status: 400 });
    }

    const targetUser = await getDoc<User>("users", userId);
    if (!targetUser) {
      return NextResponse.json({ error: "Employee not found." }, { status: 404 });
    }

    if (targetUser.isExEmployee) {
      return NextResponse.json(
        {
          error:
            "Ex-employee accounts cannot change their old email. Rejoin them with a new Login ID and password instead.",
        },
        { status: 400 }
      );
    }

    const normalizedNewEmail = String(newEmail ?? "").trim().toLowerCase();
    const currentEmail = String(targetUser.email ?? "").trim().toLowerCase();

    if (!normalizedNewEmail || !isValidEmail(normalizedNewEmail)) {
      return NextResponse.json(
        { error: "Please enter a valid new email ID." },
        { status: 400 }
      );
    }

    if (normalizedNewEmail === currentEmail) {
      return NextResponse.json(
        { error: "New email must be different from the current registered email." },
        { status: 400 }
      );
    }

    const allUsers = await getCollection<User>("users");
    const emailConflict = allUsers.find(
      (u) =>
        u.id !== userId &&
        String(u.email ?? "").trim().toLowerCase() === normalizedNewEmail
    );
    if (emailConflict) {
      return NextResponse.json(
        {
          error: emailConflict.isExEmployee
            ? "This email belongs to a deactivated ex-employee account and cannot be reused."
            : "This email ID is already assigned to another user.",
        },
        { status: 409 }
      );
    }

    if (action === "send_new_email_otp") {
      const otpCode = String(randomInt(100000, 1000000));
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 15 * 60 * 1000).toISOString();

      const emailResult = await sendAdminEmailChangeOtpEmail(
        normalizedNewEmail,
        targetUser.name || "Employee",
        auth.user.name || "Administrator",
        otpCode
      );
      if (!emailResult.success) {
        return NextResponse.json(
          {
            error:
              emailResult.error ||
              "Could not send verification email to the new email ID. Check SMTP configuration.",
          },
          { status: 503 }
        );
      }

      await addDoc("adminEmailChangeTokens", {
        userId,
        adminId: auth.user.id,
        newEmail: normalizedNewEmail,
        code: otpCode,
        createdAt: now.toISOString(),
        expiresAt,
        used: false,
      });

      return NextResponse.json(
        {
          success: true,
          message: `Verification OTP email sent to ${normalizedNewEmail}.`,
        },
        { status: 200 }
      );
    }

    if (action === "verify_new_email_otp") {
      const providedCode = String(code ?? "").trim();
      if (!providedCode) {
        return NextResponse.json(
          { error: "Please enter the 6-digit verification code sent to the new email ID." },
          { status: 400 }
        );
      }

      const tokens = await queryCollection<AdminEmailChangeTokenDoc>(
        "adminEmailChangeTokens",
        "userId",
        userId,
        "-createdAt"
      );

      const nowMs = Date.now();
      const validToken = tokens.find(
        (t) =>
          !t.used &&
          t.newEmail === normalizedNewEmail &&
          t.code === providedCode &&
          new Date(t.expiresAt).getTime() > nowMs
      );

      if (!validToken || !validToken.id) {
        return NextResponse.json(
          { error: "Invalid or expired verification code for this email ID." },
          { status: 400 }
        );
      }

      await updateDoc("adminEmailChangeTokens", validToken.id, { used: true });
      await updateDoc("users", userId, { email: normalizedNewEmail });

      const updated = await getDoc<User>("users", userId);
      if (!updated) {
        return NextResponse.json({ error: "User not found." }, { status: 404 });
      }
      await recordAuditLog({
        editorId: auth.user.id,
        editorName: auth.user.name || "Administrator",
        employeeCode: updated.employeeCode || updated.empCode || "—",
        employeeName: updated.name || "Employee",
        date: new Date().toISOString().split("T")[0],
        field: "Registered Email",
        fromState: currentEmail || "—",
        toState: normalizedNewEmail,
        changeType: "summary",
      });
      const { password: _p, ...safeUser } = updated;

      return NextResponse.json(
        {
          success: true,
          message: `Registered email updated to ${normalizedNewEmail}.`,
          user: safeUser,
        },
        { status: 200 }
      );
    }

    return NextResponse.json({ error: "Invalid action." }, { status: 400 });
  } catch (error) {
    console.error("Admin email change error:", error);
    if (isFirestoreQuotaError(error)) {
      return NextResponse.json(
        { error: "Database quota limit reached. Please retry shortly." },
        { status: 503 }
      );
    }
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

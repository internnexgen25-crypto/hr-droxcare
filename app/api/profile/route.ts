import { randomInt } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  addDoc,
  getDoc,
  isFirestoreQuotaError,
  queryCollection,
  updateDoc,
} from "@/lib/localdb";
import { requireAuth } from "@/lib/authServer";
import { sendPasswordChangedNoticeEmail, sendProfileUpdateOtpEmail } from "@/lib/emailService";
import { recordAuditLog } from "@/lib/auditLogger";
import { validatePasswordChange } from "@/lib/password";
import type { User } from "@/lib/types";

interface ProfileChangeTokenDoc {
  id?: string;
  userId: string;
  email: string;
  code: string;
  createdAt: string;
  expiresAt: string;
  used: boolean;
}

/**
 * POST /api/profile
 * Employee profile updates (name, phone, photoUrl) require OTP sent to their registered email.
 * Employees CANNOT change their registered email — only an Administrator can change emails.
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      action?: string;
      expectedUserId?: string;
      preferredRole?: "admin" | "employee";
      code?: string;
      name?: string;
      phone?: string;
      photoUrl?: string;
      email?: string;
      currentPassword?: string;
      newPassword?: string;
      confirmPassword?: string;
    };

    // Match the caller's portal role cookie first so simultaneous admin & employee sessions never collide.
    const rolePref = body.preferredRole === "admin" ? "admin" : "employee";
    let auth = await requireAuth(req, rolePref);
    if (auth.error) {
      auth = await requireAuth(req);
    }
    if (auth.error) return auth.error;

    if (body.expectedUserId && body.expectedUserId !== auth.user.id) {
      return NextResponse.json(
        {
          error:
            "Active employee session mismatch detected. Please refresh the page and log in again.",
        },
        { status: 409 }
      );
    }

    const currentEmail = String(auth.user.email ?? "").trim().toLowerCase();
    if (!currentEmail) {
      return NextResponse.json(
        { error: "No registered email found on your account." },
        { status: 400 }
      );
    }

    // Block any email modification attempt from employee profile settings
    if (
      body.email !== undefined &&
      String(body.email).trim().toLowerCase() !== currentEmail
    ) {
      return NextResponse.json(
        {
          error:
            "You cannot change your registered email directly. Please ask your HR Administrator to update your email.",
        },
        { status: 403 }
      );
    }

    if (body.action === "send_profile_otp") {
      const otpCode = String(randomInt(100000, 1000000));
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 15 * 60 * 1000).toISOString();

      const emailResult = await sendProfileUpdateOtpEmail(
        currentEmail,
        auth.user.name || "Employee",
        otpCode
      );
      if (!emailResult.success) {
        return NextResponse.json(
          {
            error:
              emailResult.error ||
              "Could not send OTP to your registered email. Please contact your administrator.",
          },
          { status: 503 }
        );
      }

      await addDoc("profileChangeTokens", {
        userId: auth.user.id,
        email: currentEmail,
        code: otpCode,
        createdAt: now.toISOString(),
        expiresAt,
        used: false,
      });

      return NextResponse.json(
        {
          success: true,
          message: `A 6-digit verification code has been sent to your registered email (${currentEmail}).`,
        },
        { status: 200 }
      );
    }

    if (body.action === "verify_and_save_profile") {
      const providedCode = String(body.code ?? "").trim();
      if (!providedCode) {
        return NextResponse.json(
          { error: "Please enter the 6-digit verification OTP sent to your registered email." },
          { status: 400 }
        );
      }

      const tokens = await queryCollection<ProfileChangeTokenDoc>(
        "profileChangeTokens",
        "userId",
        auth.user.id,
        "-createdAt"
      );

      const nowMs = Date.now();
      const validToken = tokens.find(
        (t) =>
          !t.used &&
          t.email === currentEmail &&
          t.code === providedCode &&
          new Date(t.expiresAt).getTime() > nowMs
      );

      if (!validToken || !validToken.id) {
        return NextResponse.json(
          { error: "Invalid or expired OTP code. Please request a new code." },
          { status: 400 }
        );
      }

      const updates: Record<string, unknown> = {};
      if (body.name !== undefined) {
        const trimmedName = String(body.name).trim();
        if (!trimmedName) {
          return NextResponse.json({ error: "Full name cannot be empty." }, { status: 400 });
        }
        updates.name = trimmedName;
      }

      if (body.phone !== undefined) {
        const trimmedPhone = String(body.phone).trim();
        if (trimmedPhone.length > 24) {
          return NextResponse.json({ error: "Phone number is too long." }, { status: 400 });
        }
        updates.phone = trimmedPhone;
      }

      if (body.photoUrl !== undefined) {
        const normalizedPhoto = String(body.photoUrl).trim();
        if (
          normalizedPhoto &&
          (!normalizedPhoto.startsWith("data:image/") || normalizedPhoto.length > 260_000)
        ) {
          return NextResponse.json(
            { error: "Profile image must be a compact image under 250KB." },
            { status: 400 }
          );
        }
        updates.photoUrl = normalizedPhoto;
      }

      if (Object.keys(updates).length === 0) {
        return NextResponse.json({ error: "Nothing to update." }, { status: 400 });
      }

      await updateDoc("profileChangeTokens", validToken.id, { used: true });
      await updateDoc("users", auth.user.id, updates);

      const updatedUser = await getDoc<User>("users", auth.user.id);
      if (!updatedUser) {
        return NextResponse.json({ error: "User not found." }, { status: 404 });
      }
      await recordAuditLog({
        editorId: auth.user.id,
        editorName: updatedUser.name || auth.user.name || "Employee",
        employeeCode: updatedUser.employeeCode || updatedUser.empCode || "—",
        employeeName: updatedUser.name || auth.user.name || "Employee",
        date: new Date().toISOString().split("T")[0],
        field: `Profile (${Object.keys(updates).join(", ")})`,
        fromState: "OTP verified",
        toState: "updated",
        changeType: "summary",
      });
      const { password: _p, ...safeUser } = updatedUser;
      return NextResponse.json(
        {
          success: true,
          message: "Profile details verified and updated successfully.",
          user: safeUser,
        },
        { status: 200 }
      );
    }

    if (body.action === "change_password") {
      const dbUser = await getDoc<User>("users", auth.user.id);
      if (!dbUser) {
        return NextResponse.json({ error: "User not found." }, { status: 404 });
      }

      const check = validatePasswordChange({
        currentPassword: body.currentPassword,
        newPassword: body.newPassword,
        confirmPassword: body.confirmPassword,
        storedPassword: dbUser.password ?? "",
      });
      if (!check.ok) {
        return NextResponse.json({ error: check.error }, { status: check.status });
      }

      await updateDoc("users", auth.user.id, { password: check.hashedPassword });
      await recordAuditLog({
        editorId: auth.user.id,
        editorName: dbUser.name || auth.user.name || "User",
        employeeCode: dbUser.employeeCode || dbUser.empCode || "—",
        employeeName: dbUser.name || auth.user.name || "User",
        date: new Date().toISOString().split("T")[0],
        field: "Account Password",
        fromState: "verified current password",
        toState: "updated in Profile Settings",
        changeType: "summary",
      });

      const notice = await sendPasswordChangedNoticeEmail(
        currentEmail,
        dbUser.name || auth.user.name || "User"
      ).catch(() => ({ success: false }));

      return NextResponse.json(
        {
          success: true,
          emailSent: notice.success,
          message: "Your password has been updated successfully.",
        },
        { status: 200 }
      );
    }

    return NextResponse.json({ error: "Invalid action." }, { status: 400 });
  } catch (error) {
    console.error("Profile OTP error:", error);
    if (isFirestoreQuotaError(error)) {
      return NextResponse.json(
        { error: "Database quota limit reached. Please retry shortly." },
        { status: 503 }
      );
    }
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

/**
 * PATCH /api/profile
 * Explicitly blocks unauthenticated or direct un-OTP'd profile changes so every
 * profile change follows the registered-email OTP flow.
 */
export async function PATCH() {
  return NextResponse.json(
    {
      error:
        "Profile updates require OTP verification sent to your registered email.",
    },
    { status: 403 }
  );
}

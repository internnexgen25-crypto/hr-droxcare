import { randomInt } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { addDoc, getCollection, isFirestoreQuotaError, queryCollection, updateDoc } from "@/lib/localdb";
import { sendPasswordResetCodeEmail } from "@/lib/emailService";
import { hashPassword } from "@/lib/password";
import { User } from "@/lib/types";

interface ResetTokenDoc {
  id?: string;
  email: string;
  userId: string;
  code: string;
  createdAt: string;
  expiresAt: string;
  used: boolean;
}

export async function POST(req: NextRequest) {
  try {
    const { action, email, code, password } = await req.json();
    const normalizedEmail = String(email ?? "").trim().toLowerCase();

    if (!normalizedEmail) {
      return NextResponse.json({ error: "Email is required." }, { status: 400 });
    }

    const allUsers = await getCollection<User>("users");
    const matchedUser = allUsers.find(
      (u) => String(u.email ?? "").trim().toLowerCase() === normalizedEmail
    );

    if (matchedUser?.isExEmployee) {
      return NextResponse.json(
        {
          error:
            "This account belongs to an ex-employee and cannot be recovered. To rejoin, please register with a new Login ID and password.",
        },
        { status: 403 }
      );
    }

    if (action === "verify") {
      if (!matchedUser) {
        return NextResponse.json({ error: "Email not registered." }, { status: 404 });
      }

      const otpCode = String(randomInt(100000, 1000000));
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 15 * 60 * 1000).toISOString();

      const emailResult = await sendPasswordResetCodeEmail(
        normalizedEmail,
        matchedUser.name || "Employee",
        otpCode
      );

      if (!emailResult.success) {
        return NextResponse.json(
          {
            error:
              "Could not send verification email. Please contact your administrator to reset your password.",
          },
          { status: 503 }
        );
      }

      await addDoc("passwordResetTokens", {
        email: normalizedEmail,
        userId: matchedUser.id,
        code: otpCode,
        createdAt: now.toISOString(),
        expiresAt,
        used: false,
      });

      return NextResponse.json({
        success: true,
        message: "A 6-digit verification code has been sent to your email.",
      });
    }

    if (action === "reset") {
      if (!matchedUser) {
        return NextResponse.json({ error: "Email not registered." }, { status: 404 });
      }

      const providedCode = String(code ?? "").trim();
      if (!providedCode) {
        return NextResponse.json(
          { error: "Verification code is required." },
          { status: 400 }
        );
      }

      if (!password || String(password).trim().length < 6) {
        return NextResponse.json(
          { error: "Password must be at least 6 characters long." },
          { status: 400 }
        );
      }

      const tokens = await queryCollection<ResetTokenDoc>(
        "passwordResetTokens",
        "email",
        normalizedEmail,
        "-createdAt"
      );

      const now = new Date();
      const validToken = tokens.find(
        (t) =>
          !t.used &&
          t.code === providedCode &&
          new Date(t.expiresAt).getTime() > now.getTime()
      );

      if (!validToken || !validToken.id) {
        return NextResponse.json(
          { error: "Invalid or expired verification code." },
          { status: 400 }
        );
      }

      await updateDoc("passwordResetTokens", validToken.id, { used: true });
      await updateDoc("users", matchedUser.id, { password: hashPassword(String(password).trim()) });

      return NextResponse.json({
        success: true,
        message: "Password has been changed. Please log in with your new password.",
      });
    }

    return NextResponse.json({ error: "Invalid action." }, { status: 400 });
  } catch (error) {
    console.error("Forgot password error:", error);
    if (isFirestoreQuotaError(error)) {
      return NextResponse.json(
        { error: "Firestore daily/rate quota reached for this Firebase project. Wait for quota reset or upgrade the Firebase plan." },
        { status: 503 }
      );
    }
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

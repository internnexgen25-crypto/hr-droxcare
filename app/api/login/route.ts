import { NextRequest, NextResponse } from "next/server";
import { getCollection, isFirestoreQuotaError, updateDoc } from "@/lib/localdb";
import { User } from "@/lib/types";
import { hashPassword, verifyPassword } from "@/lib/password";
import { setSessionCookie } from "@/lib/authServer";
import { verifyCaptchaChallenge } from "@/lib/captchaUtils";

export async function POST(req: NextRequest) {
  try {
    const { email, password, captchaToken, captchaAnswer } = await req.json();
    const normalizedEmail = String(email ?? "").trim().toLowerCase();
    const normalizedPassword = String(password ?? "").trim();

    if (!normalizedEmail || !normalizedPassword) {
      return NextResponse.json(
        { error: "Email and password are required." },
        { status: 400 }
      );
    }

    if (!verifyCaptchaChallenge(captchaToken, captchaAnswer)) {
      return NextResponse.json(
        { error: "Invalid or expired CAPTCHA code. Please enter the characters shown in the image.", captchaError: true },
        { status: 400 }
      );
    }

    const allUsers = await getCollection<Omit<User, "id">>("users");
    if (allUsers.length === 0) {
      return NextResponse.json(
        { error: "No account exists on this server yet. Please sign up first." },
        { status: 401 }
      );
    }

    const matchedUser = allUsers.find(
      (u) => String(u.email ?? "").trim().toLowerCase() === normalizedEmail
    );

    if (!matchedUser) {
      // Only check deletedAccounts when no active user exists for this email
      try {
        const deleted = await getCollection<{ email: string }>("deletedAccounts");
        if (deleted.some((d) => String(d.email ?? "").trim().toLowerCase() === normalizedEmail)) {
          return NextResponse.json(
            { error: "Your account has been deleted. Please contact your administrator." },
            { status: 403 }
          );
        }
      } catch {
        // Non-fatal fallback: do not turn a deletedAccounts lookup issue into a 500
      }

      return NextResponse.json(
        { error: "Invalid email or password." },
        { status: 401 }
      );
    }

    if (matchedUser.isExEmployee) {
      return NextResponse.json(
        {
          error:
            "This account belongs to an ex-employee and has been deactivated. To rejoin, please register with a new Login ID and password.",
        },
        { status: 403 }
      );
    }

    if (matchedUser.offerSigned === false) {
      return NextResponse.json(
        {
          error:
            "Please approve and digitally sign your Offer Letter first via your Offer Letter email or on the Create Account (/signup) page. Once done, your login Email & Password will be emailed automatically.",
        },
        { status: 403 }
      );
    }

    const pwdCheck = verifyPassword(normalizedPassword, String(matchedUser.password ?? ""));

    if (!pwdCheck.valid) {
      return NextResponse.json(
        { error: "Invalid email or password." },
        { status: 401 }
      );
    }

    if (pwdCheck.needsRehash && matchedUser.id) {
      try {
        await updateDoc("users", matchedUser.id, { password: hashPassword(normalizedPassword) });
      } catch (rehashErr) {
        console.warn("Non-fatal password rehash failure:", rehashErr);
      }
    }

    const { password: _p, ...safeUser } = matchedUser as User;

    const response = NextResponse.json({ user: safeUser }, { status: 200 });
    setSessionCookie(response, safeUser);

    return response;
  } catch (error) {
    console.error("Login error:", error);
    if (isFirestoreQuotaError(error)) {
      return NextResponse.json(
        { error: "Firestore daily/rate quota reached for this Firebase project. Wait for quota reset or upgrade the Firebase plan." },
        { status: 503 }
      );
    }
    return NextResponse.json(
      { error: "Internal server error." },
      { status: 500 }
    );
  }
}

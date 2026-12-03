import { NextResponse } from "next/server";
import { createCaptchaChallenge } from "@/lib/captchaUtils";

export const dynamic = "force-dynamic";

/** GET /api/auth/captcha — issue a distorted image CAPTCHA and signed verification token */
export async function GET() {
  const challenge = createCaptchaChallenge();
  return NextResponse.json(
    {
      imageUrl: challenge.imageUrl,
      token: challenge.token,
      expiresAt: challenge.expiresAt,
    },
    { status: 200 }
  );
}

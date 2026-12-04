import { NextRequest, NextResponse } from "next/server";
import { getCollection } from "@/lib/localdb";
import { normalizeVerificationCode } from "@/lib/digitalSignature";
import type { OfferLetterRecord, User } from "@/lib/types";

export const dynamic = "force-dynamic";

// GET /api/offers/lookup?query=<emailOrVerificationCode>
// Allows a new hire on /signup to find their HR-issued Offer Letter to sign & activate login.
export async function GET(req: NextRequest) {
  try {
    const rawQuery = String(new URL(req.url).searchParams.get("query") ?? "").trim();
    if (!rawQuery) {
      return NextResponse.json(
        { error: "Please enter your email address or Offer verification code." },
        { status: 400 }
      );
    }

    const emailKey = rawQuery.toLowerCase();
    const codeKey = normalizeVerificationCode(rawQuery);

    const offers = await getCollection<OfferLetterRecord>("offerLetters");
    const matches = offers.filter((o) => {
      if (o.status === "revoked") return false;
      const oEmail = String(o.employeeEmail ?? "").trim().toLowerCase();
      const oCode = normalizeVerificationCode(o.verificationCode ?? "");
      return (Boolean(oEmail) && oEmail === emailKey) || (Boolean(oCode) && oCode === codeKey);
    });

    if (matches.length > 0) {
      // Prefer newest pending offer, else newest signed offer
      const sorted = [...matches].sort((a, b) => {
        if (a.status !== b.status) {
          if (a.status === "pending_signature") return -1;
          if (b.status === "pending_signature") return 1;
        }
        return String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? ""));
      });

      const { pendingPasswordEnc: _enc, ...safeOffer } = sorted[0];
      return NextResponse.json({ found: true, offer: safeOffer }, { status: 200 });
    }

    // Check if they are already an active employee who does not need an Offer Letter
    const users = await getCollection<User>("users");
    const matchedUser = users.find(
      (u) => !u.isExEmployee && String(u.email ?? "").trim().toLowerCase() === emailKey
    );

    if (matchedUser && matchedUser.offerSigned !== false) {
      return NextResponse.json(
        {
          found: false,
          noOfferNeeded: true,
          message:
            "This email belongs to an existing active employee — no Offer Letter is needed. You can sign in directly on the Login page.",
        },
        { status: 200 }
      );
    }

    return NextResponse.json(
      {
        found: false,
        error:
          "No Offer Letter found for that email or verification code. If you are an existing employee, choose 'Existing Employee (Offer Letter not needed)'.",
      },
      { status: 404 }
    );
  } catch (error) {
    console.error("GET /api/offers/lookup error:", error);
    return NextResponse.json({ error: "Failed to look up offer letter." }, { status: 500 });
  }
}

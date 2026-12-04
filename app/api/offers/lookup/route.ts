import { NextRequest, NextResponse } from "next/server";
import { getCollection } from "@/lib/localdb";
import { normalizeVerificationCode } from "@/lib/digitalSignature";
import { purgeExpiredOffers } from "@/lib/offerLetterService";
import { getRemainingWorkingDaysInfo, isOfferExpired } from "@/lib/offerValidity";
import type { OfferLetterRecord } from "@/lib/types";

export const dynamic = "force-dynamic";

// GET /api/offers/lookup?query=<temporaryEmployeeIdOrEmailOrCode>
// Allows a new hire on /onboarding (or /signup) to look up their Offer Letter by Temporary Employee ID.
export async function GET(req: NextRequest) {
  try {
    const rawQuery = String(new URL(req.url).searchParams.get("query") ?? "").trim();
    if (!rawQuery) {
      return NextResponse.json(
        { error: "Please enter your Temporary Employee ID (e.g. TMP-2026-001)." },
        { status: 400 }
      );
    }

    // Automatically purge any unsigned offers older than 5 working days
    const purged = await purgeExpiredOffers();

    const upperKey = rawQuery.toUpperCase();
    const emailKey = rawQuery.toLowerCase();
    const codeKey = normalizeVerificationCode(rawQuery);

    if (purged.deletedTempIds.some((t) => t.toUpperCase() === upperKey)) {
      return NextResponse.json(
        {
          found: false,
          expired: true,
          error:
            "This Temporary Employee ID has expired (offer not signed within 5 working days) and was automatically deleted. Please contact HR for a new offer.",
        },
        { status: 410 }
      );
    }

    const offers = await getCollection<OfferLetterRecord>("offerLetters", undefined, true);
    const matches = offers.filter((o) => {
      if (o.status === "revoked" || isOfferExpired(o)) return false;
      const oTempId = String(o.temporaryEmployeeId ?? "").trim().toUpperCase();
      const oEmpCode = String(o.employeeCode ?? "").trim().toUpperCase();
      const oEmail = String(o.employeeEmail ?? "").trim().toLowerCase();
      const oCode = normalizeVerificationCode(o.verificationCode ?? "");
      return (
        (Boolean(oTempId) && oTempId === upperKey) ||
        (Boolean(oCode) && oCode === codeKey) ||
        (Boolean(oEmpCode) && oEmpCode === upperKey) ||
        (Boolean(oEmail) && oEmail === emailKey)
      );
    });

    if (matches.length > 0) {
      const sorted = [...matches].sort((a, b) => {
        if (a.status !== b.status) {
          if (a.status === "pending_signature") return -1;
          if (b.status === "pending_signature") return 1;
        }
        return String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? ""));
      });

      const { pendingPasswordEnc: _enc, ...safeOffer } = sorted[0];
      return NextResponse.json(
        {
          found: true,
          offer: safeOffer,
          validity: getRemainingWorkingDaysInfo(safeOffer),
        },
        { status: 200 }
      );
    }

    return NextResponse.json(
      {
        found: false,
        error:
          "No active Offer Letter found for that Temporary Employee ID. Unclaimed offers automatically expire and are deleted after 5 working days.",
      },
      { status: 404 }
    );
  } catch (error) {
    console.error("GET /api/offers/lookup error:", error);
    return NextResponse.json({ error: "Failed to look up onboarding offer." }, { status: 500 });
  }
}

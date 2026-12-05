import { NextRequest, NextResponse } from "next/server";
import { getCollection, updateDoc } from "@/lib/localdb";
import { isValidSignatureDataUrl } from "@/lib/digitalSignature";
import { purgeExpiredOffers } from "@/lib/offerLetterService";
import { getRemainingWorkingDaysInfo, isOfferExpired } from "@/lib/offerValidity";
import { recordAuditLog } from "@/lib/auditLogger";
import type { OfferLetterRecord } from "@/lib/types";

export const dynamic = "force-dynamic";

function sanitizeOfferForClient(offer: OfferLetterRecord): OfferLetterRecord {
  const { pendingPasswordEnc: _enc, ...rest } = offer;
  return rest;
}

export async function GET(req: NextRequest) {
  try {
    const token = new URL(req.url).searchParams.get("token")?.trim();
    if (!token) {
      return NextResponse.json({ error: "Offer token is required." }, { status: 400 });
    }

    await purgeExpiredOffers();

    const offers = await getCollection<OfferLetterRecord>("offerLetters", undefined, true);
    const offer = offers.find((o) => o.signToken === token);
    if (!offer) {
      return NextResponse.json(
        {
          error:
            "Offer letter link is invalid, expired (past 5 working days), or already removed. Please contact HR.",
        },
        { status: 404 }
      );
    }

    return NextResponse.json(
      {
        offer: sanitizeOfferForClient(offer),
        validity: getRemainingWorkingDaysInfo(offer),
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("GET /api/offers/sign error:", error);
    return NextResponse.json({ error: "Failed to load offer letter." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      token?: string;
      signedName?: string;
      candidateAddress?: string;
      phone?: string;
      signatureDataUrl?: string;
      approved?: boolean;
    };

    const token = String(body.token ?? "").trim();
    const signedName = String(body.signedName ?? "").trim();
    const candidateAddress = String(body.candidateAddress ?? "").trim();
    const signatureDataUrl = String(body.signatureDataUrl ?? "").trim();

    if (!token) {
      return NextResponse.json({ error: "Offer token is required." }, { status: 400 });
    }
    if (!body.approved) {
      return NextResponse.json(
        { error: "Please confirm acceptance of the Offer Letter & Company Rules before signing." },
        { status: 400 }
      );
    }
    if (!signedName) {
      return NextResponse.json({ error: "Please enter your full name." }, { status: 400 });
    }
    if (!isValidSignatureDataUrl(signatureDataUrl)) {
      return NextResponse.json(
        { error: "Please draw or generate a valid digital signature image." },
        { status: 400 }
      );
    }

    const offers = await getCollection<OfferLetterRecord>("offerLetters", undefined, true);
    const offer = offers.find((o) => o.signToken === token);
    if (!offer || !offer.id) {
      return NextResponse.json(
        { error: "Offer letter not found or already deleted after 5 working days expiry." },
        { status: 404 }
      );
    }
    if (offer.status === "signed" && offer.userId) {
      return NextResponse.json(
        {
          error: "This offer letter is already signed, approved, and active in the Employee Portal.",
          offer: sanitizeOfferForClient(offer),
        },
        { status: 409 }
      );
    }
    if (offer.status === "candidate_accepted" || Boolean(offer.employeeSignedAt)) {
      return NextResponse.json(
        {
          error:
            "Your signature is already submitted and is awaiting final approval by Krunal Mistry.",
          offer: sanitizeOfferForClient(offer),
        },
        { status: 409 }
      );
    }
    if (offer.status === "revoked") {
      return NextResponse.json(
        { error: "This offer letter has been revoked by HR." },
        { status: 403 }
      );
    }
    if (isOfferExpired(offer)) {
      await purgeExpiredOffers();
      return NextResponse.json(
        {
          error:
            "This Offer Letter has expired (5 working days limit passed) and has been automatically deleted. Please contact HR.",
        },
        { status: 410 }
      );
    }

    const nowIso = new Date().toISOString();

    // Candidate acceptance stays in `candidate_accepted` stage until Krunal clicks Approve in Admin Panel!
    // Permanent Employee Portal user row is created ONLY upon Admin approval.
    const updates: Partial<OfferLetterRecord> = {
      ...(candidateAddress ? { candidateAddress } : {}),
      status: "candidate_accepted",
      adminFinalApproved: false,
      employeeSignatureName: signedName,
      employeeSignatureDataUrl: signatureDataUrl,
      employeeSignedAt: nowIso,
      updatedAt: nowIso,
    };

    await updateDoc("offerLetters", offer.id, updates as Record<string, unknown>);

    const updatedOffer: OfferLetterRecord = {
      ...offer,
      ...updates,
    };

    await recordAuditLog({
      editorId: offer.temporaryEmployeeId || offer.id,
      editorName: signedName,
      employeeCode: offer.temporaryEmployeeId || "—",
      employeeName: offer.employeeName,
      date: nowIso.slice(0, 10),
      field: "Candidate Signed Offer (Awaiting Admin Approval)",
      fromState: "pending_signature",
      toState: `candidate_accepted (${offer.temporaryEmployeeId || offer.refNumber})`,
      changeType: "summary",
    }).catch(() => {});

    return NextResponse.json(
      {
        success: true,
        awaitingAdminApproval: true,
        offer: sanitizeOfferForClient(updatedOffer),
        validity: getRemainingWorkingDaysInfo(updatedOffer),
        message:
          "Your signed Offer Letter has been submitted! Once Krunal Mistry approves it in the Admin Panel, you will be added to the Employee Portal.",
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("POST /api/offers/sign error:", error);
    return NextResponse.json({ error: "Failed to submit offer acceptance." }, { status: 500 });
  }
}

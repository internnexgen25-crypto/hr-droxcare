import { NextRequest, NextResponse } from "next/server";
import { getCollection, updateDoc } from "@/lib/localdb";
import { isValidSignatureDataUrl } from "@/lib/digitalSignature";
import { createOfferLetterPdfBytes } from "@/lib/hrLettersPdf";
import { sendSignedOfferConfirmationEmail } from "@/lib/emailService";
import { buildOfferUrls } from "@/lib/offerLetterService";
import { recordAuditLog } from "@/lib/auditLogger";
import type { OfferLetterRecord } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const token = new URL(req.url).searchParams.get("token")?.trim();
    if (!token) {
      return NextResponse.json({ error: "Offer token is required." }, { status: 400 });
    }

    const offers = await getCollection<OfferLetterRecord>("offerLetters");
    const offer = offers.find((o) => o.signToken === token);
    if (!offer) {
      return NextResponse.json({ error: "Offer letter link is invalid or expired." }, { status: 404 });
    }

    return NextResponse.json({ offer }, { status: 200 });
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
      signatureDataUrl?: string;
      approved?: boolean;
    };

    const token = String(body.token ?? "").trim();
    const signedName = String(body.signedName ?? "").trim();
    const signatureDataUrl = String(body.signatureDataUrl ?? "").trim();

    if (!token) {
      return NextResponse.json({ error: "Offer token is required." }, { status: 400 });
    }
    if (!body.approved) {
      return NextResponse.json(
        { error: "Please check the approval confirmation box before signing." },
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

    const offers = await getCollection<OfferLetterRecord>("offerLetters");
    const offer = offers.find((o) => o.signToken === token);
    if (!offer || !offer.id) {
      return NextResponse.json({ error: "Offer letter not found." }, { status: 404 });
    }
    if (offer.status === "signed" && offer.employeeSignedAt) {
      return NextResponse.json(
        { error: "This offer letter has already been approved and signed.", offer },
        { status: 409 }
      );
    }
    if (offer.status === "revoked") {
      return NextResponse.json(
        { error: "This offer letter has been revoked by HR." },
        { status: 403 }
      );
    }

    const nowIso = new Date().toISOString();
    const updatedOffer: OfferLetterRecord = {
      ...offer,
      status: "signed",
      employeeSignatureName: signedName,
      employeeSignatureDataUrl: signatureDataUrl,
      employeeSignedAt: nowIso,
      updatedAt: nowIso,
    };

    await updateDoc("offerLetters", offer.id, {
      status: "signed",
      employeeSignatureName: signedName,
      employeeSignatureDataUrl: signatureDataUrl,
      employeeSignedAt: nowIso,
      updatedAt: nowIso,
    });

    const pdfBytes = await createOfferLetterPdfBytes(updatedOffer);
    const { verifyUrl } = buildOfferUrls(updatedOffer.signToken, updatedOffer.verificationCode);

    const emailRes = await sendSignedOfferConfirmationEmail({
      employeeName: updatedOffer.employeeName,
      employeeEmail: updatedOffer.employeeEmail,
      designation: updatedOffer.designation,
      signedAt: nowIso,
      verificationCode: updatedOffer.verificationCode,
      verifyUrl,
      pdfBytes,
    }).catch(() => ({ success: false }));

    await recordAuditLog({
      editorId: updatedOffer.userId,
      editorName: signedName,
      employeeCode: updatedOffer.employeeCode || "—",
      employeeName: updatedOffer.employeeName,
      date: nowIso.slice(0, 10),
      field: "Offer Letter Approved & Signed",
      fromState: "pending_signature",
      toState: `signed (${updatedOffer.verificationCode})`,
      changeType: "summary",
    });

    return NextResponse.json(
      {
        success: true,
        offer: updatedOffer,
        emailSent: emailRes.success,
        message: "Offer letter approved and digitally signed! Confirmation email sent.",
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("POST /api/offers/sign error:", error);
    return NextResponse.json({ error: "Failed to sign offer letter." }, { status: 500 });
  }
}

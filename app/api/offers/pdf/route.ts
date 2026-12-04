import { NextRequest, NextResponse } from "next/server";
import { getCollection, getDoc } from "@/lib/localdb";
import { requireAuth } from "@/lib/authServer";
import { createOfferLetterPdfBytes } from "@/lib/hrLettersPdf";
import { purgeExpiredOffers } from "@/lib/offerLetterService";
import { isOfferExpired } from "@/lib/offerValidity";
import type { OfferLetterRecord } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const offerId = searchParams.get("offerId")?.trim();
    const token = searchParams.get("token")?.trim();
    const download = searchParams.get("download") === "1";

    let offer: OfferLetterRecord | null = null;
    if (token) {
      const offers = await getCollection<OfferLetterRecord>("offerLetters", undefined, true);
      offer = offers.find((o) => o.signToken === token) ?? null;
    } else if (offerId) {
      const auth = await requireAuth(req);
      if (auth.error) return auth.error;
      offer = await getDoc<OfferLetterRecord>("offerLetters", offerId, true);
      if (offer && auth.user.role !== "admin" && offer.userId !== auth.user.id) {
        return NextResponse.json({ error: "Forbidden." }, { status: 403 });
      }
    } else {
      return NextResponse.json({ error: "offerId or token is required." }, { status: 400 });
    }

    if (!offer) {
      return NextResponse.json({ error: "Offer letter not found." }, { status: 404 });
    }
    if (isOfferExpired(offer)) {
      await purgeExpiredOffers();
      return NextResponse.json(
        { error: "Offer letter expired after 5 working days and was deleted." },
        { status: 410 }
      );
    }

    const pdfBytes = await createOfferLetterPdfBytes(offer);
    const safeName = (offer.employeeName || "Employee").replace(/[^a-z0-9_-]+/gi, "_");
    const filename = `Offer_Letter_${safeName}.pdf`;

    return new NextResponse(Buffer.from(pdfBytes), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("GET /api/offers/pdf error:", error);
    return NextResponse.json({ error: "Failed to generate Offer Letter PDF." }, { status: 500 });
  }
}

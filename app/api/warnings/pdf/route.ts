import { NextRequest, NextResponse } from "next/server";
import { getDoc } from "@/lib/localdb";
import { requireAuth } from "@/lib/authServer";
import { createWarningLetterPdfBytes } from "@/lib/hrLettersPdf";
import type { WarningLetterRecord } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;

    const { searchParams } = new URL(req.url);
    const warningId = searchParams.get("warningId")?.trim();
    const download = searchParams.get("download") === "1";

    if (!warningId) {
      return NextResponse.json({ error: "warningId is required." }, { status: 400 });
    }

    const warning = await getDoc<WarningLetterRecord>("warningLetters", warningId);
    if (!warning) {
      return NextResponse.json({ error: "Warning letter not found." }, { status: 404 });
    }
    if (auth.user.role !== "admin" && warning.userId !== auth.user.id) {
      return NextResponse.json({ error: "Forbidden." }, { status: 403 });
    }

    const pdfBytes = await createWarningLetterPdfBytes(warning);
    const safeName = (warning.employeeName || "Employee").replace(/[^a-z0-9_-]+/gi, "_");
    const filename = `Warning_Letter_${safeName}.pdf`;

    return new NextResponse(Buffer.from(pdfBytes), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("GET /api/warnings/pdf error:", error);
    return NextResponse.json({ error: "Failed to generate Warning Letter PDF." }, { status: 500 });
  }
}

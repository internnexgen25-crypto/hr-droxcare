import { NextRequest, NextResponse } from "next/server";
import { getDoc } from "@/lib/localdb";
import { requireAuth } from "@/lib/authServer";
import type { EmployeeDocumentRecord } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> | { id: string } }
) {
  try {
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;

    const { id } = await Promise.resolve(context.params);
    if (!id) {
      return NextResponse.json({ error: "Document ID is required." }, { status: 400 });
    }

    const doc = await getDoc<EmployeeDocumentRecord>("employeeDocuments", id);
    if (!doc || !doc.dataUrl) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }

    if (auth.user.role !== "admin" && doc.userId !== auth.user.id) {
      return NextResponse.json({ error: "Forbidden." }, { status: 403 });
    }

    const b64Index = doc.dataUrl.indexOf("base64,");
    if (b64Index === -1) {
      return NextResponse.json({ error: "Corrupt document payload." }, { status: 500 });
    }

    const bytes = Buffer.from(doc.dataUrl.slice(b64Index + 7), "base64");
    const download = new URL(req.url).searchParams.get("download") === "1";
    const safeFilename = (doc.fileName || "document").replace(/[^a-z0-9._-]+/gi, "_");

    return new NextResponse(bytes, {
      status: 200,
      headers: {
        "Content-Type": doc.mimeType || "application/octet-stream",
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${safeFilename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("GET /api/documents/[id] error:", error);
    return NextResponse.json({ error: "Failed to serve document." }, { status: 500 });
  }
}

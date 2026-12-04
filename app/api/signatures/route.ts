import { NextRequest, NextResponse } from "next/server";
import { getDoc, updateDoc } from "@/lib/localdb";
import { requireAdmin, requireAuth } from "@/lib/authServer";
import { generateVerificationCode, isValidSignatureDataUrl } from "@/lib/digitalSignature";
import { recordAuditLog } from "@/lib/auditLogger";
import type { DigitalSignatureConfig } from "@/lib/types";

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;
    const sig = await getDoc<DigitalSignatureConfig>("hrSignatures", "default");
    return NextResponse.json({ signature: sig }, { status: 200 });
  } catch (error) {
    console.error("GET /api/signatures error:", error);
    return NextResponse.json({ error: "Failed to load digital signature." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;

    const body = (await req.json()) as {
      signatoryName?: string;
      signatoryTitle?: string;
      signatureDataUrl?: string;
    };

    const signatoryName = String(body.signatoryName ?? "").trim();
    const signatoryTitle = String(body.signatoryTitle ?? "").trim() || "Authorized HR Signatory";
    const signatureDataUrl = String(body.signatureDataUrl ?? "").trim();

    if (!signatoryName) {
      return NextResponse.json({ error: "Signatory Name is required." }, { status: 400 });
    }
    if (!isValidSignatureDataUrl(signatureDataUrl)) {
      return NextResponse.json(
        { error: "Please draw or upload a valid PNG/JPG signature image (under 250KB)." },
        { status: 400 }
      );
    }

    const existing = await getDoc<DigitalSignatureConfig>("hrSignatures", "default");
    const signatureId = generateVerificationCode("SIG", `${signatoryName}:${auth.user.id}`);
    const nowIso = new Date().toISOString();

    const payload: DigitalSignatureConfig = {
      signatureId,
      signatoryName,
      signatoryTitle,
      signatureDataUrl,
      updatedAt: nowIso,
      updatedBy: auth.user.name || auth.user.email || "Administrator",
    };

    await updateDoc("hrSignatures", "default", payload as unknown as Record<string, unknown>);

    await recordAuditLog({
      editorId: auth.user.id,
      editorName: auth.user.name || "Administrator",
      employeeCode: "ADMIN",
      employeeName: signatoryName,
      date: nowIso.slice(0, 10),
      field: "Official Digital Signature",
      fromState: existing?.signatureId || "none",
      toState: signatureId,
      changeType: "summary",
    });

    return NextResponse.json(
      {
        success: true,
        signature: { id: "default", ...payload },
        message: `Official Digital Signature saved (Certificate ID: ${signatureId}).`,
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("POST /api/signatures error:", error);
    return NextResponse.json({ error: "Failed to save digital signature." }, { status: 500 });
  }
}

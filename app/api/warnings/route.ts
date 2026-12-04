import { NextRequest, NextResponse } from "next/server";
import { addDoc, getCollection, getDoc } from "@/lib/localdb";
import { requireAdmin, requireAuth } from "@/lib/authServer";
import { computeDocumentSealHash, generateVerificationCode } from "@/lib/digitalSignature";
import { createWarningLetterPdfBytes } from "@/lib/hrLettersPdf";
import { sendWarningLetterEmail } from "@/lib/emailService";
import { recordAuditLog } from "@/lib/auditLogger";
import type { DigitalSignatureConfig, User, WarningLetterRecord, WarningLevel } from "@/lib/types";

export const dynamic = "force-dynamic";

const ALLOWED_WARNING_LEVELS: WarningLevel[] = [
  "Verbal Warning Record",
  "First Written Warning",
  "Second Written Warning",
  "Final Written Warning",
  "Show-Cause Notice",
];

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;

    const userIdParam = new URL(req.url).searchParams.get("userId");
    const warnings = await getCollection<WarningLetterRecord>("warningLetters", "-issuedAt");

    const filtered =
      auth.user.role === "admin"
        ? userIdParam
          ? warnings.filter((w) => w.userId === userIdParam)
          : warnings
        : warnings.filter((w) => w.userId === auth.user.id);

    return NextResponse.json({ warnings: filtered }, { status: 200 });
  } catch (error) {
    console.error("GET /api/warnings error:", error);
    return NextResponse.json({ error: "Failed to load warning letters." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;

    const body = (await req.json()) as {
      userId?: string;
      warningLevel?: WarningLevel;
      subject?: string;
      incidentDate?: string;
      reason?: string;
      correctiveAction?: string;
      deadlineDate?: string;
    };

    const userId = String(body.userId ?? "").trim();
    const subject = String(body.subject ?? "").trim();
    const reason = String(body.reason ?? "").trim();
    const incidentDate =
      String(body.incidentDate ?? "").trim() || new Date().toISOString().slice(0, 10);
    const correctiveAction = String(body.correctiveAction ?? "").trim();
    const deadlineDate = String(body.deadlineDate ?? "").trim();
    const warningLevel: WarningLevel = ALLOWED_WARNING_LEVELS.includes(
      body.warningLevel as WarningLevel
    )
      ? (body.warningLevel as WarningLevel)
      : "First Written Warning";

    if (!userId) {
      return NextResponse.json({ error: "userId is required." }, { status: 400 });
    }
    if (!subject) {
      return NextResponse.json({ error: "Warning subject is required." }, { status: 400 });
    }
    if (!reason) {
      return NextResponse.json({ error: "Warning reason / details are required." }, { status: 400 });
    }

    const targetUser = await getDoc<User>("users", userId);
    if (!targetUser) {
      return NextResponse.json({ error: "Employee not found." }, { status: 404 });
    }

    const sigConfig = await getDoc<DigitalSignatureConfig>("hrSignatures", "default").catch(
      () => null
    );

    const nowIso = new Date().toISOString();
    const verificationCode = generateVerificationCode("WRN", `${targetUser.id}:${subject}`);
    const empCode = targetUser.employeeCode || targetUser.empCode || "—";

    const sealHash = computeDocumentSealHash({
      type: "WARNING_LETTER",
      verificationCode,
      userId: targetUser.id,
      warningLevel,
      subject,
      incidentDate,
      adminSignatureCode: sigConfig?.signatureId || "",
    });

    const record: WarningLetterRecord = {
      userId: targetUser.id,
      employeeName: targetUser.name,
      employeeEmail: targetUser.email,
      employeeCode: empCode,
      designation: targetUser.designation || "Employee",
      department: targetUser.department || "General",
      warningLevel,
      subject,
      incidentDate,
      reason,
      correctiveAction,
      deadlineDate,
      verificationCode,
      sealHash,
      adminSignatoryName: sigConfig?.signatoryName || auth.user.name || "HR Administrator",
      adminSignatoryTitle: sigConfig?.signatoryTitle || "Authorized HR Signatory",
      adminSignatureUrl: sigConfig?.signatureDataUrl || "",
      adminSignatureCode: sigConfig?.signatureId || "",
      issuedBy: auth.user.name || "HR Administration",
      issuedAt: nowIso,
      acknowledgedByEmployee: false,
    };

    const pdfBytes = await createWarningLetterPdfBytes(record);
    const baseUrl = (process.env.NEXT_PUBLIC_BASE_URL || "https://hrdroxcare.vercel.app").replace(
      /\/$/,
      ""
    );
    const verifyUrl = `${baseUrl}/verify?code=${encodeURIComponent(verificationCode)}`;

    const mailRes = await sendWarningLetterEmail({
      employeeName: targetUser.name,
      employeeEmail: targetUser.email,
      warningLevel,
      subject,
      incidentDate,
      reason,
      correctiveAction,
      deadlineDate,
      verificationCode,
      verifyUrl,
      issuedBy: record.adminSignatoryName,
      issuerEmail: auth.user.email,
      pdfBytes,
    });

    const persisted: WarningLetterRecord = {
      ...record,
      emailSent: mailRes.success,
      emailError: mailRes.error || "",
    };

    const id = await addDoc("warningLetters", persisted as unknown as Record<string, unknown>);
    await recordAuditLog({
      editorId: auth.user.id,
      editorName: auth.user.name || "Administrator",
      employeeCode: empCode,
      employeeName: targetUser.name,
      date: nowIso.slice(0, 10),
      field: warningLevel,
      fromState: "issued",
      toState: `${subject} (${verificationCode})`,
      changeType: "summary",
    });

    return NextResponse.json(
      {
        success: true,
        warning: { ...persisted, id },
        emailSent: mailRes.success,
        emailError: mailRes.error,
        message: mailRes.success
          ? `${warningLevel} issued and emailed to ${mailRes.sentTo || targetUser.email}.`
          : `${warningLevel} issued (${verificationCode}), but email failed: ${mailRes.error || "SMTP error"}`,
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("POST /api/warnings error:", error);
    return NextResponse.json({ error: "Failed to issue warning letter." }, { status: 500 });
  }
}

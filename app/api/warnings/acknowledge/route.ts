import { NextRequest, NextResponse } from "next/server";
import { getDoc, updateDoc } from "@/lib/localdb";
import { requireAuth } from "@/lib/authServer";
import { recordAuditLog } from "@/lib/auditLogger";
import type { WarningLetterRecord } from "@/lib/types";

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuth(req, "employee");
    const fallbackAuth = auth.error ? await requireAuth(req) : auth;
    if (fallbackAuth.error) return fallbackAuth.error;
    const caller = fallbackAuth.user;

    const body = (await req.json()) as { warningId?: string };
    const warningId = String(body.warningId ?? "").trim();
    if (!warningId) {
      return NextResponse.json({ error: "warningId is required." }, { status: 400 });
    }

    const warning = await getDoc<WarningLetterRecord>("warningLetters", warningId);
    if (!warning) {
      return NextResponse.json({ error: "Warning letter not found." }, { status: 404 });
    }
    if (caller.role !== "admin" && warning.userId !== caller.id) {
      return NextResponse.json({ error: "Forbidden." }, { status: 403 });
    }

    const nowIso = new Date().toISOString();
    await updateDoc("warningLetters", warningId, {
      acknowledgedByEmployee: true,
      acknowledgedAt: nowIso,
    });

    await recordAuditLog({
      editorId: caller.id,
      editorName: caller.name || warning.employeeName,
      employeeCode: warning.employeeCode || "—",
      employeeName: warning.employeeName,
      date: nowIso.slice(0, 10),
      field: `${warning.warningLevel} Acknowledged`,
      fromState: "issued",
      toState: "acknowledged",
      changeType: "summary",
    });

    return NextResponse.json(
      {
        success: true,
        acknowledgedAt: nowIso,
        message: "Warning letter acknowledged.",
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("POST /api/warnings/acknowledge error:", error);
    return NextResponse.json({ error: "Failed to acknowledge warning letter." }, { status: 500 });
  }
}

import { NextRequest, NextResponse } from "next/server";
import { addDoc, deleteDoc, getCollection, getDoc, updateDoc } from "@/lib/localdb";
import { requireAdmin, requireAuth } from "@/lib/authServer";
import { recordAuditLog } from "@/lib/auditLogger";
import type { EmployeeDocumentRecord, EmployeeDocumentType, User } from "@/lib/types";

export const dynamic = "force-dynamic";

const MAX_DOCUMENTS_PER_EMPLOYEE = 5;

const ALLOWED_DOC_TYPES: EmployeeDocumentType[] = ["aadhaar", "pan", "bankCopy", "other"];
const DEFAULT_TITLES: Record<EmployeeDocumentType, string> = {
  aadhaar: "Aadhaar Card",
  pan: "PAN Card",
  bankCopy: "Bank Details Copy / Cancelled Cheque",
  other: "Supporting Document",
};

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;

    const userIdParam = new URL(req.url).searchParams.get("userId")?.trim();
    const docs = await getCollection<EmployeeDocumentRecord>("employeeDocuments", "-uploadedAt");

    const filtered =
      auth.user.role === "admin"
        ? userIdParam
          ? docs.filter((d) => d.userId === userIdParam)
          : docs
        : docs.filter((d) => d.userId === auth.user.id);

    const safeDocs = filtered.map(({ dataUrl: _data, ...meta }) => meta);
    return NextResponse.json(
      { documents: safeDocs, maxDocuments: MAX_DOCUMENTS_PER_EMPLOYEE },
      { status: 200 }
    );
  } catch (error) {
    console.error("GET /api/documents error:", error);
    return NextResponse.json({ error: "Failed to load employee documents." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;

    const body = (await req.json()) as {
      userId?: string;
      replaceId?: string;
      docType?: EmployeeDocumentType;
      title?: string;
      fileName?: string;
      mimeType?: string;
      fileSize?: number;
      dataUrl?: string;
    };

    const targetUserId =
      auth.user.role === "admin" && body.userId ? String(body.userId).trim() : auth.user.id;
    const docType: EmployeeDocumentType = ALLOWED_DOC_TYPES.includes(
      body.docType as EmployeeDocumentType
    )
      ? (body.docType as EmployeeDocumentType)
      : "other";

    if (auth.user.role !== "admin" && targetUserId !== auth.user.id) {
      return NextResponse.json({ error: "Forbidden." }, { status: 403 });
    }

    const dataUrl = String(body.dataUrl ?? "").trim();
    if (
      !dataUrl ||
      !/^data:(application\/pdf|image\/(png|jpeg|jpg|webp));base64,/i.test(dataUrl)
    ) {
      return NextResponse.json(
        { error: "Invalid file format. Please upload a PDF, JPG, PNG, or WEBP document." },
        { status: 400 }
      );
    }
    if (dataUrl.length > 760_000) {
      return NextResponse.json(
        { error: "Document payload exceeds limit (max ~520 KB PDF or compressed image)." },
        { status: 400 }
      );
    }

    const targetUser = await getDoc<User>("users", targetUserId);
    if (!targetUser) {
      return NextResponse.json({ error: "Employee not found." }, { status: 404 });
    }

    const existingAll = await getCollection<EmployeeDocumentRecord>("employeeDocuments");
    const existingForUser = existingAll.filter((d) => d.userId === targetUserId);
    const replaceId = String(body.replaceId ?? "").trim();
    const targetToReplace = replaceId
      ? existingForUser.find((d) => d.id === replaceId)
      : undefined;

    if (!targetToReplace && existingForUser.length >= MAX_DOCUMENTS_PER_EMPLOYEE) {
      return NextResponse.json(
        {
          error: `Maximum ${MAX_DOCUMENTS_PER_EMPLOYEE} documents allowed per employee. Delete an existing document before adding another.`,
        },
        { status: 400 }
      );
    }

    const title = String(body.title ?? "").trim() || DEFAULT_TITLES[docType];
    const fileName = String(body.fileName ?? "").trim() || `${docType}.pdf`;
    const mimeType =
      String(body.mimeType ?? "").trim() ||
      (dataUrl.startsWith("data:application/pdf") ? "application/pdf" : "image/jpeg");
    const fileSize = Math.max(1, Math.round(Number(body.fileSize) || dataUrl.length * 0.75));
    const nowIso = new Date().toISOString();

    const payload: EmployeeDocumentRecord = {
      userId: targetUserId,
      employeeName: targetUser.name,
      employeeCode: targetUser.employeeCode || targetUser.empCode || "—",
      docType,
      title,
      fileName,
      mimeType,
      fileSize,
      dataUrl,
      uploadedBy: auth.user.name || auth.user.email || "Admin",
      uploadedAt: nowIso,
    };

    let docId: string;
    if (targetToReplace?.id) {
      await updateDoc(
        "employeeDocuments",
        targetToReplace.id,
        payload as unknown as Record<string, unknown>
      );
      docId = targetToReplace.id;
    } else {
      docId = await addDoc("employeeDocuments", payload as unknown as Record<string, unknown>);
    }

    await recordAuditLog({
      editorId: auth.user.id,
      editorName: auth.user.name || "Administrator",
      employeeCode: payload.employeeCode,
      employeeName: targetUser.name,
      date: nowIso.slice(0, 10),
      field: `KYC Document (${title})`,
      fromState: targetToReplace ? "replaced" : "added",
      toState: fileName,
      changeType: "summary",
    });

    const { dataUrl: _stripped, ...safeMeta } = payload;
    return NextResponse.json(
      {
        success: true,
        document: { id: docId, ...safeMeta },
        message: `${title} stored successfully (${targetToReplace ? existingForUser.length : existingForUser.length + 1}/${MAX_DOCUMENTS_PER_EMPLOYEE}).`,
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("POST /api/documents error:", error);
    return NextResponse.json({ error: "Failed to store employee document." }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;

    const id = new URL(req.url).searchParams.get("id")?.trim();
    if (!id) {
      return NextResponse.json({ error: "Document id is required." }, { status: 400 });
    }

    const doc = await getDoc<EmployeeDocumentRecord>("employeeDocuments", id);
    if (!doc) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }

    await deleteDoc("employeeDocuments", id);
    return NextResponse.json({ success: true, message: "Document deleted." }, { status: 200 });
  } catch (error) {
    console.error("DELETE /api/documents error:", error);
    return NextResponse.json({ error: "Failed to delete document." }, { status: 500 });
  }
}

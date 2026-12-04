import { NextRequest, NextResponse } from "next/server";
import { getCollection, getDoc, updateDoc } from "@/lib/localdb";
import { requireAdmin, requireAuth } from "@/lib/authServer";
import { buildOfferUrls, createAndSendOfferLetterForUser } from "@/lib/offerLetterService";
import { createOfferLetterPdfBytes } from "@/lib/hrLettersPdf";
import { sendOfferLetterEmail } from "@/lib/emailService";
import { recordAuditLog } from "@/lib/auditLogger";
import type { DigitalSignatureConfig, OfferLetterRecord, User } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;

    const userIdParam = new URL(req.url).searchParams.get("userId");
    const offers = await getCollection<OfferLetterRecord>("offerLetters", "-createdAt");

    const filtered =
      auth.user.role === "admin"
        ? userIdParam
          ? offers.filter((o) => o.userId === userIdParam)
          : offers
        : offers.filter((o) => o.userId === auth.user.id);

    // Strip raw signature image URLs from list responses where not needed? Keep small signature URLs or strip if huge
    return NextResponse.json({ offers: filtered }, { status: 200 });
  } catch (error) {
    console.error("GET /api/offers error:", error);
    return NextResponse.json({ error: "Failed to load offer letters." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;

    const body = (await req.json()) as {
      action?: "issue" | "resend" | "admin_approve";
      userId?: string;
      offerId?: string;
    };

    if (body.action === "admin_approve" && body.offerId) {
      const offer = await getDoc<OfferLetterRecord>("offerLetters", body.offerId);
      if (!offer) {
        return NextResponse.json({ error: "Offer letter not found." }, { status: 404 });
      }
      const sigConfig = await getDoc<DigitalSignatureConfig>("hrSignatures", "default").catch(
        () => null
      );
      const nowIso = new Date().toISOString();
      const updates: Partial<OfferLetterRecord> = {
        adminApprovedBy: auth.user.name || "HR Administration",
        adminApprovedAt: nowIso,
        adminSignatoryName: sigConfig?.signatoryName || auth.user.name || "HR Administrator",
        adminSignatoryTitle: sigConfig?.signatoryTitle || "Authorized HR Signatory",
        adminSignatureUrl: sigConfig?.signatureDataUrl || offer.adminSignatureUrl || "",
        adminSignatureCode: sigConfig?.signatureId || offer.adminSignatureCode || "",
        status: offer.employeeSignedAt ? "signed" : "approved",
        updatedAt: nowIso,
      };
      await updateDoc("offerLetters", offer.id!, updates as Record<string, unknown>);
      await recordAuditLog({
        editorId: auth.user.id,
        editorName: auth.user.name || "Administrator",
        employeeCode: offer.employeeCode || "—",
        employeeName: offer.employeeName,
        date: nowIso.slice(0, 10),
        field: "Offer Letter Admin Approval",
        fromState: offer.status,
        toState: String(updates.status),
        changeType: "summary",
      });
      return NextResponse.json(
        { success: true, offer: { ...offer, ...updates }, message: "Offer letter approved & stamped with Admin digital signature." },
        { status: 200 }
      );
    }

    if (body.action === "resend" && body.offerId) {
      const offer = await getDoc<OfferLetterRecord>("offerLetters", body.offerId);
      if (!offer) {
        return NextResponse.json({ error: "Offer letter not found." }, { status: 404 });
      }
      const pdfBytes = await createOfferLetterPdfBytes(offer);
      const { signUrl, verifyUrl } = buildOfferUrls(offer.signToken, offer.verificationCode);
      const emailRes = await sendOfferLetterEmail({
        employeeName: offer.employeeName,
        employeeEmail: offer.employeeEmail,
        designation: offer.designation,
        department: offer.department,
        dateOfJoining: offer.dateOfJoining,
        grossSalary: offer.grossSalary,
        annualCtc: offer.annualCtc,
        verificationCode: offer.verificationCode,
        signUrl,
        verifyUrl,
        adminName: offer.adminSignatoryName || auth.user.name,
        adminEmail: auth.user.email,
        pdfBytes,
      });
      await updateDoc("offerLetters", offer.id!, {
        emailSent: emailRes.success,
        emailError: emailRes.error || "",
        updatedAt: new Date().toISOString(),
      });
      return NextResponse.json(
        {
          success: emailRes.success,
          emailSent: emailRes.success,
          error: emailRes.error,
          message: emailRes.success
            ? `Offer letter resent to ${emailRes.sentTo || offer.employeeEmail}.`
            : emailRes.error || "Failed to resend offer letter email.",
        },
        { status: emailRes.success ? 200 : 502 }
      );
    }

    if (!body.userId) {
      return NextResponse.json({ error: "userId is required." }, { status: 400 });
    }
    const targetUser = await getDoc<User>("users", body.userId);
    if (!targetUser) {
      return NextResponse.json({ error: "Employee not found." }, { status: 404 });
    }

    const result = await createAndSendOfferLetterForUser({
      user: targetUser,
      adminUser: auth.user,
    });
    return NextResponse.json(
      {
        success: true,
        offer: result.offer,
        emailSent: result.emailSent,
        emailError: result.emailError,
        message: result.emailSent
          ? `Offer letter issued and emailed to ${targetUser.email}.`
          : `Offer letter created (${result.offer.verificationCode}), but email failed: ${result.emailError || "SMTP error"}`,
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("POST /api/offers error:", error);
    return NextResponse.json({ error: "Failed to process offer letter." }, { status: 500 });
  }
}

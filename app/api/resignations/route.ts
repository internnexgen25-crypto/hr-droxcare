import { randomInt } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { addDoc, getCollection, getDoc, queryCollection, updateDoc } from "@/lib/localdb";
import { requireAdmin, requireAuth } from "@/lib/authServer";
import type { ResignationHistoryEntry, ResignationRequest, User } from "@/lib/types";
import {
  computeDefaultResignationTransition,
  getTodayIstDateStr,
  previousDayYmd,
} from "@/lib/resignationUtils";
import { syncScheduledResignations } from "@/lib/resignationService";
import {
  sendResignationAdminRequestEmail,
  sendResignationOtpEmail,
  sendResignationStatusEmail,
} from "@/lib/emailService";
import { recordAuditLog } from "@/lib/auditLogger";

export const dynamic = "force-dynamic";

interface ResignationOtpTokenDoc {
  id?: string;
  userId: string;
  purpose: "employee_submit" | "admin_approve";
  resignationId?: string;
  code: string;
  createdAt: string;
  expiresAt: string;
  used: boolean;
}

function resolvePortalBaseUrl(req: NextRequest): string {
  return process.env.NEXT_PUBLIC_BASE_URL?.trim() || req.nextUrl.origin;
}

/** Prefer role-matched session cookie when both cookies exist in browser */
async function resolveScopedAuth(req: NextRequest, scopeParam?: string | null) {
  if (scopeParam === "employee") {
    const emp = await requireAuth(req, "employee");
    if (!emp.error) return emp;
  } else if (scopeParam === "admin") {
    const adm = await requireAdmin(req);
    if (!adm.error) return adm;
  }
  return requireAuth(req);
}

/** GET /api/resignations — list all resignations (admin) or self (employee) */
export async function GET(req: NextRequest) {
  try {
    await syncScheduledResignations();
    const scope = req.nextUrl.searchParams.get("scope");
    const auth = await resolveScopedAuth(req, scope);
    if (auth.error) return auth.error;

    const all = await getCollection<Omit<ResignationRequest, "id">>("resignations");
    const scoped =
      auth.user.role === "admin" && scope !== "employee"
        ? all
        : all.filter((item) => item.userId === auth.user.id);

    scoped.sort((a, b) =>
      String(b.createdAt || "").localeCompare(String(a.createdAt || ""))
    );

    return NextResponse.json({ resignations: scoped }, { status: 200 });
  } catch (error) {
    console.error("GET /api/resignations error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

/** POST /api/resignations — send submit OTP, submit resignation (with OTP + typed guard), or withdraw */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      action?: "send_submit_otp" | "submit" | "withdraw";
      expectedUserId?: string;
      resignationId?: string;
      subject?: string;
      reason?: string;
      details?: string;
      requestedLastWorkingDate?: string;
      confirmText?: string;
      otpCode?: string;
      withdrawNote?: string;
    };

    const empAuth = await requireAuth(req, "employee");
    const auth = empAuth.error ? await requireAuth(req) : empAuth;
    if (auth.error) return auth.error;

    if (body.expectedUserId && body.expectedUserId !== auth.user.id) {
      return NextResponse.json(
        { error: "Active employee session mismatch detected. Please refresh and log in again." },
        { status: 409 }
      );
    }

    if (auth.user.isExEmployee) {
      return NextResponse.json(
        { error: "Ex-employee accounts cannot submit resignations." },
        { status: 403 }
      );
    }

    const action =
      body.action === "send_submit_otp"
        ? "send_submit_otp"
        : body.action === "withdraw"
        ? "withdraw"
        : "submit";
    const nowIso = new Date().toISOString();
    const todayIst = getTodayIstDateStr();

    if (action === "withdraw") {
      if (!body.resignationId) {
        return NextResponse.json({ error: "resignationId is required." }, { status: 400 });
      }
      const existing = await getDoc<ResignationRequest>("resignations", body.resignationId);
      if (!existing) {
        return NextResponse.json({ error: "Resignation request not found." }, { status: 404 });
      }
      if (existing.userId !== auth.user.id && auth.user.role !== "admin") {
        return NextResponse.json({ error: "Forbidden." }, { status: 403 });
      }
      if (existing.status !== "pending" && existing.status !== "discussion") {
        return NextResponse.json(
          { error: "Only pending or discussion-stage resignations can be withdrawn." },
          { status: 400 }
        );
      }

      const history: ResignationHistoryEntry[] = [
        ...(Array.isArray(existing.history) ? existing.history : []),
        {
          status: "withdrawn",
          note: body.withdrawNote?.trim() || "Withdrawn by employee.",
          actorName: auth.user.name,
          at: nowIso,
        },
      ];

      await updateDoc("resignations", body.resignationId, {
        status: "withdrawn",
        updatedAt: nowIso,
        history,
      });

      await recordAuditLog({
        editorId: auth.user.id,
        editorName: auth.user.name,
        employeeCode: auth.user.employeeCode || auth.user.empCode || "—",
        employeeName: auth.user.name,
        date: todayIst,
        field: "Resignation Request",
        fromState: existing.status,
        toState: "withdrawn",
        changeType: "summary",
      });

      let emailSent = false;
      if (auth.user.email) {
        const mailRes = await sendResignationStatusEmail({
          employeeName: auth.user.name,
          employeeEmail: auth.user.email,
          stage: "withdrawn",
          subject: existing.subject,
          reason: existing.reason,
          actorName: auth.user.name,
        });
        emailSent = mailRes.success;
      }

      const updated = await getDoc<ResignationRequest>("resignations", body.resignationId);
      return NextResponse.json(
        { resignation: updated, emailSent, message: "Resignation request withdrawn." },
        { status: 200 }
      );
    }

    const reason = String(body.reason ?? "").trim();
    if (!reason) {
      return NextResponse.json({ error: "Please provide a reason for resignation." }, { status: 400 });
    }

    const existingList = await getCollection<Omit<ResignationRequest, "id">>("resignations");
    const activeExisting = existingList.find(
      (r) =>
        r.userId === auth.user.id &&
        (r.status === "pending" || r.status === "discussion" || r.status === "approved")
    );
    if (activeExisting) {
      return NextResponse.json(
        { error: `You already have an active resignation request (${activeExisting.status}).` },
        { status: 409 }
      );
    }

    if (String(body.confirmText ?? "").trim().toUpperCase() !== "RESIGN") {
      return NextResponse.json(
        { error: 'Danger Zone guard: please type "RESIGN" to confirm before continuing.' },
        { status: 400 }
      );
    }

    if (action === "send_submit_otp") {
      const empEmail = String(auth.user.email ?? "").trim();
      if (!empEmail) {
        return NextResponse.json(
          { error: "No registered email found on your profile for OTP verification." },
          { status: 400 }
        );
      }

      const otpCode = String(randomInt(100000, 1000000));
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

      const emailRes = await sendResignationOtpEmail({
        recipientEmail: empEmail,
        recipientName: auth.user.name,
        otpCode,
        purpose: "employee_submit",
        employeeName: auth.user.name,
        reason,
      });

      if (!emailRes.success) {
        return NextResponse.json(
          { error: emailRes.error || "Could not send verification OTP email." },
          { status: 503 }
        );
      }

      await addDoc("resignationOtpTokens", {
        userId: auth.user.id,
        purpose: "employee_submit",
        code: otpCode,
        createdAt: nowIso,
        expiresAt,
        used: false,
      });

      return NextResponse.json(
        {
          success: true,
          sentTo: emailRes.sentTo,
          message: `6-digit verification OTP sent to ${emailRes.sentTo}.`,
        },
        { status: 200 }
      );
    }

    // Verify 6-digit OTP for submission
    const providedOtp = String(body.otpCode ?? "").trim();
    if (!providedOtp) {
      return NextResponse.json(
        { error: "Please enter the 6-digit verification OTP sent to your email." },
        { status: 400 }
      );
    }

    const tokens = await queryCollection<ResignationOtpTokenDoc>(
      "resignationOtpTokens",
      "userId",
      auth.user.id,
      "-createdAt"
    );
    const nowMs = Date.now();
    const validToken = tokens.find(
      (t) =>
        !t.used &&
        t.purpose === "employee_submit" &&
        t.code === providedOtp &&
        new Date(t.expiresAt).getTime() > nowMs
    );

    if (!validToken || !validToken.id) {
      return NextResponse.json(
        { error: "Invalid or expired OTP code. Please request a new code." },
        { status: 400 }
      );
    }

    await updateDoc("resignationOtpTokens", validToken.id, { used: true });

    const details = String(body.details ?? "").trim();
    const requestedLastWorkingDate = String(body.requestedLastWorkingDate ?? "").trim();
    const subjectLine =
      String(body.subject ?? "").trim() || `Formal Resignation — ${auth.user.name}`;

    const [adminEmailRes, empEmailRes] = await Promise.all([
      sendResignationAdminRequestEmail({
        employeeName: auth.user.name,
        employeeEmail: auth.user.email,
        employeeCode: auth.user.employeeCode || auth.user.empCode || "—",
        designation: auth.user.designation,
        department: auth.user.department,
        subject: subjectLine,
        reason,
        details,
        requestedLastWorkingDate: requestedLastWorkingDate || undefined,
        submittedOn: todayIst,
        portalUrl: resolvePortalBaseUrl(req),
      }),
      auth.user.email
        ? sendResignationStatusEmail({
            employeeName: auth.user.name,
            employeeEmail: auth.user.email,
            stage: "submitted",
            subject: subjectLine,
            reason,
            details,
            submittedOn: todayIst,
            requestedLastWorkingDate: requestedLastWorkingDate || undefined,
          })
        : Promise.resolve({ success: false, error: "Employee email missing" }),
    ]);

    const payload: Omit<ResignationRequest, "id"> = {
      userId: auth.user.id,
      userName: auth.user.name,
      userEmail: auth.user.email,
      employeeCode: auth.user.employeeCode || auth.user.empCode || "—",
      designation: auth.user.designation || "",
      department: auth.user.department || "",
      subject: subjectLine,
      reason,
      details,
      requestedLastWorkingDate: requestedLastWorkingDate || undefined,
      status: "pending",
      submittedOn: todayIst,
      createdAt: nowIso,
      updatedAt: nowIso,
      adminEmailSent: adminEmailRes.success,
      employeeCopySent: empEmailRes.success,
      history: [
        {
          status: "pending",
          note: `${subjectLine}${adminEmailRes.success ? " • Sent Successfully to HR Admin" : ""}`,
          actorName: auth.user.name,
          at: nowIso,
        },
      ],
    };

    const newId = await addDoc("resignations", payload as Record<string, unknown>);

    await recordAuditLog({
      editorId: auth.user.id,
      editorName: auth.user.name,
      employeeCode: auth.user.employeeCode || auth.user.empCode || "—",
      employeeName: auth.user.name,
      date: todayIst,
      field: "Resignation Request",
      fromState: "none",
      toState: `pending (${subjectLine} • ${reason}) [OTP Verified]`,
      changeType: "summary",
    });

    return NextResponse.json(
      {
        resignation: { id: newId, ...payload },
        adminEmailSent: adminEmailRes.success,
        employeeEmailSent: empEmailRes.success,
        message: "OTP verified and resignation sent successfully.",
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("POST /api/resignations error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

/** PATCH /api/resignations — admin sends approval OTP or updates status: discussion / approved (OTP + typed guard) / rejected */
export async function PATCH(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;

    const body = (await req.json()) as {
      resignationId?: string;
      action?: "send_approve_otp" | "discussion" | "approved" | "rejected";
      discussionCallAt?: string;
      discussionNote?: string;
      adminNote?: string;
      lastWorkingDate?: string;
      exEmployeeEffectiveDate?: string;
      confirmText?: string;
      otpCode?: string;
    };

    const resignationId = String(body.resignationId ?? "").trim();
    const action = body.action;
    if (
      !resignationId ||
      !action ||
      !["send_approve_otp", "discussion", "approved", "rejected"].includes(action)
    ) {
      return NextResponse.json(
        {
          error:
            "resignationId and valid action (send_approve_otp, discussion, approved, rejected) are required.",
        },
        { status: 400 }
      );
    }

    const existing = await getDoc<ResignationRequest>("resignations", resignationId);
    if (!existing) {
      return NextResponse.json({ error: "Resignation request not found." }, { status: 404 });
    }

    const targetUser = await getDoc<User>("users", existing.userId);
    const empName = targetUser?.name || existing.userName || "Employee";
    const empEmail = targetUser?.email || existing.userEmail || "";
    const empCode = targetUser?.employeeCode || targetUser?.empCode || existing.employeeCode || "—";
    const nowIso = new Date().toISOString();
    const todayIst = getTodayIstDateStr();

    if (action === "send_approve_otp") {
      if (String(body.confirmText ?? "").trim().toUpperCase() !== "APPROVE") {
        return NextResponse.json(
          { error: 'Danger Zone guard: please type "APPROVE" before requesting verification OTP.' },
          { status: 400 }
        );
      }

      const defaults = computeDefaultResignationTransition(new Date(), "after_next_month");
      const effectiveExDate =
        String(body.exEmployeeEffectiveDate ?? "").trim() || defaults.exEmployeeEffectiveDate;
      const lastWorking =
        String(body.lastWorkingDate ?? "").trim() ||
        (body.exEmployeeEffectiveDate ? previousDayYmd(effectiveExDate) : defaults.lastWorkingDate);

      const otpCode = String(randomInt(100000, 1000000));
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

      const emailRes = await sendResignationOtpEmail({
        recipientEmail: auth.user.email || "",
        recipientName: auth.user.name || "Admin",
        otpCode,
        purpose: "admin_approve",
        employeeName: empName,
        reason: existing.reason,
        lastWorkingDate: lastWorking,
        exEmployeeEffectiveDate: effectiveExDate,
      });

      if (!emailRes.success) {
        return NextResponse.json(
          { error: emailRes.error || "Could not send approval OTP email." },
          { status: 503 }
        );
      }

      await addDoc("resignationOtpTokens", {
        userId: auth.user.id,
        purpose: "admin_approve",
        resignationId,
        code: otpCode,
        createdAt: nowIso,
        expiresAt,
        used: false,
      });

      return NextResponse.json(
        {
          success: true,
          sentTo: emailRes.sentTo,
          message: `6-digit approval OTP sent to ${emailRes.sentTo}.`,
        },
        { status: 200 }
      );
    }

    if (action === "approved") {
      if (String(body.confirmText ?? "").trim().toUpperCase() !== "APPROVE") {
        return NextResponse.json(
          { error: 'Danger Zone guard: please type "APPROVE" to approve this resignation.' },
          { status: 400 }
        );
      }
      const providedOtp = String(body.otpCode ?? "").trim();
      if (!providedOtp) {
        return NextResponse.json(
          { error: "Please enter the 6-digit approval OTP sent to your admin email." },
          { status: 400 }
        );
      }

      const tokens = await queryCollection<ResignationOtpTokenDoc>(
        "resignationOtpTokens",
        "userId",
        auth.user.id,
        "-createdAt"
      );
      const nowMs = Date.now();
      const validToken = tokens.find(
        (t) =>
          !t.used &&
          t.purpose === "admin_approve" &&
          t.resignationId === resignationId &&
          t.code === providedOtp &&
          new Date(t.expiresAt).getTime() > nowMs
      );

      if (!validToken || !validToken.id) {
        return NextResponse.json(
          { error: "Invalid or expired approval OTP code. Please request a new code." },
          { status: 400 }
        );
      }

      await updateDoc("resignationOtpTokens", validToken.id, { used: true });
    }

    const updates: Record<string, unknown> = {
      status: action,
      reviewedBy: auth.user.name,
      reviewedAt: nowIso,
      updatedAt: nowIso,
    };

    const adminNote = String(body.adminNote ?? "").trim();
    const discussionNote = String(body.discussionNote ?? "").trim();
    const discussionCallAt = String(body.discussionCallAt ?? "").trim();
    let historyNote = "";

    if (action === "discussion") {
      updates.discussionNote =
        discussionNote || adminNote || "HR would like to discuss this with you.";
      updates.discussionCallAt = discussionCallAt;
      historyNote = [
        discussionCallAt ? `Call/Meeting: ${discussionCallAt}` : "",
        updates.discussionNote ? String(updates.discussionNote) : "",
      ]
        .filter(Boolean)
        .join(" • ");
    } else if (action === "approved") {
      const defaults = computeDefaultResignationTransition(new Date(), "after_next_month");
      const effectiveExDate =
        String(body.exEmployeeEffectiveDate ?? "").trim() || defaults.exEmployeeEffectiveDate;
      const lastWorking =
        String(body.lastWorkingDate ?? "").trim() ||
        (body.exEmployeeEffectiveDate ? previousDayYmd(effectiveExDate) : defaults.lastWorkingDate);

      updates.approvedAt = nowIso;
      updates.lastWorkingDate = lastWorking;
      updates.exEmployeeEffectiveDate = effectiveExDate;
      updates.autoMovedToExEmployee = false;
      if (adminNote) updates.adminNote = adminNote;
      historyNote = `Last working date: ${lastWorking} • Auto Ex-Employee on ${effectiveExDate}${adminNote ? ` (${adminNote})` : ""} [OTP Verified]`;
    } else {
      if (adminNote) updates.adminNote = adminNote;
      historyNote = adminNote || "Resignation declined by admin.";
    }

    const history: ResignationHistoryEntry[] = [
      ...(Array.isArray(existing.history) ? existing.history : []),
      {
        status: action,
        note: historyNote,
        actorName: auth.user.name,
        at: nowIso,
      },
    ];
    updates.history = history;

    await updateDoc("resignations", resignationId, updates);

    await recordAuditLog({
      editorId: auth.user.id,
      editorName: auth.user.name,
      employeeCode: empCode,
      employeeName: empName,
      date: todayIst,
      field: `Resignation Status (${action})`,
      fromState: existing.status,
      toState: historyNote ? `${action} — ${historyNote}` : action,
      changeType: "summary",
    });

    let emailSent = false;
    let emailError: string | undefined;
    if (empEmail) {
      const mailRes = await sendResignationStatusEmail({
        employeeName: empName,
        employeeEmail: empEmail,
        stage: action,
        subject: existing.subject,
        reason: existing.reason,
        discussionCallAt: updates.discussionCallAt as string | undefined,
        discussionNote: updates.discussionNote as string | undefined,
        adminNote: updates.adminNote as string | undefined,
        lastWorkingDate: updates.lastWorkingDate as string | undefined,
        exEmployeeEffectiveDate: updates.exEmployeeEffectiveDate as string | undefined,
        actorName: auth.user.name,
      });
      emailSent = mailRes.success;
      emailError = mailRes.error;
    }

    if (
      action === "approved" &&
      String(updates.exEmployeeEffectiveDate || "") <= todayIst
    ) {
      await syncScheduledResignations({ force: true });
    }

    const updated = await getDoc<ResignationRequest>("resignations", resignationId);
    return NextResponse.json(
      {
        resignation: updated,
        emailSent,
        emailError,
        message:
          action === "approved"
            ? "OTP verified and resignation approved."
            : `Resignation marked as ${action}.`,
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("PATCH /api/resignations error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

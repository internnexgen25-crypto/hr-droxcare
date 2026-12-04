import { NextRequest, NextResponse } from "next/server";
import { getCollection, addDoc, updateDoc } from "@/lib/localdb";
import { requireAdmin } from "@/lib/authServer";
import { sendSalaryAdjustmentEmail } from "@/lib/emailService";
import { recordAuditLog } from "@/lib/auditLogger";
import { fuzzySalaryNameMatch } from "@/lib/salaryBreakdown";
import type { User } from "@/lib/types";

interface PayslipOverrideEntry {
  basic?: number;
  hra?: number;
  other?: number;
  pt?: number;
  otherDeductions?: number;
  absentDeduction?: number;
  reimbursements?: { amount: number; reason: string }[];
}

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    const overrides = await getCollection("payslipOverrides");
    return NextResponse.json({ overrides }, { status: 200 });
  } catch (error) {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    const { recordId, employeeName, monthLabel, overrides } = (await req.json()) as {
      recordId?: string;
      employeeName?: string;
      monthLabel?: string;
      overrides?: PayslipOverrideEntry;
    };

    if (!recordId || !employeeName || !monthLabel || !overrides) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    }

    const allOverrides = await getCollection<{
      id: string;
      recordId: string;
      overrides?: PayslipOverrideEntry;
    }>("payslipOverrides");
    const existing = allOverrides.find((o) => o.recordId === recordId);
    const prevOverrides: PayslipOverrideEntry = existing?.overrides ?? {};

    if (existing) {
      await updateDoc("payslipOverrides", existing.id, { overrides });
    } else {
      await addDoc("payslipOverrides", { recordId, employeeName, monthLabel, overrides });
    }

    // Detect newly added reimbursements or payslip deductions/earnings adjustments and notify employee immediately
    const prevReimb = Array.isArray(prevOverrides.reimbursements)
      ? prevOverrides.reimbursements.map((r) => ({
          amount: Math.round(Number(r?.amount) || 0),
          reason: String(r?.reason ?? ""),
        }))
      : [];
    const nextReimb = Array.isArray(overrides.reimbursements)
      ? overrides.reimbursements.map((r) => ({
          amount: Math.round(Number(r?.amount) || 0),
          reason: String(r?.reason ?? ""),
        }))
      : [];

    const poolPrevReimb = [...prevReimb];
    const addedReimb: { amount: number; reason: string }[] = [];
    for (const item of nextReimb) {
      const idx = poolPrevReimb.findIndex(
        (p) => p.amount === item.amount && p.reason === item.reason
      );
      if (idx >= 0) {
        poolPrevReimb.splice(idx, 1);
      } else if (item.amount > 0) {
        addedReimb.push(item);
      }
    }

    const prevOtherDed = Math.round(Number(prevOverrides.otherDeductions ?? 0));
    const nextOtherDed = Math.round(Number(overrides.otherDeductions ?? 0));
    const otherDedDelta = nextOtherDed - prevOtherDed;

    const prevAbsentDed = Math.round(Number(prevOverrides.absentDeduction ?? 0));
    const nextAbsentDed = Math.round(Number(overrides.absentDeduction ?? 0));
    const absentDedDelta = nextAbsentDed - prevAbsentDed;

    const prevGross =
      Math.round(Number(prevOverrides.basic ?? 0)) +
      Math.round(Number(prevOverrides.hra ?? 0)) +
      Math.round(Number(prevOverrides.other ?? 0));
    const nextGross =
      Math.round(Number(overrides.basic ?? 0)) +
      Math.round(Number(overrides.hra ?? 0)) +
      Math.round(Number(overrides.other ?? 0));

    let emailSent = false;
    let emailRecipient: string | undefined;
    let emailError: string | undefined;

    const shouldLookupUser =
      addedReimb.length > 0 ||
      otherDedDelta > 0 ||
      absentDedDelta > 0 ||
      (Boolean(existing) && prevGross > 0 && nextGross !== prevGross);

    if (shouldLookupUser) {
      const users = await getCollection<User>("users");
      const idFromRecord = recordId.includes("__") ? recordId.split("__")[1] : "";
      const matchedUser =
        users.find((u) => idFromRecord && u.id === idFromRecord) ||
        users.find((u) => fuzzySalaryNameMatch(u.name ?? "", employeeName));

      const targetEmail = matchedUser?.email ?? "";
      const empCodeStr = matchedUser?.employeeCode || matchedUser?.empCode || "—";
      const todayIso = new Date().toISOString().split("T")[0];

      if (addedReimb.length > 0) {
        await recordAuditLog({
          editorId: auth.user.id,
          editorName: auth.user.name || "Administrator",
          employeeCode: empCodeStr,
          employeeName,
          monthLabel,
          date: todayIso,
          field: "Payslip Reimbursement",
          fromState: "override",
          toState: addedReimb.map((r) => `+₹${r.amount} (${r.reason})`).join(", "),
          changeType: "summary",
        });
        const mailRes = await sendSalaryAdjustmentEmail({
          kind: "reimbursement",
          employeeName,
          employeeEmail: targetEmail,
          employeeCode: empCodeStr,
          designation: matchedUser?.designation,
          department: matchedUser?.department,
          monthLabel,
          adjustmentItems: addedReimb,
          actorName: auth.user.name || "HR Administration",
          actorEmail: auth.user.email,
          effectiveDate: todayIso,
        });
        emailSent = emailSent || mailRes.success;
        emailRecipient = emailRecipient || mailRes.sentTo;
        emailError = emailError || mailRes.error;
      }

      const addedDeductionItems: { amount: number; reason: string }[] = [];
      if (otherDedDelta > 0) {
        addedDeductionItems.push({
          amount: otherDedDelta,
          reason: `Payslip Other Deduction / Penalty (${monthLabel})`,
        });
      }
      if (absentDedDelta > 0) {
        addedDeductionItems.push({
          amount: absentDedDelta,
          reason: `Payslip Absent / LOP Deduction (${monthLabel})`,
        });
      }
      if (addedDeductionItems.length > 0) {
        await recordAuditLog({
          editorId: auth.user.id,
          editorName: auth.user.name || "Administrator",
          employeeCode: empCodeStr,
          employeeName,
          monthLabel,
          date: todayIso,
          field: "Payslip Deduction Override",
          fromState: `Other ₹${prevOtherDed} / LOP ₹${prevAbsentDed}`,
          toState: `Other ₹${nextOtherDed} / LOP ₹${nextAbsentDed}`,
          changeType: "summary",
        });
        const mailRes = await sendSalaryAdjustmentEmail({
          kind: "deduction",
          employeeName,
          employeeEmail: targetEmail,
          employeeCode: empCodeStr,
          designation: matchedUser?.designation,
          department: matchedUser?.department,
          monthLabel,
          adjustmentItems: addedDeductionItems,
          activeTotalDeductions: nextOtherDed + nextAbsentDed,
          actorName: auth.user.name || "HR Administration",
          actorEmail: auth.user.email,
          effectiveDate: todayIso,
        });
        emailSent = emailSent || mailRes.success;
        emailRecipient = emailRecipient || mailRes.sentTo;
        emailError = emailError || mailRes.error;
      }

      if (Boolean(existing) && prevGross > 0 && nextGross !== prevGross) {
        const kind = nextGross > prevGross ? "increment" : "salary_revision";
        const mailRes = await sendSalaryAdjustmentEmail({
          kind,
          employeeName,
          employeeEmail: targetEmail,
          employeeCode: empCodeStr,
          designation: matchedUser?.designation,
          department: matchedUser?.department,
          monthLabel,
          previousTotal: prevGross,
          newTotal: nextGross,
          delta: nextGross - prevGross,
          newComponents: {
            basic: Math.round(Number(overrides.basic ?? 0)),
            hra: Math.round(Number(overrides.hra ?? 0)),
            other: Math.round(Number(overrides.other ?? 0)),
          },
          actorName: auth.user.name || "HR Administration",
          actorEmail: auth.user.email,
          effectiveDate: todayIso,
        });
        emailSent = emailSent || mailRes.success;
        emailRecipient = emailRecipient || mailRes.sentTo;
        emailError = emailError || mailRes.error;
      }
    }

    return NextResponse.json(
      {
        message: "Override saved successfully",
        emailSent,
        emailRecipient,
        emailError,
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("Payslip override error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

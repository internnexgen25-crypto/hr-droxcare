import { NextRequest, NextResponse } from "next/server";
import { getCollection } from "@/lib/localdb";
import { applyOverridesToPayslip, type PayslipRecord } from "@/lib/payroll";
import { dispatchMonthlyPayslips } from "@/lib/payslipDispatch";
import { requireAdmin, requireAuth } from "@/lib/authServer";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/payslips/generate
 * Generate PDF payslips from stored payslip records and optionally email active employees.
 *
 * Request body:
 * {
 *   year: number,
 *   month: number (1-12),
 *   sendEmail?: boolean,
 * }
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    const body = await req.json();
    const { year, month, sendEmail = false } = body;

    if (!year || !month) {
      return NextResponse.json(
        { error: "year and month are required" },
        { status: 400 }
      );
    }

    if (month < 1 || month > 12) {
      return NextResponse.json(
        { error: "month must be between 1 and 12" },
        { status: 400 }
      );
    }

    const result = await dispatchMonthlyPayslips({
      year: Number(year),
      month: Number(month),
      sendEmail: Boolean(sendEmail),
      excludeExEmployees: true,
      onlyIfNotSent: false,
      triggerSource: "manual",
    });

    if (result.totalPayslips === 0) {
      return NextResponse.json(
        { error: result.message },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      monthLabel: result.monthLabel,
      generatedCount: result.generatedCount,
      failedCount: result.failedCount,
      payslips: result.generatedPayslips,
      emailResults: sendEmail ? result.emailResults : undefined,
      message: result.message,
    });
  } catch (error) {
    console.error("POST /api/payslips/generate error:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Internal server error",
      },
      { status: 500 }
    );
  }
}

/**
 * GET /api/payslips/generate?userId=XXX&monthLabel=XXX
 * Get generated payslip for an employee
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;

    const { searchParams } = new URL(req.url);
    const userId = searchParams.get("userId");
    const monthLabel = searchParams.get("monthLabel");

    if (!userId) {
      return NextResponse.json(
        { error: "userId is required" },
        { status: 400 }
      );
    }

    if (auth.user.role !== "admin" && auth.user.id !== userId) {
      return NextResponse.json({ error: "Forbidden." }, { status: 403 });
    }

    const allPayslips = await getCollection<PayslipRecord>("payslips");
    const rawPayslip = allPayslips.find(
      (p) => p.employeeId === userId && (!monthLabel || p.monthLabel === monthLabel)
    );

    if (!rawPayslip) {
      return NextResponse.json(
        { error: "Payslip record not found" },
        { status: 404 }
      );
    }

    const allOverrides = await getCollection<any>("payslipOverrides");
    const ov = allOverrides.find((o: any) => o.recordId === rawPayslip.id)?.overrides;
    const payslip = ov ? applyOverridesToPayslip({ ...rawPayslip }, ov) : rawPayslip;

    return NextResponse.json({
      success: true,
      payslip,
      message: "Payslip record retrieved",
    });
  } catch (error) {
    console.error("GET /api/payslips/generate error:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Internal server error",
      },
      { status: 500 }
    );
  }
}

import { NextRequest, NextResponse } from "next/server";
import { generateMonthlyPayroll, getPayrollHistory } from "@/lib/payrollService";
import { getCollection } from "@/lib/localdb";
import type { Policies } from "@/lib/types";
import { requireAdmin, requireAuth } from "@/lib/authServer";

/**
 * POST /api/payroll/generate
 * Generate payroll for the specified month/year
 * 
 * Request body:
 * {
 *   year: number,
 *   month: number (1-12),
 *   force?: boolean // force regeneration even if exists
 * }
 * 
 * Protected route - requires admin session or valid CRON_SECRET bearer token
 */
export async function POST(req: NextRequest) {
  try {
    const authHeader = req.headers.get("authorization");
    const cronSecret = process.env.CRON_SECRET;
    const isCronCall = Boolean(cronSecret && authHeader === `Bearer ${cronSecret}`);

    if (!isCronCall) {
      const auth = await requireAdmin(req);
      if (auth.error) return auth.error;
    }

    const body = await req.json();
    const { year, month, force = false } = body;

    // Validate input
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

    // Get policies for holidays
    let bankHolidays: string[] = [];
    let companyHolidays: string[] = [];
    const payrollConfig: Record<string, number> = {};

    try {
      const policies = await getCollection<Omit<Policies, "id">>("policies");
      if (policies.length > 0) {
        const policyDoc = policies[0];
        bankHolidays = Array.isArray(policyDoc.bankHolidays) ? policyDoc.bankHolidays : [];
        companyHolidays = Array.isArray(policyDoc.companyHolidays) ? policyDoc.companyHolidays : [];
        if (typeof policyDoc.hraRate === "number") payrollConfig.hraRate = policyDoc.hraRate;
        if (typeof policyDoc.daRate === "number") payrollConfig.daRate = policyDoc.daRate;
        if (typeof policyDoc.allowanceRate === "number") payrollConfig.allowanceRate = policyDoc.allowanceRate;
        if (typeof policyDoc.pfRate === "number") payrollConfig.pfRate = policyDoc.pfRate;
        if (typeof policyDoc.taxRate === "number") payrollConfig.taxRate = policyDoc.taxRate;
      }
    } catch (error) {
      console.warn("Could not load policies, using default holidays:", error);
    }

    // Generate payroll
    const result = await generateMonthlyPayroll(year, month, bankHolidays, companyHolidays, payrollConfig, force);

    return NextResponse.json({
      success: result.success,
      monthLabel: result.monthLabel,
      generatedCount: result.generatedCount,
      skippedCount: result.skippedCount,
      errors: result.errors,
      message: `Successfully generated payroll for ${result.generatedCount} employees`,
    });
  } catch (error) {
    console.error("POST /api/payroll/generate error:", error);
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
 * GET /api/payroll/generate?userId=XXX
 * Get payroll history for an employee
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;

    const { searchParams } = new URL(req.url);
    const userId = searchParams.get("userId");

    if (!userId) {
      return NextResponse.json(
        { error: "userId is required" },
        { status: 400 }
      );
    }

    if (auth.user.role !== "admin" && auth.user.id !== userId) {
      return NextResponse.json({ error: "Forbidden." }, { status: 403 });
    }

    const payrollHistory = await getPayrollHistory(userId);

    return NextResponse.json({
      success: true,
      userId,
      payrollHistory,
    });
  } catch (error) {
    console.error("GET /api/payroll/generate error:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Internal server error",
      },
      { status: 500 }
    );
  }
}

import { NextRequest, NextResponse } from "next/server";
import { getDoc, updateDoc } from "@/lib/localdb";
import { requireAdmin, requireAuth } from "@/lib/authServer";
import { notifyAllAboutCompanyHolidayChange } from "@/lib/holidayDispatch";
import { runDueScheduledCatchups } from "@/lib/scheduledCatchup";

export const maxDuration = 60;

// GET /api/policies — get policies including bank holidays and company holidays
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;
    // Non-blocking throttled 5:00 PM IST catch-up whenever active HRIS traffic arrives
    void runDueScheduledCatchups().catch(() => {});
    const policies = await getDoc<{
      bankHolidays: string[];
      companyHolidays: string[];
      companyHolidayTitles?: Record<string, string>;
      annualLeaves?: number;
      sickLeaves?: number;
      casualLeaves?: number;
      paidLeaves?: number;
      hraRate?: number;
      daRate?: number;
      allowanceRate?: number;
      pfRate?: number;
      taxRate?: number;
    }>("policies", "default");

    if (!policies) {
      return NextResponse.json(
        { bankHolidays: [], companyHolidays: [] },
        { status: 200 }
      );
    }

    return NextResponse.json(policies, { status: 200 });
  } catch (error) {
    console.error("Get policies error:", error);
    return NextResponse.json(
      { error: "Internal server error." },
      { status: 500 }
    );
  }
}

// PATCH /api/policies — update policy fields (admin only)
export async function PATCH(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    const body = await req.json();
    const updateData: Record<string, unknown> = {};

    if (Array.isArray(body.companyHolidays)) {
      updateData.companyHolidays = body.companyHolidays;
    }
    if (body.companyHolidayTitles && typeof body.companyHolidayTitles === "object" && !Array.isArray(body.companyHolidayTitles)) {
      updateData.companyHolidayTitles = body.companyHolidayTitles;
    }
    if (typeof body.annualLeaves === "number") {
      updateData.annualLeaves = body.annualLeaves;
    }
    if (typeof body.sickLeaves === "number") {
      updateData.sickLeaves = body.sickLeaves;
    }
    if (typeof body.casualLeaves === "number") {
      updateData.casualLeaves = body.casualLeaves;
    }
    if (typeof body.paidLeaves === "number") {
      updateData.paidLeaves = body.paidLeaves;
    }
    if (typeof body.hraRate === "number") {
      updateData.hraRate = body.hraRate;
    }
    if (typeof body.daRate === "number") {
      updateData.daRate = body.daRate;
    }
    if (typeof body.allowanceRate === "number") {
      updateData.allowanceRate = body.allowanceRate;
    }
    if (typeof body.pfRate === "number") {
      updateData.pfRate = body.pfRate;
    }
    if (typeof body.taxRate === "number") {
      updateData.taxRate = body.taxRate;
    }

    if (Object.keys(updateData).length === 0) {
      return NextResponse.json(
        { error: "No valid fields provided." },
        { status: 400 }
      );
    }

    await updateDoc("policies", "default", updateData);

    let holidayNotification = null;
    if (
      body.holidayAction &&
      typeof body.holidayAction.date === "string" &&
      (body.holidayAction.action === "declared" || body.holidayAction.action === "canceled")
    ) {
      holidayNotification = await notifyAllAboutCompanyHolidayChange({
        dateStr: body.holidayAction.date,
        action: body.holidayAction.action,
        holidayTitle:
          typeof body.holidayAction.title === "string"
            ? body.holidayAction.title
            : undefined,
        adminId: auth.user.id,
        adminName: auth.user.name || "Administrator",
      });
    }

    return NextResponse.json(
      {
        message: holidayNotification?.message || "Policies updated successfully.",
        holidayNotification,
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("Update policies error:", error);
    return NextResponse.json(
      { error: "Internal server error." },
      { status: 500 }
    );
  }
}

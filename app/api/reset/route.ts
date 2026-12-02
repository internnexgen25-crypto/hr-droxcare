import { NextRequest, NextResponse } from "next/server";
import { getCollection, getDoc, updateDoc, deleteDoc } from "@/lib/localdb";
import { requireAdmin } from "@/lib/authServer";

// POST /api/reset -- year-end reset: archive attendance + clear leave counts
export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    const currentYear = new Date().getFullYear();
    const policies = await getDoc<{ lastResetYear?: number; lastAttendanceArchiveYear?: number }>("policies", "default");

    let didReset = false;
    let didArchiveAttendance = false;
    let archivedYear: number | null = null;

    // Leave reset (once per year)
    if ((policies?.lastResetYear ?? 0) < currentYear) {
      const users = await getCollection<{ role: string }>("users");
      for (const user of users) {
        await updateDoc("users", user.id, { leavesTaken: 0, absentDays: 0 });
      }
      await updateDoc("policies", "default", {
        companyHolidays: [],
        lastResetYear: currentYear,
      });
      didReset = true;
    }

    // Attendance archive (once per year)
    const lastArchiveYear = (policies?.lastAttendanceArchiveYear as number | undefined) ?? 0;
    if (lastArchiveYear === 0) {
      // First-time setup: just record current year, never archive on first run
      await updateDoc("policies", "default", { lastAttendanceArchiveYear: currentYear });
    } else if (lastArchiveYear < currentYear) {
      // Genuinely crossed into a new year -- archive previous year's data
      const monthlyDocs = await getCollection("monthlyAttendance");
      if (monthlyDocs.length > 0) {
        archivedYear = lastArchiveYear;
        const months = monthlyDocs.map((d) => {
          const { id, ...rest } = d as Record<string, unknown> & { id: string };
          void id;
          return rest;
        });
        const existing = await getDoc<{ year: number; months: unknown[] }>("yearHistory", String(archivedYear));
        const mergedMonths = existing ? [...(existing.months ?? []), ...months] : months;
        await updateDoc("yearHistory", String(archivedYear), { year: archivedYear, months: mergedMonths });
        for (const doc of monthlyDocs) {
          await deleteDoc("monthlyAttendance", doc.id);
        }
        didArchiveAttendance = true;
      }
      await updateDoc("policies", "default", { lastAttendanceArchiveYear: currentYear });
    }

    return NextResponse.json({ didReset, didArchiveAttendance, archivedYear, year: currentYear });
  } catch (error) {
    console.error("Year reset error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

// GET /api/reset -- check the last reset year without triggering a reset
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    const currentYear = new Date().getFullYear();
    const policies = await getDoc<{ lastResetYear?: number }>("policies", "default");
    return NextResponse.json({
      lastResetYear: policies?.lastResetYear ?? null,
      currentYear,
      isResetNeeded: (policies?.lastResetYear ?? 0) < currentYear,
    });
  } catch (error) {
    console.error("Reset check error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}
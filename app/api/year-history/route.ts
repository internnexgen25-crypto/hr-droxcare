import { NextRequest, NextResponse } from "next/server";
import { getCollection, updateDoc } from "@/lib/localdb";
import { requireAdmin } from "@/lib/authServer";

// yearHistory collection: each doc keyed by year string e.g. "2025"
// Shape: { year: number, months: MonthlyAttendanceData[] }

// GET /api/year-history — return all archived years, newest first
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    const docs = await getCollection("yearHistory");
    docs.sort(
      (a, b) =>
        Number((b as Record<string, unknown>).year ?? 0) -
        Number((a as Record<string, unknown>).year ?? 0)
    );
    return NextResponse.json({ history: docs }, { status: 200 });
  } catch (error) {
    console.error("GET year-history error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

// POST /api/year-history — upsert a year's archive snapshot
export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    const { year, months } = await req.json();
    if (!year || !Array.isArray(months)) {
      return NextResponse.json({ error: "year and months are required." }, { status: 400 });
    }
    await updateDoc("yearHistory", String(year), { year, months });
    return NextResponse.json({ message: "Archived.", year }, { status: 200 });
  } catch (error) {
    console.error("POST year-history error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

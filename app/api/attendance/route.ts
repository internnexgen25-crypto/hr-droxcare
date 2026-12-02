import { NextRequest, NextResponse } from "next/server";
import { queryCollection, addDoc } from "@/lib/localdb";
import { Attendance } from "@/lib/types";
import { requireAdmin, requireAuth } from "@/lib/authServer";

// GET /api/attendance?userId=xxx — get attendance for a user
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;

    const { searchParams } = new URL(req.url);
    const userId = searchParams.get("userId");

    if (!userId) {
      return NextResponse.json({ error: "userId is required." }, { status: 400 });
    }

    if (auth.user.role !== "admin" && auth.user.id !== userId) {
      return NextResponse.json({ error: "Forbidden." }, { status: 403 });
    }

    const records = await queryCollection<Omit<Attendance, "id">>(
      "attendance",
      "userId",
      userId,
      "-date"
    );

    return NextResponse.json({ records }, { status: 200 });
  } catch (error) {
    console.error("Get attendance error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

// POST /api/attendance — add attendance record
export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    const { userId, date, punchIn, punchOut } = await req.json();

    if (!userId || !date || !punchIn || !punchOut) {
      return NextResponse.json(
        { error: "userId, date, punchIn, and punchOut are required." },
        { status: 400 }
      );
    }

    const id = await addDoc("attendance", { userId, date, punchIn, punchOut });

    return NextResponse.json(
      { id, message: "Attendance recorded." },
      { status: 201 }
    );
  } catch (error) {
    console.error("Add attendance error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

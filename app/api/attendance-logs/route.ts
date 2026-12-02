import { NextRequest, NextResponse } from "next/server";
import { addDoc, getCollection } from "@/lib/localdb";
import { AttendanceLog } from "@/lib/types";
import { requireAdmin } from "@/lib/authServer";

// GET /api/attendance-logs — return all logs, newest first
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    const logs = await getCollection<AttendanceLog>("attendanceLogs");
    logs.sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
    return NextResponse.json({ logs }, { status: 200 });
  } catch (error) {
    console.error("GET attendance-logs error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

// POST /api/attendance-logs — add one or more log entries
export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    const body = await req.json();
    const logs = Array.isArray(body?.logs) ? (body.logs as AttendanceLog[]) : [];

    if (logs.length === 0) {
      return NextResponse.json({ error: "logs array is required." }, { status: 400 });
    }

    const savedIds: string[] = [];
    for (const log of logs) {
      if (!log.editorId || !log.employeeName || !log.createdAt) {
        continue;
      }
      const id = await addDoc("attendanceLogs", log as unknown as Record<string, unknown>);
      savedIds.push(id);
    }

    return NextResponse.json({ message: "Saved.", ids: savedIds }, { status: 200 });
  } catch (error) {
    console.error("POST attendance-logs error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

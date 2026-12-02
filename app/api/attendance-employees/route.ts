import { NextRequest, NextResponse } from "next/server";
import { getSessionUser, clearSessionCookies } from "@/lib/authServer";
import { getCollection } from "@/lib/localdb";

export const dynamic = "force-dynamic";

interface MonthlyDoc {
  id: string;
  monthLabel: string;
  records: Array<{ employeeCode: string; employeeName: string }>;
  [key: string]: unknown;
}

// GET /api/attendance-employees
// Authenticated users can query all attendance-listed employees.
// Public signup flow must supply ?firstName=... (min 2 chars) so the full directory cannot be dumped unauthenticated.
export async function GET(req: NextRequest) {
  try {
    const sessionUser = await getSessionUser(req);
    const { searchParams } = new URL(req.url);
    const firstName = (searchParams.get("firstName") ?? "").trim().toLowerCase();
    const lastName = (searchParams.get("lastName") ?? "").trim().toLowerCase();

    if (!sessionUser && firstName.length < 2) {
      return NextResponse.json(
        { error: "Unauthorized. Provide a search firstName (min 2 characters) or log in." },
        { status: 401 }
      );
    }

    const months = await getCollection<MonthlyDoc>("monthlyAttendance");

    const employeeMap = new Map<string, { employeeCode: string; employeeName: string }>();
    for (const month of months) {
      for (const rec of month.records ?? []) {
        if (rec.employeeCode && rec.employeeName) {
          employeeMap.set(rec.employeeCode, {
            employeeCode: rec.employeeCode,
            employeeName: rec.employeeName,
          });
        }
      }
    }

    let employees = Array.from(employeeMap.values());

    if (firstName) {
      employees = employees.filter((e) => {
        const parts = e.employeeName.trim().toLowerCase().split(/\s+/);
        return parts[0] === firstName;
      });
    }

    if (lastName) {
      employees = employees.filter((e) => {
        const parts = e.employeeName.trim().toLowerCase().split(/\s+/);
        return parts[parts.length - 1] === lastName;
      });
    }

    if (!sessionUser) {
      employees = employees.slice(0, 20);
    }

    const response = NextResponse.json({ employees });
    if (!sessionUser) {
      // Avoid stale unsigned cookies
      clearSessionCookies(response, undefined);
    }
    return response;
  } catch (error) {
    console.error("attendance-employees error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

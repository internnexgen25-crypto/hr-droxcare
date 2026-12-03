import { NextRequest, NextResponse } from "next/server";
import { clearSessionCookies, getSessionUser } from "@/lib/authServer";
import { syncScheduledResignations } from "@/lib/resignationService";

export const dynamic = "force-dynamic";

/**
 * GET /api/auth/session?role=admin|employee
 * Verifies the signed httpOnly session cookie against Firestore and returns the live user object.
 */
export async function GET(req: NextRequest) {
  try {
    await syncScheduledResignations();
    const roleParam = req.nextUrl.searchParams.get("role");
    const preferredRole =
      roleParam === "admin" || roleParam === "employee" ? roleParam : undefined;

    const user = await getSessionUser(req, preferredRole);
    if (!user) {
      const res = NextResponse.json({ error: "Unauthorized. Please log in." }, { status: 401 });
      clearSessionCookies(res, preferredRole);
      return res;
    }

    return NextResponse.json({ user }, { status: 200 });
  } catch (error) {
    console.error("Session verification error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

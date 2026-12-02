import { NextRequest, NextResponse } from "next/server";
import { clearSessionCookies } from "@/lib/authServer";

export async function POST(req: NextRequest) {
  const response = NextResponse.json({ message: "Logged out." }, { status: 200 });
  let role: string | null = null;

  try {
    const body = await req.json();
    role = typeof body?.role === "string" ? body.role : null;
  } catch {
    role = null;
  }

  clearSessionCookies(response, role);
  return response;
}

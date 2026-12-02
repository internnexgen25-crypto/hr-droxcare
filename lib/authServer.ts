import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { getDoc } from "@/lib/localdb";
import type { User } from "@/lib/types";

export type SessionUser = Omit<User, "password">;

const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7; // 7 days

function getSessionSecret(): string {
  const explicit = process.env.SESSION_SECRET?.trim();
  if (explicit) return explicit;
  const seed = `${process.env.FIREBASE_PRIVATE_KEY ?? ""}:${process.env.FIREBASE_PROJECT_ID ?? ""}:${process.env.FIREBASE_CLIENT_EMAIL ?? "hr-portal-local"}`;
  return crypto.createHash("sha256").update(seed).digest("hex");
}

function signSessionToken(user: { id: string; role: string }): string {
  const payload = Buffer.from(
    JSON.stringify({ id: user.id, role: user.role, iat: Math.floor(Date.now() / 1000) }),
    "utf8"
  ).toString("base64url");
  const sig = crypto.createHmac("sha256", getSessionSecret()).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

function verifySessionToken(rawCookie?: string): { id?: string; role?: string } | null {
  if (!rawCookie) return null;
  const parts = rawCookie.split(".");
  if (parts.length !== 2) return null;
  const [payload, providedSig] = parts;
  if (!payload || !providedSig) return null;

  const expectedSig = crypto.createHmac("sha256", getSessionSecret()).update(payload).digest("base64url");
  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      id?: string;
      role?: string;
      iat?: number;
    };
    if (!parsed || typeof parsed.id !== "string") return null;
    if (typeof parsed.iat === "number") {
      const age = Math.floor(Date.now() / 1000) - parsed.iat;
      if (age > SESSION_MAX_AGE_SECONDS) return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function setSessionCookie(response: NextResponse, user: SessionUser): void {
  const cookieName = user.role === "admin" ? "hr_admin_user" : "hr_employee_user";
  const token = signSessionToken({ id: user.id, role: user.role });
  response.cookies.set(cookieName, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
  response.cookies.set("hr_user", "", { path: "/", maxAge: 0 });
}

export function clearSessionCookies(response: NextResponse, role?: string | null): void {
  const opts = {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: 0,
  };
  if (role === "admin") {
    response.cookies.set("hr_admin_user", "", opts);
  } else if (role === "employee") {
    response.cookies.set("hr_employee_user", "", opts);
  } else {
    response.cookies.set("hr_admin_user", "", opts);
    response.cookies.set("hr_employee_user", "", opts);
  }
  response.cookies.set("hr_user", "", { path: "/", maxAge: 0 });
}

async function resolveVerifiedUser(cookieValue?: string): Promise<SessionUser | null> {
  const parsed = verifySessionToken(cookieValue);
  if (!parsed?.id) return null;

  const dbUser = await getDoc<User>("users", parsed.id);
  if (!dbUser || dbUser.isExEmployee) return null;

  const { password: _p, ...safeUser } = dbUser;
  return safeUser;
}

/**
 * Resolve the authenticated user from signed httpOnly session cookies, verified against Firestore.
 * When `preferredRole` is provided, checks only that role's cookie.
 */
export async function getSessionUser(
  req: NextRequest,
  preferredRole?: "admin" | "employee"
): Promise<SessionUser | null> {
  if (preferredRole === "admin") {
    const adminCookie = req.cookies.get("hr_admin_user")?.value;
    if (!adminCookie) return null;
    const adminUser = await resolveVerifiedUser(adminCookie);
    return adminUser && adminUser.role === "admin" ? adminUser : null;
  }

  if (preferredRole === "employee") {
    const empCookie = req.cookies.get("hr_employee_user")?.value;
    if (!empCookie) return null;
    const empUser = await resolveVerifiedUser(empCookie);
    return empUser && empUser.role === "employee" ? empUser : null;
  }

  const adminCookie = req.cookies.get("hr_admin_user")?.value;
  if (adminCookie) {
    const adminUser = await resolveVerifiedUser(adminCookie);
    if (adminUser && adminUser.role === "admin") return adminUser;
  }

  const empCookie = req.cookies.get("hr_employee_user")?.value;
  if (empCookie) {
    const empUser = await resolveVerifiedUser(empCookie);
    if (empUser) return empUser;
  }

  return null;
}

export async function requireAuth(
  req: NextRequest,
  preferredRole?: "admin" | "employee"
): Promise<{ user: SessionUser; error?: never } | { user?: never; error: NextResponse }> {
  const user = await getSessionUser(req, preferredRole);
  if (!user) {
    return {
      error: NextResponse.json({ error: "Unauthorized. Please log in." }, { status: 401 }),
    };
  }
  return { user };
}

export async function requireAdmin(
  req: NextRequest
): Promise<{ user: SessionUser; error?: never } | { user?: never; error: NextResponse }> {
  const adminUser = await getSessionUser(req, "admin");

  if (!adminUser) {
    return {
      error: NextResponse.json({ error: "Unauthorized. Admin login required." }, { status: 401 }),
    };
  }
  if (adminUser.role !== "admin") {
    return {
      error: NextResponse.json({ error: "Forbidden. Admin access required." }, { status: 403 }),
    };
  }
  return { user: adminUser };
}

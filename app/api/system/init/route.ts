import { NextRequest, NextResponse } from "next/server";
import { initializeApp, getAppStatus } from "@/lib/initializeApp";
import { requireAdmin } from "@/lib/authServer";

export const dynamic = "force-dynamic";

async function authorizeSystemInit(req: NextRequest): Promise<NextResponse | null> {
  const secretKey = process.env.INIT_SECRET_KEY?.trim();
  const providedKey = req.headers.get("x-init-key")?.trim();
  const cronSecret = process.env.CRON_SECRET?.trim();
  const bearer = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim();

  if (secretKey && providedKey && providedKey === secretKey) return null;
  if (cronSecret && bearer && bearer === cronSecret) return null;

  const auth = await requireAdmin(req);
  if (auth.error) return auth.error;
  return null;
}

/**
 * GET /api/system/init
 * Initialize app services (payroll scheduler, etc.) — protected by INIT_SECRET_KEY, CRON_SECRET, or Admin session.
 */
export async function GET(req: NextRequest) {
  try {
    const authError = await authorizeSystemInit(req);
    if (authError) return authError;

    await initializeApp();
    const status = getAppStatus();

    return NextResponse.json(
      {
        success: true,
        message: "App services initialized",
        status,
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("System init error:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Initialization failed",
      },
      { status: 500 }
    );
  }
}

export async function HEAD(req: NextRequest) {
  try {
    const authError = await authorizeSystemInit(req);
    if (authError) return authError;

    const status = getAppStatus();
    return NextResponse.json(
      { status },
      { status: status.initialized ? 200 : 503 }
    );
  } catch {
    return NextResponse.json({ error: "Status check failed" }, { status: 500 });
  }
}

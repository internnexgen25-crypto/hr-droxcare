import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/authServer";
import { getBiometricConfig, saveBiometricConfig } from "@/lib/biometricSyncServer";

export const dynamic = "force-dynamic";

// GET /api/biometric/config — fetch eSSL eTimeTrackLite Parallel Export settings (Admin only)
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;

    const config = await getBiometricConfig();
    return NextResponse.json({ config }, { status: 200 });
  } catch (error) {
    console.error("GET /api/biometric/config error:", error);
    return NextResponse.json({ error: "Failed to load biometric configuration." }, { status: 500 });
  }
}

// POST /api/biometric/config — update eTimeTrackLite Parallel Export connection settings
export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;

    const body = await req.json().catch(() => ({}));
    const config = await saveBiometricConfig({
      enabled: typeof body?.enabled === "boolean" ? body.enabled : undefined,
      parallelDbType:
        body?.parallelDbType === "mysql" ||
        body?.parallelDbType === "mssql" ||
        body?.parallelDbType === "msaccess"
          ? body.parallelDbType
          : undefined,
      mdbFilePath: typeof body?.mdbFilePath === "string" ? body.mdbFilePath : undefined,
      serverName: typeof body?.serverName === "string" ? body.serverName : undefined,
      databaseName: typeof body?.databaseName === "string" ? body.databaseName : undefined,
      tableName: typeof body?.tableName === "string" ? body.tableName : undefined,
      sqlUsername: typeof body?.sqlUsername === "string" ? body.sqlUsername : undefined,
      pollIntervalSeconds:
        typeof body?.pollIntervalSeconds === "number" ? body.pollIntervalSeconds : undefined,
      allowedDeviceSerials:
        typeof body?.allowedDeviceSerials === "string" ? body.allowedDeviceSerials : undefined,
      regenerateSecret: body?.regenerateSecret === true,
    });

    return NextResponse.json(
      { ok: true, config, message: "eSSL Biometric Sync configuration saved." },
      { status: 200 }
    );
  } catch (error) {
    console.error("POST /api/biometric/config error:", error);
    return NextResponse.json({ error: "Failed to save biometric configuration." }, { status: 500 });
  }
}

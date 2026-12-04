import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/authServer";
import {
  buildParallelDbSqlScript,
  buildWindowsBackgroundInstallerBat,
  buildWindowsSyncAgentPs1,
  getBiometricConfig,
} from "@/lib/biometricSyncServer";

export const dynamic = "force-dynamic";

// GET /api/biometric/agent?format=ps1|sql-mssql|sql-mysql
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;

    const { searchParams } = new URL(req.url);
    const format = (searchParams.get("format") || "ps1").toLowerCase();
    const cfg = await getBiometricConfig();

    const origin =
      req.headers.get("origin") ||
      process.env.NEXT_PUBLIC_APP_URL ||
      `${req.nextUrl.protocol}//${req.nextUrl.host}`;

    if (format === "sql-mssql" || format === "sql-mysql") {
      const dbType = format === "sql-mysql" ? "mysql" : "mssql";
      const sqlText = buildParallelDbSqlScript(dbType, cfg);
      const filename = `setup-parallel-db-${dbType}.sql`;
      return new NextResponse(sqlText, {
        status: 200,
        headers: {
          "Content-Type": "application/sql; charset=utf-8",
          "Content-Disposition": `attachment; filename="${filename}"`,
          "Cache-Control": "no-store",
        },
      });
    }

    if (format === "bat") {
      const batText = buildWindowsBackgroundInstallerBat({
        portalBaseUrl: origin,
        cfg,
      });
      return new NextResponse(batText, {
        status: 200,
        headers: {
          "Content-Type": "application/x-msdos-program; charset=utf-8",
          "Content-Disposition": 'attachment; filename="install-essl-background-sync.bat"',
          "Cache-Control": "no-store",
        },
      });
    }

    const ps1Text = buildWindowsSyncAgentPs1({
      portalBaseUrl: origin,
      cfg,
    });
    return new NextResponse(ps1Text, {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": 'attachment; filename="droxcare-essl-sync.ps1"',
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("GET /api/biometric/agent error:", error);
    return NextResponse.json({ error: "Failed to generate sync script." }, { status: 500 });
  }
}

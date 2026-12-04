import { NextRequest, NextResponse } from "next/server";
import { getCollection } from "@/lib/localdb";
import {
  normalizeBiometricCode,
  parseEsslAdmsAttLog,
} from "@/lib/biometricPunch";
import {
  getBiometricConfig,
  ingestBiometricPunches,
} from "@/lib/biometricSyncServer";
import type { User } from "@/lib/types";

export const dynamic = "force-dynamic";

function isAllowedSerial(sn: string, allowedListRaw?: string): boolean {
  const configured = String(allowedListRaw ?? "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  if (configured.length === 0) return true;
  return Boolean(sn) && configured.includes(sn.toUpperCase());
}

// GET /iclock/cdata — eSSL / ZKTeco ADMS device handshake & configuration
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const sn = (searchParams.get("SN") || searchParams.get("sn") || "").trim();
  const cfg = await getBiometricConfig();
  if (!cfg.enabled || !isAllowedSerial(sn, cfg.allowedDeviceSerials)) {
    return new NextResponse("ERROR", { status: 403 });
  }

  const options = [
    `GET OPTION FROM: ${sn}`,
    "ATTLOGStamp=0",
    "OPERLOGStamp=9999",
    "ATTPHOTOStamp=None",
    "ErrorDelay=10",
    "Delay=5",
    "TransTimes=00:00;14:05",
    "TransInterval=1",
    "TransFlag=TransData AttLog\tOpLog",
    "Realtime=1",
    "Encrypt=0",
  ].join("\n");

  return new NextResponse(options, {
    status: 200,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}

// POST /iclock/cdata — Direct real-time eSSL Face Recognition device ATTLOG push
export async function POST(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const sn = (searchParams.get("SN") || searchParams.get("sn") || "").trim();
    const table = (searchParams.get("table") || "").trim().toUpperCase();

    const cfg = await getBiometricConfig();
    if (!cfg.enabled) {
      return new NextResponse("OK", { status: 200 });
    }
    if (!isAllowedSerial(sn, cfg.allowedDeviceSerials)) {
      return new NextResponse("FORBIDDEN", { status: 403 });
    }

    const bodyText = await req.text();
    if (table && table !== "ATTLOG") {
      // Acknowledge non-attendance ADMS packets (OPLOG, USERINFO, BIODATA) cleanly
      return new NextResponse("OK", { status: 200 });
    }

    const parsed = parseEsslAdmsAttLog(bodyText, sn);
    if (parsed.length === 0) {
      return new NextResponse("OK", { status: 200 });
    }

    // Security check: if no explicit device serial allowlist is set, only accept scans matching active employee codes
    const configuredSerials = String(cfg.allowedDeviceSerials ?? "").trim();
    let punchesToIngest = parsed;
    if (!configuredSerials) {
      const users = await getCollection<User>("users");
      const activeCodes = new Set(
        users
          .filter((u) => !u.isExEmployee)
          .map((u) => normalizeBiometricCode(u.employeeCode ?? u.empCode))
          .filter(Boolean)
      );
      punchesToIngest = parsed.filter((p) =>
        activeCodes.has(normalizeBiometricCode(p.employeeCode))
      );
    }

    if (punchesToIngest.length > 0) {
      await ingestBiometricPunches({
        punches: punchesToIngest,
        source: "essl-webhook",
      });
    }

    return new NextResponse(`OK: ${punchesToIngest.length}`, {
      status: 200,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  } catch (error) {
    console.error("POST /iclock/cdata error:", error);
    return new NextResponse("ERROR", { status: 500 });
  }
}

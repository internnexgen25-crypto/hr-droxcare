import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/authServer";
import { normalizeIncomingPunches } from "@/lib/biometricPunch";
import {
  getBiometricConfig,
  ingestBiometricPunches,
  verifyBiometricApiKey,
} from "@/lib/biometricSyncServer";
import type { BiometricPunchSource } from "@/lib/types";

export const dynamic = "force-dynamic";

function extractApiKey(req: NextRequest): string {
  const headerKey = req.headers.get("x-api-key") || req.headers.get("x-biometric-key");
  if (headerKey?.trim()) return headerKey.trim();
  const authHeader = req.headers.get("authorization");
  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    return authHeader.replace(/^Bearer\s+/i, "").trim();
  }
  const url = new URL(req.url);
  return (url.searchParams.get("key") || url.searchParams.get("apiKey") || "").trim();
}

async function authorizeRequest(
  req: NextRequest
): Promise<{ ok: true; via: "api-key" | "admin" } | { ok: false; response: NextResponse }> {
  const apiKey = extractApiKey(req);
  if (apiKey && (await verifyBiometricApiKey(apiKey))) {
    return { ok: true, via: "api-key" };
  }
  const adminCheck = await requireAdmin(req);
  if (!adminCheck.error) {
    return { ok: true, via: "admin" };
  }
  return {
    ok: false,
    response: NextResponse.json(
      { error: "Unauthorized. Provide valid x-api-key header or Admin session." },
      { status: 401 }
    ),
  };
}

// GET /api/biometric/punch — connectivity & configuration health check
export async function GET(req: NextRequest) {
  const auth = await authorizeRequest(req);
  if (!auth.ok) return auth.response;
  const cfg = await getBiometricConfig();
  return NextResponse.json(
    {
      ok: true,
      service: "Droxcare eSSL Biometric Ingest API",
      enabled: cfg.enabled,
      firstInOnly: true,
      lastSyncAt: cfg.lastSyncAt ?? null,
      lastPunchAt: cfg.lastPunchAt ?? null,
      totalPunchesSynced: cfg.totalPunchesSynced ?? 0,
    },
    { status: 200 }
  );
}

// POST /api/biometric/punch — ingest one or more face/biometric scans from eTimeTrackLite
export async function POST(req: NextRequest) {
  try {
    const auth = await authorizeRequest(req);
    if (!auth.ok) return auth.response;

    const contentType = req.headers.get("content-type") || "";
    let body: unknown = null;

    if (contentType.includes("application/x-www-form-urlencoded")) {
      const formText = await req.text();
      const params = new URLSearchParams(formText);
      const obj: Record<string, string> = {};
      params.forEach((v, k) => {
        obj[k] = v;
      });
      body = obj;
    } else {
      const rawText = await req.text();
      if (!rawText.trim()) {
        return NextResponse.json({ error: "Empty request body." }, { status: 400 });
      }
      try {
        body = JSON.parse(rawText);
      } catch {
        return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
      }
    }

    const defaultSource: BiometricPunchSource =
      auth.via === "admin" &&
      Boolean((body as Record<string, unknown> | null)?.isManualTest)
        ? "manual-test"
        : "etimetracklite-parallel";

    const normalized = normalizeIncomingPunches(body, defaultSource);
    if (normalized.length === 0) {
      return NextResponse.json(
        {
          error:
            "No valid biometric punches found in payload. Ensure employeeCode (or employeeName) and logDate/punchTimestamp are present.",
        },
        { status: 400 }
      );
    }

    const result = await ingestBiometricPunches({
      punches: normalized,
      source: defaultSource,
    });

    return NextResponse.json(
      {
        ok: true,
        message: `Processed ${result.totalProcessed} scan(s): ${result.inserted} new saved, ${result.duplicatesSkipped} duplicate(s) skipped. Daily attendance calculated from 1st face scan only.`,
        ...result,
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("POST /api/biometric/punch error:", error);
    return NextResponse.json({ error: "Failed to ingest biometric punches." }, { status: 500 });
  }
}

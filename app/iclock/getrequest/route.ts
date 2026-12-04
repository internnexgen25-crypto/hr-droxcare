import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// GET /iclock/getrequest — ADMS device keepalive heartbeat
export async function GET(req: NextRequest) {
  const sn = new URL(req.url).searchParams.get("SN") || "";
  return new NextResponse(sn ? "OK" : "OK", {
    status: 200,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}

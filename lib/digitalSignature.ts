import crypto from "crypto";

function getSignatureSecret(): string {
  const explicit = process.env.SESSION_SECRET?.trim();
  if (explicit) return explicit;
  const seed = `${process.env.FIREBASE_PRIVATE_KEY ?? ""}:${process.env.FIREBASE_PROJECT_ID ?? ""}:droxcare-digital-seal`;
  return crypto.createHash("sha256").update(seed).digest("hex");
}

/**
 * Generates a unique, human-readable verification code prefixed by document category:
 * - SIG: Admin Official Digital Signature certificate
 * - OFR: Offer Letter certificate
 * - WRN: Warning Letter certificate
 */
export function generateVerificationCode(
  prefix: "SIG" | "OFR" | "WRN",
  seed: string
): string {
  const randomPart = crypto.randomBytes(3).toString("hex").toUpperCase();
  const hmacPart = crypto
    .createHmac("sha256", getSignatureSecret())
    .update(`${prefix}:${seed}:${Date.now()}:${randomPart}`)
    .digest("hex")
    .slice(0, 6)
    .toUpperCase();
  return `DXC-${prefix}-${hmacPart}${randomPart.slice(0, 2)}`;
}

/**
 * Compute a tamper-evident SHA-256 digital seal over key document metadata so
 * verification checks whether document fields match the issued record.
 */
export function computeDocumentSealHash(fields: Record<string, unknown>): string {
  const sorted = Object.keys(fields)
    .sort()
    .reduce<Record<string, unknown>>((acc, key) => {
      acc[key] = fields[key] ?? "";
      return acc;
    }, {});
  return crypto
    .createHmac("sha256", getSignatureSecret())
    .update(JSON.stringify(sorted))
    .digest("hex")
    .slice(0, 24)
    .toUpperCase();
}

export function normalizeVerificationCode(raw: string): string {
  return String(raw ?? "").trim().toUpperCase();
}

export function isValidSignatureDataUrl(dataUrl: string): boolean {
  const trimmed = String(dataUrl ?? "").trim();
  if (!trimmed) return false;
  if (!/^data:image\/(png|jpeg|jpg|webp);base64,/i.test(trimmed)) return false;
  return trimmed.length <= 280_000;
}

export function formatDigitalTimestampIst(isoDate?: string): string {
  const d = isoDate ? new Date(isoDate) : new Date();
  if (Number.isNaN(d.getTime())) return String(isoDate ?? "");
  return (
    new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(d) + " IST"
  );
}

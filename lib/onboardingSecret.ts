import crypto from "crypto";

const PREFIX = "enc1:";

function getOnboardingAesKey(): Buffer {
  const explicit = process.env.SESSION_SECRET?.trim() || process.env.AUTH_SECRET?.trim();
  const seed =
    explicit ||
    `${process.env.FIREBASE_PRIVATE_KEY ?? ""}:${process.env.FIREBASE_PROJECT_ID ?? ""}:${process.env.FIREBASE_CLIENT_EMAIL ?? "droxcare-onboarding-key"}`;
  return crypto.createHash("sha256").update(`onboarding:${seed}`).digest();
}

/**
 * Generates a readable, strong initial portal password (10 chars)
 * emailed to the candidate only after they sign the Offer Letter.
 */
export function generateInitialPortalPassword(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const bytes = crypto.randomBytes(6);
  let suffix = "";
  for (let i = 0; i < 6; i += 1) {
    suffix += chars[bytes[i] % chars.length];
  }
  return `Dxc@${suffix}`;
}

export function encryptPendingPassword(plainPassword: string): string {
  const clean = String(plainPassword ?? "").trim();
  if (!clean) return "";
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getOnboardingAesKey(), iv);
  const encrypted = Buffer.concat([cipher.update(clean, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

export function decryptPendingPassword(token: string | undefined | null): string | null {
  const raw = String(token ?? "").trim();
  if (!raw || !raw.startsWith(PREFIX)) return null;
  const parts = raw.slice(PREFIX.length).split(".");
  if (parts.length !== 3) return null;
  try {
    const iv = Buffer.from(parts[0], "base64url");
    const tag = Buffer.from(parts[1], "base64url");
    const ciphertext = Buffer.from(parts[2], "base64url");
    const decipher = crypto.createDecipheriv("aes-256-gcm", getOnboardingAesKey(), iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    return plain || null;
  } catch {
    return null;
  }
}

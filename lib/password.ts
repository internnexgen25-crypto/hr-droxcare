import { randomBytes, scryptSync, timingSafeEqual } from "crypto";

const PREFIX = "scrypt";

export function hashPassword(plain: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(plain, salt, 64).toString("hex");
  return `${PREFIX}$${salt}$${derived}`;
}

export function verifyPassword(
  plain: string,
  stored: string
): { valid: boolean; needsRehash: boolean } {
  const safeStored = String(stored ?? "");
  const safePlain = String(plain ?? "");

  if (safeStored.startsWith(`${PREFIX}$`)) {
    const parts = safeStored.split("$");
    if (parts.length !== 3) return { valid: false, needsRehash: false };
    const [, salt, hashHex] = parts;
    const derived = scryptSync(safePlain, salt, 64);
    const storedBuf = Buffer.from(hashHex, "hex");
    if (derived.length !== storedBuf.length) {
      return { valid: false, needsRehash: false };
    }
    return {
      valid: timingSafeEqual(derived, storedBuf),
      needsRehash: false,
    };
  }

  // Backward compatibility for existing plaintext passwords in Firestore
  return {
    valid: safePlain === safeStored,
    needsRehash: safePlain === safeStored,
  };
}

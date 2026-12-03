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

/**
 * Validates a self-service password change request (current password check, length, confirmation, uniqueness)
 * and returns the scrypt-hashed new password when valid.
 */
export function validatePasswordChange(params: {
  currentPassword?: string;
  newPassword?: string;
  confirmPassword?: string;
  storedPassword: string;
}): { ok: true; hashedPassword: string } | { ok: false; error: string; status: number } {
  const current = String(params.currentPassword ?? "");
  const next = String(params.newPassword ?? "").trim();

  if (!current) {
    return { ok: false, error: "Current password is required.", status: 400 };
  }
  if (next.length < 6) {
    return { ok: false, error: "New password must be at least 6 characters long.", status: 400 };
  }
  if (params.confirmPassword !== undefined && next !== String(params.confirmPassword).trim()) {
    return { ok: false, error: "New password and confirmation do not match.", status: 400 };
  }

  const currentCheck = verifyPassword(current, params.storedPassword);
  if (!currentCheck.valid) {
    return { ok: false, error: "Current password is incorrect.", status: 401 };
  }
  if (next === current) {
    return {
      ok: false,
      error: "New password must be different from your current password.",
      status: 400,
    };
  }

  return { ok: true, hashedPassword: hashPassword(next) };
}

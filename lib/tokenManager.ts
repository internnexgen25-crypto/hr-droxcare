/**
 * lib/tokenManager.ts
 * Secure token generation and validation for email-based approval links
 * Tokens are 32-char random strings with 7-day expiration
 */

import { randomBytes } from "crypto";
import { addDoc, getCollection, queryCollection, updateDoc } from "@/lib/localdb";
import type { EmailApprovalToken } from "@/lib/types";

const TOKEN_LENGTH = 32; // bytes
const TOKEN_EXPIRATION_DAYS = 7;

/**
 * Generate a secure random token
 */
export function generateSecureToken(): string {
  return randomBytes(TOKEN_LENGTH).toString("hex");
}

/**
 * Get expiration date (7 days from now)
 */
function getExpirationDate(): string {
  const now = new Date();
  now.setDate(now.getDate() + TOKEN_EXPIRATION_DAYS);
  return now.toISOString();
}

/**
 * Create an approval token for a leave request
 */
export async function createApprovalToken(
  leaveRequestId: string,
  userId: string,
  userEmail: string
): Promise<string> {
  const token = generateSecureToken();
  const now = new Date().toISOString();
  const expiresAt = getExpirationDate();

  const tokenData: EmailApprovalToken = {
    token,
    leaveRequestId,
    userId,
    userEmail,
    createdAt: now,
    expiresAt,
    isUsed: false,
  };

  const id = await addDoc("emailApprovalTokens", tokenData);
  console.log(`Created approval token for leave ${leaveRequestId}: ${id}`);

  return token;
}

/**
 * Validate and use an approval token
 * Returns the token data if valid, null if invalid/expired/already used
 */
export async function validateAndUseToken(
  token: string,
  action: "approve" | "reject"
): Promise<(EmailApprovalToken & { id: string }) | null> {
  try {
    // Force refresh so tokens created on another serverless instance are immediately visible
    const collectionDocs = await getCollection<Omit<EmailApprovalToken, "id">>(
      "emailApprovalTokens",
      undefined,
      true
    );
    const allTokens = collectionDocs.filter((d) => d.token === token);

    if (allTokens.length === 0) {
      console.warn(`Token not found: ${token}`);
      return null;
    }

    const tokenDoc = allTokens[0] as EmailApprovalToken & { id: string };

    // Check if already used
    if (tokenDoc.isUsed) {
      console.warn(`Token already used: ${token}`);
      return null;
    }

    // Check if expired
    const now = new Date();
    const expiresAt = new Date(tokenDoc.expiresAt);
    if (now > expiresAt) {
      console.warn(`Token expired: ${token}`);
      return null;
    }

    // Mark token as used
    const usedAt = new Date().toISOString();
    await updateDoc("emailApprovalTokens", tokenDoc.id, {
      isUsed: true,
      usedAt,
      action,
    });

    console.log(`Token used successfully: ${token} (${action})`);
    return tokenDoc;
  } catch (error) {
    console.error("Error validating token:", error);
    return null;
  }
}

/**
 * Get a token by leaveRequestId (find the most recent unused token)
 */
export async function getTokenByLeaveRequestId(
  leaveRequestId: string
): Promise<(EmailApprovalToken & { id: string }) | null> {
  try {
    const tokens = await queryCollection<Omit<EmailApprovalToken, "id">>(
      "emailApprovalTokens",
      "leaveRequestId",
      leaveRequestId
    );

    // Find the most recent unused token
    const unusedTokens = tokens.filter((t) => !t.isUsed);
    if (unusedTokens.length === 0) return null;

    // Sort by createdAt descending (most recent first)
    unusedTokens.sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );

    return unusedTokens[0] as EmailApprovalToken & { id: string };
  } catch (error) {
    console.error("Error getting token:", error);
    return null;
  }
}

/**
 * Clean up expired tokens (optional, can be run periodically)
 */
export async function cleanupExpiredTokens(): Promise<number> {
  try {
    const allTokens = await queryCollection<Omit<EmailApprovalToken, "id">>(
      "emailApprovalTokens",
      "isUsed",
      false
    );

    const now = new Date();
    let deletedCount = 0;

    for (const token of allTokens) {
      const expiresAt = new Date(token.expiresAt);
      if (now > expiresAt) {
        // Note: You could implement a deleteDoc function if needed
        // For now, we just count them
        deletedCount++;
      }
    }

    console.log(`Cleaned up ${deletedCount} expired tokens`);
    return deletedCount;
  } catch (error) {
    console.error("Error cleaning up tokens:", error);
    return 0;
  }
}

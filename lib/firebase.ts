import crypto from "crypto";
import { applicationDefault, cert, getApps, initializeApp } from "firebase-admin/app";
import { Firestore, getFirestore } from "firebase-admin/firestore";

function normalizePrivateKey(rawValue?: string): string | null {
  if (!rawValue) return null;

  let key = rawValue.trim();

  // Remove surrounding quotes (common when pasting into Vercel)
  if (key.startsWith('"') && key.endsWith('"')) key = key.slice(1, -1);
  if (key.startsWith("'") && key.endsWith("'")) key = key.slice(1, -1);

  // Handle escaped newlines (\n or \\n)
  key = key.replace(/\\n/g, "\n");

  if (!key.includes("-----BEGIN PRIVATE KEY-----")) {
    console.warn("Private key missing BEGIN header");
  }

  return key;
}

/**
 * Fetches OAuth2 access tokens for a Google service account while dynamically
 * adjusting JWT `iat`/`exp` against Google's server `Date` header so local
 * system clock skew (>5 minutes) never triggers `invalid_grant` or Firestore
 * `ACCESS_TOKEN_EXPIRED` errors.
 */
class ClockSkewSafeTokenSource {
  private readonly clientEmail: string;
  private readonly privateKey: string;
  private cachedToken: { access_token: string; expiresAtMs: number } | null = null;
  private inflight: Promise<string> | null = null;
  private clockOffsetMs = 0;

  constructor(clientEmail: string, privateKey: string) {
    this.clientEmail = clientEmail;
    this.privateKey = privateKey;
  }

  private async syncClockOffset(): Promise<number> {
    try {
      const head = await fetch("https://oauth2.googleapis.com/token", {
        method: "HEAD",
        cache: "no-store",
      });
      const serverDate = head.headers.get("date");
      if (serverDate) {
        const parsedMs = Date.parse(serverDate);
        if (Number.isFinite(parsedMs)) {
          this.clockOffsetMs = parsedMs - Date.now();
        }
      }
    } catch {
      // Keep last known offset (0 if unreachable)
    }
    return this.clockOffsetMs;
  }

  private async exchangeToken(offsetMs: number): Promise<{ token: string; expiresIn: number }> {
    const iat = Math.floor((Date.now() + offsetMs) / 1000);
    const exp = iat + 3600;
    const b64url = (obj: Record<string, unknown>) =>
      Buffer.from(JSON.stringify(obj)).toString("base64url");

    const header = b64url({ alg: "RS256", typ: "JWT" });
    const payload = b64url({
      iss: this.clientEmail,
      scope: "https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/cloud-platform",
      aud: "https://oauth2.googleapis.com/token",
      iat,
      exp,
    });

    const signer = crypto.createSign("RSA-SHA256");
    signer.update(`${header}.${payload}`);
    const signature = signer.sign(this.privateKey).toString("base64url");
    const assertion = `${header}.${payload}.${signature}`;

    const resp = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
      cache: "no-store",
    });

    const data = (await resp.json()) as {
      access_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };

    if (!resp.ok || !data.access_token) {
      throw new Error(
        `Google OAuth token exchange failed (${resp.status}): ${data.error ?? "unknown"} ${data.error_description ?? ""}`
      );
    }

    return {
      token: data.access_token,
      expiresIn: Math.max(300, Number(data.expires_in) || 3600),
    };
  }

  async getBearerToken(): Promise<string> {
    const now = Date.now();
    if (this.cachedToken && this.cachedToken.expiresAtMs - now > 120_000) {
      return this.cachedToken.access_token;
    }

    if (this.inflight) return this.inflight;

    this.inflight = (async () => {
      try {
        await this.syncClockOffset();
        const { token, expiresIn } = await this.exchangeToken(this.clockOffsetMs);
        this.cachedToken = {
          access_token: token,
          expiresAtMs: Date.now() + expiresIn * 1000,
        };
        return token;
      } finally {
        this.inflight = null;
      }
    })();

    return this.inflight;
  }

  createGoogleAuthAdapter() {
    const tokenClient = {
      getRequestHeaders: async () => {
        const token = await this.getBearerToken();
        return { authorization: `Bearer ${token}` };
      },
    };

    return {
      useJWTAccessWithScope: false,
      defaultServicePath: "",
      defaultScopes: [] as string[],
      getClient: async () => tokenClient,
      getUniverseDomain: async () => "googleapis.com",
    };
  }
}

let firestore: Firestore | null = null;

export function getDb(): Firestore {
  if (firestore) return firestore;

  const projectId = process.env.FIREBASE_PROJECT_ID?.trim();
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  const privateKey = normalizePrivateKey(process.env.FIREBASE_PRIVATE_KEY);
  const isVercel = !!process.env.VERCEL;

  if (privateKey && (!privateKey.includes("BEGIN PRIVATE KEY") || !privateKey.includes("END PRIVATE KEY"))) {
    throw new Error(
      "Invalid FIREBASE_PRIVATE_KEY format. Ensure it includes BEGIN/END PRIVATE KEY markers and newline escaping is correct."
    );
  }

  if (!projectId) {
    throw new Error(
      "Missing FIREBASE_PROJECT_ID. Set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY."
    );
  }

  if (clientEmail && privateKey) {
    if (getApps().length === 0) {
      initializeApp({
        credential: cert({ projectId, clientEmail, privateKey }),
        projectId,
      });
    }

    const tokenSource = new ClockSkewSafeTokenSource(clientEmail, privateKey);
    firestore = new Firestore({
      projectId,
      auth: tokenSource.createGoogleAuthAdapter(),
      ignoreUndefinedProperties: true,
    } as Record<string, unknown>);
    return firestore;
  }

  if (isVercel) {
    throw new Error(
      "Missing FIREBASE_CLIENT_EMAIL or FIREBASE_PRIVATE_KEY on Vercel. Do not use GOOGLE_APPLICATION_CREDENTIALS path on Vercel; configure FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY in Vercel environment variables."
    );
  }

  const app =
    getApps().length > 0
      ? getApps()[0]
      : initializeApp({
          credential: applicationDefault(),
          projectId,
        });

  firestore = getFirestore(app);
  try {
    firestore.settings({ ignoreUndefinedProperties: true });
  } catch {
    // Ignore if settings were already locked for an existing Firestore singleton
  }
  return firestore;
}

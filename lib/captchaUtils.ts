import crypto from "crypto";

const CAPTCHA_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CAPTCHA_TTL_MS = 5 * 60 * 1000;

function getCaptchaSecret(): string {
  const explicit = process.env.SESSION_SECRET?.trim();
  if (explicit) return explicit;
  const seed = `${process.env.FIREBASE_PRIVATE_KEY ?? ""}:${process.env.FIREBASE_PROJECT_ID ?? ""}:hr-captcha-secret`;
  return crypto.createHash("sha256").update(seed).digest("hex");
}

function hashAnswer(answer: string, nonce: string): string {
  return crypto
    .createHmac("sha256", getCaptchaSecret())
    .update(`${nonce}:${answer.trim().toUpperCase()}`)
    .digest("hex");
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function generateCaptchaText(length = 6): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    out += CAPTCHA_ALPHABET[crypto.randomInt(0, CAPTCHA_ALPHABET.length)];
  }
  return out;
}

/** Render a distorted SVG CAPTCHA image as a base64 data URI */
export function buildCaptchaSvgDataUrl(text: string): string {
  const width = 220;
  const height = 68;
  const colors = ["#121214", "#B83D00", "#FF5800", "#1E293B", "#7C2D12", "#334155"];

  // Background interference curves
  const curves: string[] = [];
  for (let i = 0; i < 6; i++) {
    const x1 = crypto.randomInt(0, 35);
    const y1 = crypto.randomInt(8, height - 8);
    const cx1 = crypto.randomInt(50, 110);
    const cy1 = crypto.randomInt(4, height - 4);
    const cx2 = crypto.randomInt(110, 170);
    const cy2 = crypto.randomInt(4, height - 4);
    const x2 = crypto.randomInt(width - 35, width);
    const y2 = crypto.randomInt(8, height - 8);
    const stroke = i % 2 === 0 ? "#FF5800" : "#64748B";
    const opacity = (crypto.randomInt(25, 50) / 100).toFixed(2);
    curves.push(
      `<path d="M ${x1} ${y1} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${x2} ${y2}" fill="none" stroke="${stroke}" stroke-width="1.6" opacity="${opacity}" />`
    );
  }

  // Scatter dots
  const dots: string[] = [];
  for (let i = 0; i < 28; i++) {
    const cx = crypto.randomInt(6, width - 6);
    const cy = crypto.randomInt(6, height - 6);
    const r = (crypto.randomInt(10, 24) / 10).toFixed(1);
    const fill = i % 3 === 0 ? "#FF5800" : "#94A3B8";
    dots.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" opacity="0.4" />`);
  }

  // Rotated & jittered character glyphs
  const chars = text.split("").map((ch, idx) => {
    const x = 22 + idx * 31 + crypto.randomInt(-3, 4);
    const y = 44 + crypto.randomInt(-6, 7);
    const angle = crypto.randomInt(-22, 23);
    const fontSize = crypto.randomInt(26, 33);
    const color = colors[crypto.randomInt(0, colors.length)];
    return `<text x="${x}" y="${y}" fill="${color}" font-family="'Courier New', monospace" font-size="${fontSize}" font-weight="900" transform="rotate(${angle} ${x} ${y})" letter-spacing="1">${escapeXml(
      ch
    )}</text>`;
  });

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FFF7ED" />
      <stop offset="50%" stop-color="#F8FAFC" />
      <stop offset="100%" stop-color="#FFEDD5" />
    </linearGradient>
  </defs>
  <rect width="${width}" height="${height}" rx="12" fill="url(#bg)" stroke="#CBD5E1" stroke-width="1.5" />
  ${dots.join("")}
  ${curves.join("")}
  ${chars.join("")}
</svg>`;

  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}

export interface CaptchaChallenge {
  imageUrl: string;
  token: string;
  expiresAt: number;
}

export function createCaptchaChallenge(): CaptchaChallenge {
  const text = generateCaptchaText(6);
  const nonce = crypto.randomBytes(12).toString("hex");
  const expiresAt = Date.now() + CAPTCHA_TTL_MS;
  const answerHash = hashAnswer(text, nonce);

  const payload = Buffer.from(
    JSON.stringify({ n: nonce, h: answerHash, exp: expiresAt }),
    "utf8"
  ).toString("base64url");
  const sig = crypto
    .createHmac("sha256", getCaptchaSecret())
    .update(payload)
    .digest("base64url");

  return {
    imageUrl: buildCaptchaSvgDataUrl(text),
    token: `${payload}.${sig}`,
    expiresAt,
  };
}

export function verifyCaptchaChallenge(token?: string, userAnswer?: string): boolean {
  if (!token || !userAnswer) return false;
  const parts = String(token).split(".");
  if (parts.length !== 2) return false;
  const [payload, providedSig] = parts;
  if (!payload || !providedSig) return false;

  const expectedSig = crypto
    .createHmac("sha256", getCaptchaSecret())
    .update(payload)
    .digest("base64url");

  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return false;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      n?: string;
      h?: string;
      exp?: number;
    };
    if (!parsed.n || !parsed.h || typeof parsed.exp !== "number") return false;
    if (Date.now() > parsed.exp) return false;

    const actualHash = hashAnswer(userAnswer, parsed.n);
    const aBuf = Buffer.from(actualHash, "utf8");
    const bBuf = Buffer.from(parsed.h, "utf8");
    return aBuf.length === bBuf.length && crypto.timingSafeEqual(aBuf, bBuf);
  } catch {
    return false;
  }
}

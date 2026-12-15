import fs from "fs";
import path from "path";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, PDFImage, PDFPage, StandardFonts, rgb } from "pdf-lib";
import { formatDigitalTimestampIst } from "@/lib/digitalSignature";
import {
  COMPANY_RULES_SECTIONS,
  DEFAULT_OFFER_VALIDITY_WORKING_DAYS,
  DEFAULT_OFFICE_LOCATION,
  KRUNAL_SIGNATORY_NAME,
  KRUNAL_SIGNATORY_TITLE,
  NEXGEN_ENTITY_NAME,
  resolveOfferExpiryIso,
} from "@/lib/offerValidity";
import type { OfferLetterRecord, WarningLetterRecord } from "@/lib/types";

const PAGE_W = 595.28; // A4 portrait
const PAGE_H = 841.89;
const MARGIN = 42;
const CONTENT_W = PAGE_W - MARGIN * 2;

const COLOR_ORANGE = rgb(0.953, 0.435, 0.129); // Official Letterhead Orange (#F36F21)
const COLOR_INK = rgb(0.071, 0.071, 0.078); // #121214
const COLOR_SLATE = rgb(0.22, 0.24, 0.28);
const COLOR_MUTED = rgb(0.45, 0.48, 0.53);
const COLOR_BORDER = rgb(0.86, 0.88, 0.91);
const COLOR_SOFT_BG = rgb(0.976, 0.98, 0.988);
const COLOR_EMERALD = rgb(0.02, 0.56, 0.39);
const COLOR_EMERALD_BG = rgb(0.94, 0.99, 0.96);
const COLOR_ROSE = rgb(0.75, 0.07, 0.24);
const COLOR_ROSE_BG = rgb(1, 0.95, 0.96);
const COLOR_WHITE = rgb(1, 1, 1);

const LETTERHEAD_ENTITY_NAME = "Nexgen Consumer Electronics Pvt. Ltd.";

function pdfSafe(value: unknown): string {
  return String(value ?? "")
    .replace(/₹/g, "INR ")
    .replace(/→/g, "->")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[—–]/g, "-")
    .replace(/•/g, "|")
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function readPublicAssetBytes(filename: string): Uint8Array | null {
  try {
    const p = path.join(process.cwd(), "public", filename);
    if (fs.existsSync(p)) return new Uint8Array(fs.readFileSync(p));
  } catch {
    // Non-fatal
  }
  return null;
}

async function embedOfferAptosFonts(doc: PDFDocument) {
  const regularBytes = readPublicAssetBytes("fonts/Aptos.ttf");
  const boldBytes = readPublicAssetBytes("fonts/Aptos-Bold.ttf");
  const italicBytes = readPublicAssetBytes("fonts/Aptos-Italic.ttf");

  if (regularBytes && boldBytes && italicBytes) {
    try {
      doc.registerFontkit(fontkit as unknown as Parameters<PDFDocument["registerFontkit"]>[0]);
      const regular = await doc.embedFont(regularBytes, { subset: true });
      const bold = await doc.embedFont(boldBytes, { subset: true });
      const italic = await doc.embedFont(italicBytes, { subset: true });
      return { regular, bold, italic, family: "Aptos" as const };
    } catch {
      // Fallback below if TTF embedding fails
    }
  }

  return {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    italic: await doc.embedFont(StandardFonts.HelveticaOblique),
    family: "HelveticaFallback" as const,
  };
}

async function embedSignatureImage(doc: PDFDocument, dataUrl?: string): Promise<PDFImage | null> {
  if (!dataUrl || !dataUrl.includes("base64,")) return null;
  try {
    const [meta, b64] = dataUrl.split("base64,");
    if (!b64) return null;
    const bytes = Uint8Array.from(Buffer.from(b64, "base64"));
    if (/image\/png/i.test(meta)) {
      return await doc.embedPng(bytes);
    }
    return await doc.embedJpg(bytes);
  } catch {
    return null;
  }
}

function drawWrappedText(
  page: PDFPage,
  text: string,
  x: number,
  startY: number,
  maxWidth: number,
  font: { measure: (s: string) => number; ref: any },
  size: number,
  color = COLOR_SLATE,
  lineHeight = 14
): number {
  const paragraphs = String(text ?? "").split(/\r?\n/);
  let y = startY;
  for (const rawPara of paragraphs) {
    const safePara = pdfSafe(rawPara);
    if (!safePara) {
      y -= lineHeight * 0.65;
      continue;
    }
    const words = safePara.split(" ");
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.measure(candidate) <= maxWidth) {
        line = candidate;
      } else {
        if (line) {
          page.drawText(line, { x, y, size, font: font.ref, color });
          y -= lineHeight;
        }
        line = word;
      }
    }
    if (line) {
      page.drawText(line, { x, y, size, font: font.ref, color });
      y -= lineHeight;
    }
    y -= 2;
  }
  return y;
}

/**
 * Draws the official Droxcare Letterhead matching the attached PDF template:
 * - Top-left contact details with orange markers
 * - Top-right Droxcare emblem + bold wordmark
 * - Centered subtle light-gray Droxcare watermark
 * - Bottom solid orange strip + right-aligned "Nexgen Consumer Electronics Pvt. Ltd." above it
 * - Left-aligned digital seal verification URL above the orange strip
 */
async function drawOfficialDroxcareLetterhead(
  doc: PDFDocument,
  page: PDFPage,
  fonts: { regular: any; bold: any; italic: any },
  verificationCode: string,
  sealHash: string,
  logoBytes?: Uint8Array | null,
  footerEntityName?: string
) {
  // 1. Center Watermark behind letter content (preserve uploaded 627x551 ratio)
  const wmBytes = readPublicAssetBytes("droxcare-watermark.png");
  if (wmBytes) {
    try {
      const wmImg = await doc.embedPng(wmBytes);
      const wmDims = wmImg.scaleToFit(245, 220);
      page.drawImage(wmImg, {
        x: (PAGE_W - wmDims.width) / 2,
        y: (PAGE_H - wmDims.height) / 2 + 12,
        width: wmDims.width,
        height: wmDims.height,
        opacity: 0.78,
      });
    } catch {
      // Non-fatal
    }
  }

  // 2. Top Official Droxcare Letterhead Banner (exact uploaded artwork) with vector fallback
  let renderedHeaderBanner = false;
  const headerBannerBytes = readPublicAssetBytes("droxcare-letterhead-header.png");
  if (headerBannerBytes) {
    try {
      const bannerImg = await doc.embedPng(headerBannerBytes);
      const bannerDims = bannerImg.scaleToFit(PAGE_W - 44, 96);
      page.drawImage(bannerImg, {
        x: (PAGE_W - bannerDims.width) / 2,
        y: PAGE_H - 8 - bannerDims.height,
        width: bannerDims.width,
        height: bannerDims.height,
      });
      renderedHeaderBanner = true;
    } catch {
      // Fallback to vector letterhead below
    }
  }

  if (!renderedHeaderBanner) {
    const topY = PAGE_H - 44;
    const iconX = MARGIN;
    const textX = MARGIN + 15;

    // Pin marker + 2-line address
    page.drawCircle({ x: iconX + 4, y: topY - 2, size: 3.2, borderColor: COLOR_ORANGE, borderWidth: 1.2 });
    page.drawCircle({ x: iconX + 4, y: topY - 2, size: 1.1, color: COLOR_ORANGE });
    page.drawText("603, 9 Business Bay, Behind Evershine Mall,", {
      x: textX,
      y: topY - 4,
      size: 8.5,
      font: fonts.regular,
      color: COLOR_INK,
    });
    page.drawText("Mindspace, Malad West 400064, Mumbai, MH", {
      x: textX,
      y: topY - 16,
      size: 8.5,
      font: fonts.regular,
      color: COLOR_INK,
    });

    // Envelope icon + email
    const envY = topY - 29;
    page.drawRectangle({
      x: iconX + 0.5,
      y: envY - 1,
      width: 7.5,
      height: 5.5,
      borderColor: COLOR_ORANGE,
      borderWidth: 0.9,
    });
    page.drawLine({
      start: { x: iconX + 0.5, y: envY + 4.5 },
      end: { x: iconX + 4.25, y: envY + 1.5 },
      thickness: 0.8,
      color: COLOR_ORANGE,
    });
    page.drawLine({
      start: { x: iconX + 8, y: envY + 4.5 },
      end: { x: iconX + 4.25, y: envY + 1.5 },
      thickness: 0.8,
      color: COLOR_ORANGE,
    });
    page.drawText("info@droxcare.com", {
      x: textX,
      y: envY,
      size: 8.5,
      font: fonts.regular,
      color: COLOR_INK,
    });

    // Globe icon + website
    const webY = topY - 42;
    page.drawCircle({
      x: iconX + 4.2,
      y: webY + 2.5,
      size: 3.6,
      borderColor: COLOR_ORANGE,
      borderWidth: 0.9,
    });
    page.drawLine({
      start: { x: iconX + 0.7, y: webY + 2.5 },
      end: { x: iconX + 7.7, y: webY + 2.5 },
      thickness: 0.7,
      color: COLOR_ORANGE,
    });
    page.drawText("www.droxcare.com", {
      x: textX,
      y: webY,
      size: 8.5,
      font: fonts.regular,
      color: COLOR_INK,
    });

    // 3. Top-Right Droxcare Mark + Bold Wordmark
    const wordmark = "Droxcare";
    const wordW = fonts.bold.widthOfTextAtSize(wordmark, 16);
    const blockCenterX = PAGE_W - MARGIN - wordW / 2;

    const resolvedLogo = logoBytes ?? readPublicAssetBytes("droxcare-logo.png");
    if (resolvedLogo) {
      try {
        const logoImg = await doc.embedPng(resolvedLogo);
        const logoSize = 36;
        page.drawImage(logoImg, {
          x: blockCenterX - logoSize / 2,
          y: PAGE_H - 72,
          width: logoSize,
          height: logoSize,
        });
      } catch {
        // Non-fatal
      }
    }
    page.drawText(wordmark, {
      x: PAGE_W - MARGIN - wordW,
      y: PAGE_H - 90,
      size: 16,
      font: fonts.bold,
      color: COLOR_INK,
    });
  }

  // Subtle horizontal divider separating letterhead header from letter content
  page.drawLine({
    start: { x: MARGIN, y: PAGE_H - 110 },
    end: { x: PAGE_W - MARGIN, y: PAGE_H - 110 },
    thickness: 0.8,
    color: COLOR_BORDER,
  });

  // 4. Bottom Solid Orange Strip + Right-Aligned Entity Name Right Above Orange Line
  const barH = 18;
  page.drawRectangle({
    x: 0,
    y: 0,
    width: PAGE_W,
    height: barH,
    color: COLOR_ORANGE,
  });

  // Fine hairline & Entity name right-aligned right above the orange line
  const resolvedEntityFooter = pdfSafe(footerEntityName || LETTERHEAD_ENTITY_NAME);
  const entityW = fonts.bold.widthOfTextAtSize(resolvedEntityFooter, 9);
  page.drawText(resolvedEntityFooter, {
    x: PAGE_W - MARGIN - entityW,
    y: barH + 9,
    size: 9,
    font: fonts.bold,
    color: COLOR_INK,
  });

  // Left-aligned portal cryptographic seal verification info right above the orange line
  const baseUrl = (process.env.NEXT_PUBLIC_BASE_URL || "https://hrdroxcare.vercel.app").replace(
    /\/$/,
    ""
  );
  page.drawText(
    pdfSafe(`Digital Seal: ${verificationCode}  |  Hash: ${sealHash.slice(0, 12)}`),
    { x: MARGIN, y: barH + 17, size: 7.5, font: fonts.bold, color: COLOR_SLATE }
  );
  page.drawText(pdfSafe(`Verify online: ${baseUrl}/verify?code=${verificationCode}`), {
    x: MARGIN,
    y: barH + 7,
    size: 7.2,
    font: fonts.regular,
    color: COLOR_MUTED,
  });
}

/**
 * Renders an authentic Adobe/DocuSign-style cryptographic signature card on the PDF.
 */
async function drawDigitalSignatureCard(
  doc: PDFDocument,
  page: PDFPage,
  fonts: { regular: any; bold: any; italic: any },
  opts: {
    x: number;
    topY: number;
    width: number;
    height: number;
    headerLabel: string;
    isVerifiedSigned: boolean;
    signatoryName: string;
    signatoryTitle: string;
    signatureUrl?: string;
    certId?: string;
    signedAtIso?: string;
    pendingText?: string;
  }
) {
  const { x, topY, width, height, isVerifiedSigned } = opts;

  page.drawRectangle({
    x,
    y: topY - height,
    width,
    height,
    color: isVerifiedSigned ? COLOR_EMERALD_BG : COLOR_WHITE,
    borderColor: isVerifiedSigned ? COLOR_EMERALD : COLOR_BORDER,
    borderWidth: isVerifiedSigned ? 1.1 : 0.9,
  });

  // Card Top Ribbon
  page.drawRectangle({
    x,
    y: topY - 20,
    width,
    height: 20,
    color: isVerifiedSigned ? COLOR_EMERALD : COLOR_SOFT_BG,
  });
  page.drawText(pdfSafe(opts.headerLabel), {
    x: x + 9,
    y: topY - 13,
    size: 7.5,
    font: fonts.bold,
    color: isVerifiedSigned ? COLOR_WHITE : COLOR_MUTED,
  });

  if (isVerifiedSigned) {
    const validLabel = "VALID SIGNATURE";
    const validW = fonts.bold.widthOfTextAtSize(validLabel, 6.8);
    page.drawText(validLabel, {
      x: x + width - validW - 9,
      y: topY - 13,
      size: 6.8,
      font: fonts.bold,
      color: COLOR_WHITE,
    });
  }

  if (!isVerifiedSigned) {
    page.drawText(pdfSafe(opts.pendingText || "Awaiting Candidate Approval & Signature"), {
      x: x + 10,
      y: topY - 56,
      size: 8.5,
      font: fonts.bold,
      color: COLOR_MUTED,
    });
    page.drawText("Complete signing via your HRIS Portal Offer Link", {
      x: x + 10,
      y: topY - 73,
      size: 7.8,
      font: fonts.regular,
      color: COLOR_ORANGE,
    });
    return;
  }

  // Signature Visual Area (top half inside card)
  const sigImg = await embedSignatureImage(doc, opts.signatureUrl);
  if (sigImg) {
    const dims = sigImg.scaleToFit(width - 28, 36);
    page.drawImage(sigImg, {
      x: x + 10,
      y: topY - 62 + (36 - dims.height) / 2,
      width: dims.width,
      height: dims.height,
    });
  } else {
    // Clean executive cursive-style fallback when admin hasn't drawn a bitmap specimen yet
    page.drawText(pdfSafe(opts.signatoryName), {
      x: x + 10,
      y: topY - 48,
      size: 13.5,
      font: fonts.italic,
      color: COLOR_INK,
    });
  }

  // Thin rule separating graphic signature & cryptographic stamp
  page.drawLine({
    start: { x: x + 9, y: topY - 68 },
    end: { x: x + width - 9, y: topY - 68 },
    thickness: 0.6,
    color: COLOR_BORDER,
  });

  // Cryptographic Stamp Details
  page.drawText(pdfSafe(`Digitally signed by ${opts.signatoryName}`), {
    x: x + 10,
    y: topY - 80,
    size: 8,
    font: fonts.bold,
    color: COLOR_INK,
    maxWidth: width - 20,
  });
  page.drawText(pdfSafe(`${opts.signatoryTitle}`), {
    x: x + 10,
    y: topY - 91,
    size: 7.3,
    font: fonts.regular,
    color: COLOR_SLATE,
    maxWidth: width - 20,
  });
  page.drawText(pdfSafe(`Org: ${LETTERHEAD_ENTITY_NAME}`), {
    x: x + 10,
    y: topY - 101,
    size: 7,
    font: fonts.regular,
    color: COLOR_MUTED,
    maxWidth: width - 20,
  });
  page.drawText(
    pdfSafe(
      `Cert: ${opts.certId || "VERIFIED"} | ${formatDigitalTimestampIst(opts.signedAtIso)}`
    ),
    {
      x: x + 10,
      y: topY - 112,
      size: 6.8,
      font: fonts.regular,
      color: COLOR_EMERALD,
      maxWidth: width - 20,
    }
  );
}

function formatLongOfferDate(isoOrYmd?: string): string {
  if (!isoOrYmd) return "";
  const d = new Date(isoOrYmd);
  if (Number.isNaN(d.getTime())) return String(isoOrYmd);
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "long",
    year: "numeric",
  }).format(d);
}

function drawCompanyRubberStamp(
  page: PDFPage,
  fonts: { regular: any; bold: any },
  centerX: number,
  centerY: number
) {
  const stampColor = rgb(0.16, 0.2, 0.28);
  page.drawCircle({
    x: centerX,
    y: centerY,
    size: 24,
    borderColor: stampColor,
    borderWidth: 1.4,
    opacity: 0.72,
  });
  page.drawCircle({
    x: centerX,
    y: centerY,
    size: 16.5,
    borderColor: stampColor,
    borderWidth: 0.7,
    opacity: 0.68,
  });

  const topTxt = "NEXGEN";
  const midTxt = "MUMBAI";
  const botTxt = "SERVICES P. LTD.";
  page.drawText(topTxt, {
    x: centerX - fonts.bold.widthOfTextAtSize(topTxt, 5.2) / 2,
    y: centerY + 18.2,
    size: 5.2,
    font: fonts.bold,
    color: stampColor,
    opacity: 0.78,
  });
  page.drawText(midTxt, {
    x: centerX - fonts.bold.widthOfTextAtSize(midTxt, 5.5) / 2,
    y: centerY - 2,
    size: 5.5,
    font: fonts.bold,
    color: stampColor,
    opacity: 0.78,
  });
  page.drawText(botTxt, {
    x: centerX - fonts.bold.widthOfTextAtSize(botTxt, 4.3) / 2,
    y: centerY - 21.5,
    size: 4.3,
    font: fonts.bold,
    color: stampColor,
    opacity: 0.78,
  });
}

function drawRichRuns(
  page: PDFPage,
  runs: Array<{ text: string; font: any }>,
  x: number,
  startY: number,
  maxWidth: number,
  size: number,
  color = COLOR_INK,
  lineHeight = 15
): number {
  const tokens: Array<{ word: string; font: any }> = [];
  for (const r of runs) {
    const clean = pdfSafe(r.text);
    if (!clean) continue;
    clean.split(" ").forEach((w) => {
      if (w) tokens.push({ word: w, font: r.font });
    });
  }
  const spaceW = runs[0]?.font.widthOfTextAtSize(" ", size) || 3;
  let y = startY;
  let line: Array<{ word: string; font: any }> = [];
  let lineW = 0;

  const flush = () => {
    let cx = x;
    for (let i = 0; i < line.length; i++) {
      const tok = line[i];
      page.drawText(tok.word, { x: cx, y, size, font: tok.font, color });
      cx += tok.font.widthOfTextAtSize(tok.word, size) + spaceW;
    }
    y -= lineHeight;
    line = [];
    lineW = 0;
  };

  for (const tok of tokens) {
    const ww = tok.font.widthOfTextAtSize(tok.word, size);
    const added = line.length > 0 ? spaceW + ww : ww;
    if (line.length > 0 && lineW + added > maxWidth) {
      flush();
    }
    line.push(tok);
    lineW += line.length > 1 ? spaceW + ww : ww;
  }
  if (line.length > 0) flush();
  return y;
}

/**
 * Generates a formal 2-page A4 Offer Letter PDF in Aptos font on the Droxcare Letterhead:
 * - Page 1: Spacious Offer Letter matching company stationery (NEXGEN entity shown in footer & sign-off)
 * - Page 2: Company Rules, Policies & Code of Conduct
 */
export async function createOfferLetterPdfBytes(
  offer: OfferLetterRecord,
  logoBytes?: Uint8Array | null
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page1 = doc.addPage([PAGE_W, PAGE_H]);

  // Official Microsoft Aptos font family (regular, bold, italic)
  const { regular, bold, italic } = await embedOfferAptosFonts(doc);

  await drawOfficialDroxcareLetterhead(
    doc,
    page1,
    { regular, bold, italic },
    offer.verificationCode,
    offer.sealHash,
    logoBytes,
    NEXGEN_ENTITY_NAME
  );

  const isSigned = offer.status === "signed" || Boolean(offer.employeeSignedAt);
  const isIntern = offer.employmentType === "intern";
  const issueDateDisplay = formatLongOfferDate(offer.createdAt || new Date().toISOString());
  const expiryDateDisplay = formatLongOfferDate(resolveOfferExpiryIso(offer));
  const dojDisplay = formatLongOfferDate(offer.dateOfJoining) || offer.dateOfJoining || "As scheduled";
  const refNo = offer.refNumber || offer.verificationCode;
  const officeLocation = offer.officeLocation || DEFAULT_OFFICE_LOCATION;
  const candidateAddr =
    offer.candidateAddress && offer.candidateAddress !== offer.employeeEmail
      ? offer.candidateAddress
      : "";
  const designation = offer.designation || (isIntern ? "Intern" : "Associate");
  const validDays = offer.workingDaysValidity || DEFAULT_OFFER_VALIDITY_WORKING_DAYS;
  const annualCtcAmt = isIntern
    ? Math.round(Number(offer.stipend ?? offer.grossSalary) || 0) * 12
    : Math.round(Number(offer.annualCtc) || 0);
  const monthlyStipend = Math.round(Number(offer.stipend ?? offer.grossSalary) || 0);
  const hasCustom = Boolean(offer.customClauses && offer.customClauses.trim());
  const needsCompact = Boolean(candidateAddr && hasCustom);

  const lx = MARGIN + 6;
  const textW = CONTENT_W - 12;
  let y = PAGE_H - 128;

  // Clean Ref. No. & Date (matches classic letter — no Temporary Employee ID printed on offer letter)
  const drawLabelValue = (label: string, val: string, gap = 18) => {
    const lSafe = pdfSafe(label);
    const vSafe = pdfSafe(val);
    page1.drawText(lSafe, { x: lx, y, size: 10.6, font: bold, color: COLOR_INK });
    const lw = bold.widthOfTextAtSize(lSafe, 10.6);
    page1.drawText(` ${vSafe}`, {
      x: lx + lw,
      y,
      size: 10.6,
      font: regular,
      color: COLOR_INK,
    });
    y -= gap;
  };

  drawLabelValue("Ref. No.:", refNo, needsCompact ? 15 : 18);
  drawLabelValue("Date:", issueDateDisplay, candidateAddr ? (needsCompact ? 18 : 22) : 28);

  if (candidateAddr) {
    page1.drawText("To,", { x: lx, y, size: 10.4, font: bold, color: COLOR_INK });
    y -= 14;
    page1.drawText(pdfSafe(offer.employeeName), {
      x: lx,
      y,
      size: 10.4,
      font: bold,
      color: COLOR_INK,
    });
    y -= 14;
    y = drawWrappedText(
      page1,
      candidateAddr,
      lx,
      y,
      textW,
      { measure: (s) => regular.widthOfTextAtSize(s, 10), ref: regular },
      10,
      COLOR_INK,
      14
    );
    y -= needsCompact ? 6 : 10;
  }

  page1.drawText(pdfSafe(`Dear ${offer.employeeName},`), {
    x: lx,
    y,
    size: 10.8,
    font: regular,
    color: COLOR_INK,
  });
  y -= needsCompact ? 20 : 25;

  y = drawRichRuns(
    page1,
    [
      {
        text: isIntern
          ? "With reference to your interview, we are pleased to offer you the internship position of"
          : "With reference to your interview, we are pleased to offer you the position of",
        font: regular,
      },
      { text: designation, font: bold },
      { text: `at our ${officeLocation} office.`, font: regular },
    ],
    lx,
    y,
    textW,
    10.6,
    COLOR_INK,
    needsCompact ? 14.5 : 16
  );

  y -= needsCompact ? 10 : 14;
  page1.drawText("Your employment will be subject to the following terms:", {
    x: lx,
    y,
    size: 10.6,
    font: regular,
    color: COLOR_INK,
  });
  y -= needsCompact ? 18 : 23;

  // Comprehensive Corporate Terms & Offer Matter (Page 1)
  const monthlyGrossAmt = Math.round(Number(offer.grossSalary) || 0);
  const basicAmt = Math.round(Number(offer.basicSalary) || 0);
  const hraAmt = Math.round(Number(offer.hra) || 0);
  const otherAmt = Math.round(Number(offer.otherAllowances) || 0);
  const listItems: Array<{ num: string; label: string; value: string }> = [
    {
      num: "1.",
      label: "Designation & Department:",
      value: `${designation}${offer.department ? `, ${offer.department} Department` : ""}, based at our ${officeLocation} office.`,
    },
    {
      num: "2.",
      label: "Date of Joining:",
      value: `${dojDisplay} (You are requested to report at 10:00 AM with original KYC and educational credentials for verification.)`,
    },
    isIntern
      ? {
          num: "3.",
          label: "Monthly Stipend:",
          value: `Rs.${monthlyStipend.toLocaleString("en-IN")}/- per month (pro-rated as per verified attendance).`,
        }
      : {
          num: "3.",
          label: "Compensation & Annual CTC:",
          value: `Rs.${annualCtcAmt.toLocaleString("en-IN")}/- per annum (Monthly Gross: Rs.${monthlyGrossAmt.toLocaleString("en-IN")}/- | Basic: Rs.${basicAmt.toLocaleString("en-IN")}/-, HRA: Rs.${hraAmt.toLocaleString("en-IN")}/-, Allowances: Rs.${otherAmt.toLocaleString("en-IN")}/-).`,
        },
    {
      num: "4.",
      label: "Probation Period:",
      value:
        "Six (6) months from the date of joining. Confirmation of regular employment shall be subject to satisfactory performance, punctuality, and conduct review.",
    },
    {
      num: "5.",
      label: "Working Hours & Biometric Attendance:",
      value:
        "You will adhere to assigned office timings and record daily attendance on the company biometric/HRIS system. Salary is processed on the 5th of each following month subject to applicable statutory deductions (TDS / PT).",
    },
    {
      num: "6.",
      label: "Confidentiality & Code of Conduct:",
      value:
        "You shall maintain strict confidentiality regarding client data, pricing, intellectual property, and salary terms during and after service, and abide by all company policies detailed on Page 2.",
    },
    {
      num: "7.",
      label: "Offer Validity & Final Approval:",
      value: `This offer remains valid for ${validDays} working days from issuance (until ${expiryDateDisplay}). Employment activation is subject to digital acceptance and final HR signatory approval.`,
    },
  ];

  if (hasCustom) {
    listItems.push({
      num: "8.",
      label: "Additional Terms:",
      value: offer.customClauses!.trim(),
    });
  }

  const numX = lx + 16;
  const itemTextX = lx + 34;
  const itemMaxW = textW - 36;
  const bodySize = needsCompact ? 9.4 : hasCustom || candidateAddr ? 9.8 : 10.1;
  const bodyLead = needsCompact ? 13.4 : hasCustom || candidateAddr ? 14.4 : 15.2;
  const clauseGap = needsCompact ? 3.5 : hasCustom || candidateAddr ? 4.5 : 6;

  for (const item of listItems) {
    page1.drawText(item.num, { x: numX, y, size: bodySize, font: bold, color: COLOR_INK });
    y = drawRichRuns(
      page1,
      [
        { text: item.label, font: bold },
        { text: item.value, font: regular },
      ],
      itemTextX,
      y,
      itemMaxW,
      bodySize,
      COLOR_INK,
      bodyLead
    );
    y -= clauseGap;
  }

  y -= needsCompact ? 7 : 11;
  y = drawWrappedText(
    page1,
    "Kindly review the Company Rules & Policies on Page 2 and submit your digital acceptance within the validity window as confirmation of your agreement to these terms.",
    lx,
    y,
    textW,
    { measure: (s) => regular.widthOfTextAtSize(s, bodySize), ref: regular },
    bodySize,
    COLOR_INK,
    bodyLead
  );
  y -= needsCompact ? 4 : 7;
  y = drawWrappedText(
    page1,
    "We are delighted to welcome you to our organization and look forward to a mutually rewarding and successful professional journey with us.",
    lx,
    y,
    textW,
    { measure: (s) => regular.widthOfTextAtSize(s, bodySize), ref: regular },
    bodySize,
    COLOR_INK,
    bodyLead
  );

  // Authorized Signatory Block — directly follows the closing paragraph with comfortable breathing room
  y -= needsCompact ? 16 : 21;
  page1.drawText(pdfSafe(`For ${NEXGEN_ENTITY_NAME}`), {
    x: lx,
    y,
    size: 10.4,
    font: bold,
    color: COLOR_INK,
  });

  const stampCenterY = y - 32;
  const realKrunalSigBytes = readPublicAssetBytes("krunal-signature.png");
  const realStampBytes = readPublicAssetBytes("nexgen-stamp.png");

  let sigDrawn = false;
  if (realKrunalSigBytes) {
    try {
      const krunalImg = await doc.embedPng(realKrunalSigBytes);
      const dims = krunalImg.scaleToFit(68, 48);
      page1.drawImage(krunalImg, {
        x: lx,
        y: stampCenterY - dims.height / 2,
        width: dims.width,
        height: dims.height,
      });
      sigDrawn = true;
    } catch {
      // Fallback below
    }
  }
  if (!sigDrawn) {
    const adminSigImg = await embedSignatureImage(doc, offer.adminSignatureUrl);
    if (adminSigImg) {
      const dims = adminSigImg.scaleToFit(120, 36);
      page1.drawImage(adminSigImg, {
        x: lx,
        y: stampCenterY - dims.height / 2,
        width: dims.width,
        height: dims.height,
      });
    } else {
      page1.drawText(pdfSafe(offer.adminSignatoryName || KRUNAL_SIGNATORY_NAME), {
        x: lx,
        y: stampCenterY - 4,
        size: 13,
        font: italic,
        color: COLOR_INK,
      });
    }
  }

  let stampDrawn = false;
  if (realStampBytes) {
    try {
      const stampImg = await doc.embedPng(realStampBytes);
      const sDims = stampImg.scaleToFit(52, 52);
      page1.drawImage(stampImg, {
        x: lx + 28,
        y: stampCenterY - sDims.height / 2 + 2,
        width: sDims.width,
        height: sDims.height,
      });
      stampDrawn = true;
    } catch {
      // Fallback below
    }
  }
  if (!stampDrawn) {
    drawCompanyRubberStamp(page1, { regular, bold }, lx + 72, stampCenterY);
  }

  y -= 66;
  page1.drawText(pdfSafe(offer.adminSignatoryName || KRUNAL_SIGNATORY_NAME), {
    x: lx,
    y,
    size: 10.4,
    font: bold,
    color: COLOR_INK,
  });
  y -= 14;
  page1.drawText(pdfSafe(offer.adminSignatoryTitle || KRUNAL_SIGNATORY_TITLE), {
    x: lx,
    y,
    size: 10,
    font: italic,
    color: COLOR_INK,
  });

  // Candidate Acceptance Block placed safely above footer
  y -= needsCompact ? 18 : 24;
  page1.drawText("Candidate Acceptance", {
    x: lx,
    y,
    size: 10.4,
    font: bold,
    color: COLOR_INK,
  });

  if (isSigned) {
    const empSigImg = await embedSignatureImage(doc, offer.employeeSignatureDataUrl);
    if (empSigImg) {
      const dims = empSigImg.scaleToFit(135, 24);
      page1.drawImage(empSigImg, {
        x: lx + 64,
        y: y - 24,
        width: dims.width,
        height: dims.height,
      });
    }
    y -= 24;
    page1.drawText("Signature: __________________________", {
      x: lx,
      y,
      size: 10,
      font: regular,
      color: COLOR_INK,
    });
    page1.drawText(
      pdfSafe(`(${offer.employeeSignatureName || offer.employeeName})`),
      { x: lx + 215, y, size: 9.2, font: italic, color: COLOR_SLATE }
    );
    y -= 16;
    page1.drawText(
      pdfSafe(`Date: ${formatDigitalTimestampIst(offer.employeeSignedAt)}`),
      { x: lx, y, size: 10, font: regular, color: COLOR_INK }
    );
  } else {
    y -= 19;
    page1.drawText("Signature: ___________________________", {
      x: lx,
      y,
      size: 10,
      font: regular,
      color: COLOR_INK,
    });
    y -= 16;
    page1.drawText("Date: _______________________________", {
      x: lx,
      y,
      size: 10,
      font: regular,
      color: COLOR_INK,
    });
  }

  // =====================================================================
  // PAGE 2: COMPANY RULES, POLICIES & CODE OF CONDUCT
  // (Aptos font matching Page 1; generous vertical spacing)
  // =====================================================================
  const page2 = doc.addPage([PAGE_W, PAGE_H]);
  await drawOfficialDroxcareLetterhead(
    doc,
    page2,
    { regular, bold, italic },
    offer.verificationCode,
    offer.sealHash,
    logoBytes,
    NEXGEN_ENTITY_NAME
  );

  let y2 = PAGE_H - 130;
  const rulesTitle = "COMPANY RULES, EMPLOYMENT POLICIES & CODE OF CONDUCT";
  page2.drawText(rulesTitle, {
    x: lx,
    y: y2,
    size: 11.4,
    font: bold,
    color: COLOR_INK,
  });
  page2.drawLine({
    start: { x: lx, y: y2 - 4 },
    end: { x: lx + bold.widthOfTextAtSize(rulesTitle, 11.4), y: y2 - 4 },
    thickness: 0.8,
    color: COLOR_INK,
  });

  y2 -= 20;
  page2.drawText(
    pdfSafe(`Ref. No.: ${refNo}   |   Date: ${issueDateDisplay}`),
    { x: lx, y: y2, size: 9.5, font: regular, color: COLOR_SLATE }
  );

  y2 -= 26;
  for (const rule of COMPANY_RULES_SECTIONS) {
    page2.drawText(pdfSafe(`${rule.number}.  ${rule.title}`), {
      x: lx,
      y: y2,
      size: 10.4,
      font: bold,
      color: COLOR_INK,
    });
    y2 -= 16;
    y2 = drawWrappedText(
      page2,
      rule.body,
      lx + 16,
      y2,
      textW - 18,
      { measure: (s) => regular.widthOfTextAtSize(s, 9.8), ref: regular },
      9.8,
      COLOR_INK,
      14.6
    );
    y2 -= 14;
  }

  // Placed directly after the last policy paragraph ends (keeping Designation & Acceptance right below)
  y2 -= 12;
  page2.drawLine({
    start: { x: lx, y: y2 + 6 },
    end: { x: PAGE_W - MARGIN - 6, y: y2 + 6 },
    thickness: 0.6,
    color: COLOR_BORDER,
  });
  y2 -= 10;
  page2.drawText("Candidate Declaration & Policy Acceptance", {
    x: lx,
    y: y2,
    size: 10.4,
    font: bold,
    color: COLOR_INK,
  });
  y2 -= 16;
  y2 = drawWrappedText(
    page2,
    isSigned
      ? `I have read and accepted the Company Rules & Code of Conduct above. Digitally signed by ${offer.employeeSignatureName || offer.employeeName} on ${formatDigitalTimestampIst(offer.employeeSignedAt)}.`
      : "I hereby confirm that I have read, understood, and agree to abide by the above Company Rules & Policies.",
    lx,
    y2,
    textW,
    { measure: (s) => italic.widthOfTextAtSize(s, 9.8), ref: italic },
    9.8,
    COLOR_INK,
    14
  );
  y2 -= 16;
  page2.drawText(
    pdfSafe(`Issued By: ${offer.adminSignatoryName || KRUNAL_SIGNATORY_NAME} (${offer.adminSignatoryTitle || KRUNAL_SIGNATORY_TITLE})`),
    { x: lx, y: y2, size: 9.8, font: bold, color: COLOR_INK }
  );
  y2 -= 15;
  page2.drawText(
    pdfSafe(`Offered Role / Designation: ${designation}${offer.department ? ` (${offer.department})` : ""}`),
    { x: lx, y: y2, size: 9.8, font: regular, color: COLOR_INK }
  );
  y2 -= 20;
  if (!isSigned) {
    page2.drawText("Candidate Signature: _______________________          Date: ______________________", {
      x: lx,
      y: y2,
      size: 10,
      font: regular,
      color: COLOR_INK,
    });
  } else {
    page2.drawText(
      pdfSafe(`Accepted By: ${offer.employeeSignatureName || offer.employeeName}   |   Status: Digitally Signed`),
      { x: lx, y: y2, size: 9.8, font: bold, color: COLOR_SLATE }
    );
  }

  return await doc.save();
}

/**
 * Generates an official A4 Warning Letter PDF rendered on the Droxcare Letterhead
 * with Nexgen Consumer Electronics Pvt. Ltd. footer & Admin Digital Signature card.
 */
export async function createWarningLetterPdfBytes(
  warning: WarningLetterRecord,
  logoBytes?: Uint8Array | null
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([PAGE_W, PAGE_H]);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const italic = await doc.embedFont(StandardFonts.TimesRomanBoldItalic);

  await drawOfficialDroxcareLetterhead(
    doc,
    page,
    { regular, bold, italic },
    warning.verificationCode,
    warning.sealHash,
    logoBytes
  );

  let y = PAGE_H - 126;
  const issuedDate = (warning.issuedAt || new Date().toISOString()).slice(0, 10);

  page.drawText(pdfSafe(`Ref: ${warning.verificationCode}`), {
    x: MARGIN,
    y,
    size: 9,
    font: bold,
    color: COLOR_INK,
  });
  const issuedStr = pdfSafe(`Issued On: ${issuedDate}`);
  page.drawText(issuedStr, {
    x: PAGE_W - MARGIN - regular.widthOfTextAtSize(issuedStr, 9),
    y,
    size: 9,
    font: regular,
    color: COLOR_MUTED,
  });

  y -= 24;
  page.drawText(pdfSafe(warning.warningLevel.toUpperCase()), {
    x: MARGIN,
    y,
    size: 13.5,
    font: bold,
    color: COLOR_ROSE,
  });
  const badgeLabel = "OFFICIAL HR NOTICE";
  const badgeW = bold.widthOfTextAtSize(badgeLabel, 7.5) + 18;
  page.drawRectangle({
    x: PAGE_W - MARGIN - badgeW,
    y: y - 3,
    width: badgeW,
    height: 17,
    color: COLOR_ROSE,
  });
  page.drawText(badgeLabel, {
    x: PAGE_W - MARGIN - badgeW + 9,
    y: y + 2,
    size: 7.5,
    font: bold,
    color: COLOR_WHITE,
  });

  y -= 22;
  page.drawText(pdfSafe(`To: ${warning.employeeName}`), {
    x: MARGIN,
    y,
    size: 11,
    font: bold,
    color: COLOR_INK,
  });
  y -= 14;
  page.drawText(
    pdfSafe(
      `Emp Code: ${warning.employeeCode || "-"}  |  Role: ${warning.designation || "Employee"}  |  Dept: ${warning.department || "General"}`
    ),
    { x: MARGIN, y, size: 9, font: regular, color: COLOR_MUTED }
  );

  y -= 22;
  page.drawRectangle({
    x: MARGIN,
    y: y - 44,
    width: CONTENT_W,
    height: 44,
    color: COLOR_ROSE_BG,
    borderColor: rgb(0.95, 0.72, 0.76),
    borderWidth: 0.9,
  });
  page.drawText(pdfSafe(`Subject: ${warning.subject}`), {
    x: MARGIN + 12,
    y: y - 16,
    size: 9.8,
    font: bold,
    color: COLOR_ROSE,
    maxWidth: CONTENT_W - 24,
  });
  page.drawText(
    pdfSafe(
      `Incident Date: ${warning.incidentDate}${warning.deadlineDate ? `   |   Compliance / Review Deadline: ${warning.deadlineDate}` : ""}`
    ),
    { x: MARGIN + 12, y: y - 32, size: 8.8, font: regular, color: COLOR_INK }
  );

  y -= 64;
  page.drawText("Statement of Issue & Reason:", {
    x: MARGIN,
    y,
    size: 10,
    font: bold,
    color: COLOR_INK,
  });
  y -= 15;
  y = drawWrappedText(
    page,
    warning.reason,
    MARGIN,
    y,
    CONTENT_W,
    { measure: (s) => regular.widthOfTextAtSize(s, 9.5), ref: regular },
    9.5,
    COLOR_SLATE,
    14
  );

  if (warning.correctiveAction) {
    y -= 10;
    page.drawText("Required Corrective Action:", {
      x: MARGIN,
      y,
      size: 10,
      font: bold,
      color: COLOR_INK,
    });
    y -= 15;
    y = drawWrappedText(
      page,
      warning.correctiveAction,
      MARGIN,
      y,
      CONTENT_W,
      { measure: (s) => regular.widthOfTextAtSize(s, 9.5), ref: regular },
      9.5,
      COLOR_SLATE,
      14
    );
  }

  y -= 8;
  y = drawWrappedText(
    page,
    `A copy of this formal notice is maintained in your official ${LETTERHEAD_ENTITY_NAME} HR record. Repeated non-compliance may result in further disciplinary action.`,
    MARGIN,
    y,
    CONTENT_W,
    { measure: (s) => regular.widthOfTextAtSize(s, 9), ref: regular },
    9,
    COLOR_MUTED,
    13
  );

  // Digital Signature Cards
  const cardTop = Math.min(y - 12, 212);
  const cardH = 122;
  const boxW = (CONTENT_W - 14) / 2;

  await drawDigitalSignatureCard(doc, page, { regular, bold, italic }, {
    x: MARGIN,
    topY: cardTop,
    width: boxW,
    height: cardH,
    headerLabel: "ISSUED BY HR ADMINISTRATION",
    isVerifiedSigned: true,
    signatoryName: warning.adminSignatoryName || warning.issuedBy || "HR Administrator",
    signatoryTitle: warning.adminSignatoryTitle || "Authorized HR Signatory",
    signatureUrl: warning.adminSignatureUrl,
    certId: warning.adminSignatureCode || warning.verificationCode,
    signedAtIso: warning.issuedAt,
  });

  await drawDigitalSignatureCard(doc, page, { regular, bold, italic }, {
    x: MARGIN + boxW + 14,
    topY: cardTop,
    width: boxW,
    height: cardH,
    headerLabel: "EMPLOYEE ACKNOWLEDGEMENT",
    isVerifiedSigned: Boolean(warning.acknowledgedByEmployee && warning.acknowledgedAt),
    signatoryName: warning.employeeName,
    signatoryTitle: "Employee Receipt",
    certId: warning.verificationCode,
    signedAtIso: warning.acknowledgedAt,
    pendingText: "Pending Employee Acknowledgement",
  });

  return await doc.save();
}

import fs from "fs";
import path from "path";
import { PDFDocument, PDFImage, PDFPage, StandardFonts, rgb } from "pdf-lib";
import { formatDigitalTimestampIst } from "@/lib/digitalSignature";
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
  logoBytes?: Uint8Array | null
) {
  // 1. Center Watermark behind letter content
  const wmBytes = readPublicAssetBytes("droxcare-watermark.png");
  if (wmBytes) {
    try {
      const wmImg = await doc.embedPng(wmBytes);
      const wmSize = 215;
      page.drawImage(wmImg, {
        x: (PAGE_W - wmSize) / 2,
        y: (PAGE_H - wmSize) / 2 + 12,
        width: wmSize,
        height: wmSize,
        opacity: 0.35,
      });
    } catch {
      // Non-fatal
    }
  }

  // 2. Top-Left Address & Contact Info (matching uploaded letterhead)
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

  // 3. Top-Right Droxcare Mark + Bold Wordmark (matching uploaded letterhead)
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

  // Subtle horizontal divider separating letterhead header from letter content
  page.drawLine({
    start: { x: MARGIN, y: PAGE_H - 104 },
    end: { x: PAGE_W - MARGIN, y: PAGE_H - 104 },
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
  const entityW = fonts.bold.widthOfTextAtSize(LETTERHEAD_ENTITY_NAME, 9.5);
  page.drawText(LETTERHEAD_ENTITY_NAME, {
    x: PAGE_W - MARGIN - entityW,
    y: barH + 9,
    size: 9.5,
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

/**
 * Generates an official A4 Offer Letter PDF rendered directly on the Droxcare Letterhead
 * with Nexgen Consumer Electronics Pvt. Ltd. footer & real Digital Signature blocks.
 */
export async function createOfferLetterPdfBytes(
  offer: OfferLetterRecord,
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
    offer.verificationCode,
    offer.sealHash,
    logoBytes
  );

  const isSigned = offer.status === "signed" || Boolean(offer.employeeSignedAt);
  const isIntern = offer.employmentType === "intern";
  let y = PAGE_H - 126;
  const issueDate = (offer.createdAt || new Date().toISOString()).slice(0, 10);

  // Ref No & Date row + Status Badge
  page.drawText(pdfSafe(`Ref: ${offer.verificationCode}`), {
    x: MARGIN,
    y,
    size: 9,
    font: bold,
    color: COLOR_INK,
  });
  const dateStr = pdfSafe(`Date: ${issueDate}`);
  page.drawText(dateStr, {
    x: PAGE_W - MARGIN - regular.widthOfTextAtSize(dateStr, 9),
    y,
    size: 9,
    font: regular,
    color: COLOR_MUTED,
  });

  y -= 24;
  const titleText = isIntern ? "INTERNSHIP OFFER LETTER" : "OFFER OF APPOINTMENT";
  page.drawText(titleText, {
    x: MARGIN,
    y,
    size: 13.5,
    font: bold,
    color: COLOR_INK,
  });
  const pillLabel = isSigned
    ? "APPROVED & DIGITALLY SIGNED"
    : isIntern
    ? "INTERNSHIP OFFER"
    : "OFFER LETTER";
  const pillW = bold.widthOfTextAtSize(pillLabel, 7.5) + 18;
  page.drawRectangle({
    x: PAGE_W - MARGIN - pillW,
    y: y - 3,
    width: pillW,
    height: 17,
    color: isSigned ? COLOR_EMERALD : COLOR_ORANGE,
  });
  page.drawText(pillLabel, {
    x: PAGE_W - MARGIN - pillW + 9,
    y: y + 2,
    size: 7.5,
    font: bold,
    color: COLOR_WHITE,
  });

  y -= 22;
  page.drawText(pdfSafe(`To: ${offer.employeeName}`), {
    x: MARGIN,
    y,
    size: 11,
    font: bold,
    color: COLOR_INK,
  });
  y -= 14;
  page.drawText(
    pdfSafe(`Email: ${offer.employeeEmail}  |  ${isIntern ? "Intern" : "Employee"} Code: ${offer.employeeCode || "Pending"}`),
    { x: MARGIN, y, size: 9, font: regular, color: COLOR_MUTED }
  );

  y -= 20;
  const intro = isIntern
    ? `Dear ${offer.employeeName},\n\nWe are pleased to offer you an Internship with ${LETTERHEAD_ENTITY_NAME} (Droxcare) as ${
        offer.designation || "Intern"
      }${offer.department ? ` in the ${offer.department} Department` : ""}, commencing ${
        offer.dateOfJoining || "on your joining date"
      }. Your monthly stipend and internship terms are outlined below.`
    : `Dear ${offer.employeeName},\n\nWe are delighted to extend this formal Offer of Appointment with ${LETTERHEAD_ENTITY_NAME} (Droxcare) for the role of ${
        offer.designation || "Associate"
      }${offer.department ? ` in the ${offer.department} Department` : ""}, effective ${
        offer.dateOfJoining || "from your date of joining"
      }. Your compensation package and standard employment terms are set out below.`;

  y = drawWrappedText(
    page,
    intro,
    MARGIN,
    y,
    CONTENT_W,
    { measure: (s) => regular.widthOfTextAtSize(s, 9.5), ref: regular },
    9.5,
    COLOR_SLATE,
    13.5
  );

  // Compensation / Stipend Breakdown Table
  y -= 8;
  const rows: Array<[string, number]> = isIntern
    ? [
        ["Monthly Stipend", offer.stipend ?? offer.grossSalary],
        ["Other Allowances / Deductions Split", 0],
        ["Annualized Stipend (12 Months)", (offer.stipend ?? offer.grossSalary) * 12],
      ]
    : [
        ["Basic Salary", offer.basicSalary],
        ["House Rent Allowance (HRA)", offer.hra],
        ["Other Allowances", offer.otherAllowances],
        ["Total Monthly Gross Salary", offer.grossSalary],
        ["Annual Cost to Company (Annual CTC)", offer.annualCtc],
      ];

  const tableTop = y;
  const tableH = isIntern ? 86 : 122;
  page.drawRectangle({
    x: MARGIN,
    y: tableTop - tableH,
    width: CONTENT_W,
    height: tableH,
    color: COLOR_SOFT_BG,
    borderColor: COLOR_BORDER,
    borderWidth: 0.9,
  });
  page.drawRectangle({
    x: MARGIN,
    y: tableTop - 22,
    width: CONTENT_W,
    height: 22,
    color: COLOR_INK,
  });
  page.drawText(isIntern ? "INTERNSHIP STIPEND SCHEDULE" : "COMPENSATION SCHEDULE", {
    x: MARGIN + 12,
    y: tableTop - 15,
    size: 8.5,
    font: bold,
    color: COLOR_WHITE,
  });

  let ry = tableTop - 39;
  rows.forEach(([label, amt], idx) => {
    const isTotal = isIntern ? idx === 0 || idx === 2 : idx >= 3;
    const f = isTotal ? bold : regular;
    const col = idx === rows.length - 1 ? COLOR_ORANGE : isTotal ? COLOR_INK : COLOR_SLATE;
    page.drawText(pdfSafe(label), { x: MARGIN + 12, y: ry, size: 9.2, font: f, color: col });
    const valText = pdfSafe(`INR ${Math.round(Number(amt) || 0).toLocaleString("en-IN")}`);
    const valW = f.widthOfTextAtSize(valText, 9.2);
    page.drawText(valText, { x: PAGE_W - MARGIN - 12 - valW, y: ry, size: 9.2, font: f, color: col });
    ry -= 18.5;
  });

  y = tableTop - tableH - 18;
  const terms =
    "Terms of Appointment: Employment is governed by Droxcare HR policies regarding attendance, leave, confidentiality, data security, and professional conduct published in the HRIS Portal. Please review, approve, and digitally sign this Offer Letter online to confirm your acceptance.";
  y = drawWrappedText(
    page,
    terms,
    MARGIN,
    y,
    CONTENT_W,
    { measure: (s) => regular.widthOfTextAtSize(s, 9), ref: regular },
    9,
    COLOR_SLATE,
    13
  );

  // Dual Real Digital Signature Cards
  const cardTop = Math.min(y - 10, 212);
  const cardH = 122;
  const boxW = (CONTENT_W - 14) / 2;

  await drawDigitalSignatureCard(doc, page, { regular, bold, italic }, {
    x: MARGIN,
    topY: cardTop,
    width: boxW,
    height: cardH,
    headerLabel: "EMPLOYER DIGITAL SIGNATURE",
    isVerifiedSigned: true,
    signatoryName: offer.adminSignatoryName || offer.adminApprovedBy || "HR Administrator",
    signatoryTitle: offer.adminSignatoryTitle || "Authorized Signatory",
    signatureUrl: offer.adminSignatureUrl,
    certId: offer.adminSignatureCode || offer.verificationCode,
    signedAtIso: offer.adminApprovedAt || offer.createdAt,
  });

  await drawDigitalSignatureCard(doc, page, { regular, bold, italic }, {
    x: MARGIN + boxW + 14,
    topY: cardTop,
    width: boxW,
    height: cardH,
    headerLabel: "CANDIDATE ACCEPTANCE",
    isVerifiedSigned: isSigned,
    signatoryName: offer.employeeSignatureName || offer.employeeName,
    signatoryTitle: "Candidate / Employee",
    signatureUrl: offer.employeeSignatureDataUrl,
    certId: offer.verificationCode,
    signedAtIso: offer.employeeSignedAt,
    pendingText: "Pending Candidate Approval & Sign",
  });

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

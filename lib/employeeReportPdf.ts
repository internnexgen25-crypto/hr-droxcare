import { PDFDocument, PDFImage, PDFPage, StandardFonts, rgb } from "pdf-lib";
import type { LeaveRequest, WfhRequest } from "@/lib/types";
import type { EmployeeLeaveStats } from "@/lib/leaveCalculation";

export interface EmployeeReportMonthRow {
  monthLabel: string;
  present: number;
  leaves: number;
  absent: number;
  wfh: number;
}

export interface EmployeeReportInput {
  employee: {
    id?: string;
    name: string;
    employeeCode: string;
    email: string;
    phone?: string;
    role: string;
    designation: string;
    department: string;
    dateOfJoining: string;
    bankAccount: string;
    ifscCode: string;
    isExEmployee?: boolean;
    exEmployeeAt?: string;
    exEmployeeReason?: string;
    photoUrl?: string;
  };
  salarySummary: {
    basic: number;
    hra: number;
    otherAllowances: number;
    totalMonthlySalary: number;
  };
  leaveStats: EmployeeLeaveStats;
  monthlyRows: EmployeeReportMonthRow[];
  leaves: LeaveRequest[];
  wfhRequests: WfhRequest[];
  reportYear: number;
  logoBytes?: Uint8Array | null;
}

const PAGE_W = 595.28; // A4 portrait
const PAGE_H = 841.89;
const MARGIN = 36;
const CONTENT_W = PAGE_W - MARGIN * 2;

const COLOR_ORANGE = rgb(1, 0.345, 0); // #FF5800
const COLOR_INK = rgb(0.071, 0.071, 0.078); // #121214
const COLOR_SLATE = rgb(0.259, 0.259, 0.259); // #424242
const COLOR_MUTED = rgb(0.45, 0.47, 0.52);
const COLOR_BORDER = rgb(0.88, 0.9, 0.92);
const COLOR_SOFT_BG = rgb(0.973, 0.976, 0.98); // #F8F9FA
const COLOR_PEACH_BG = rgb(1, 0.957, 0.933); // #FFF4EE
const COLOR_WHITE = rgb(1, 1, 1);
const COLOR_EMERALD = rgb(0.063, 0.725, 0.506);
const COLOR_ROSE = rgb(0.882, 0.114, 0.282);

/** Sanitize text so pdf-lib WinAnsi StandardFonts never throw on unsupported Unicode chars. */
function pdfSafe(value: unknown): string {
  return String(value ?? "")
    .replace(/₹/g, "INR ")
    .replace(/→/g, "->")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/—/g, "-")
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, " ")
    .trim();
}

function drawSafeText(
  page: PDFPage,
  textInput: unknown,
  x: number,
  y: number,
  font: any,
  size: number,
  color = COLOR_INK,
  options?: { maxWidth?: number; align?: "left" | "center" | "right" }
) {
  const text = pdfSafe(textInput);
  let activeSize = size;
  if (options?.maxWidth) {
    while (activeSize > 6.5 && font.widthOfTextAtSize(text, activeSize) > options.maxWidth) {
      activeSize -= 0.5;
    }
  }
  let drawX = x;
  const w = font.widthOfTextAtSize(text, activeSize);
  if (options?.align === "center") drawX = x - w / 2;
  if (options?.align === "right") drawX = x - w;
  page.drawText(text, { x: drawX, y, size: activeSize, font, color });
}

function formatINR(value: number): string {
  const safe = Math.round(Number(value) || 0);
  return `INR ${safe.toLocaleString("en-IN")}`;
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(",")[1] || "";
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function fetchPublicAssetBytes(path: string): Promise<Uint8Array | null> {
  if (typeof window === "undefined") return null;
  try {
    const res = await fetch(path);
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

async function buildAvatarPngBytes(name: string, photoUrl?: string): Promise<Uint8Array | null> {
  if (typeof document === "undefined") return null;
  const size = 240;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  // Rounded-square clip
  const r = 36;
  ctx.beginPath();
  ctx.moveTo(r, 0);
  ctx.lineTo(size - r, 0);
  ctx.quadraticCurveTo(size, 0, size, r);
  ctx.lineTo(size, size - r);
  ctx.quadraticCurveTo(size, size, size - r, size);
  ctx.lineTo(r, size);
  ctx.quadraticCurveTo(0, size, 0, size - r);
  ctx.lineTo(0, r);
  ctx.quadraticCurveTo(0, 0, r, 0);
  ctx.closePath();
  ctx.clip();

  if (photoUrl) {
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.crossOrigin = "anonymous";
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = photoUrl;
      });
      // Center crop cover
      const scale = Math.max(size / img.width, size / img.height);
      const dw = img.width * scale;
      const dh = img.height * scale;
      ctx.drawImage(img, (size - dw) / 2, (size - dh) / 2, dw, dh);
      return dataUrlToUint8Array(canvas.toDataURL("image/png"));
    } catch {
      // fall through to stylized initials portrait
    }
  }

  // Droxcare signature gradient portrait badge
  const grad = ctx.createLinearGradient(0, 0, size, size);
  grad.addColorStop(0, "#121214");
  grad.addColorStop(0.55, "#4E1D07");
  grad.addColorStop(1, "#FF5800");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Decorative subtle corner ring
  ctx.strokeStyle = "rgba(255, 172, 128, 0.35)";
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.arc(size - 24, 24, 54, 0, Math.PI * 2);
  ctx.stroke();

  // Initials
  const parts = String(name || "E")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const initials =
    parts.length >= 2
      ? `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
      : (parts[0]?.slice(0, 2) || "EM").toUpperCase();

  ctx.fillStyle = "#FFFFFF";
  ctx.font = "bold 88px system-ui, -apple-system, Segoe UI, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(initials, size / 2, size / 2 + 4);

  return dataUrlToUint8Array(canvas.toDataURL("image/png"));
}

function drawRoundedRectCanvas(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number
) {
  const r = Math.min(radius, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function renderMonthlyAttendanceBarChartPng(rows: EmployeeReportMonthRow[]): Uint8Array | null {
  if (typeof document === "undefined") return null;
  const W = 1120;
  const H = 430;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  // Card background
  ctx.fillStyle = "#FFFFFF";
  drawRoundedRectCanvas(ctx, 0, 0, W, H, 20);
  ctx.fill();
  ctx.strokeStyle = "#E5E7EB";
  ctx.lineWidth = 2;
  drawRoundedRectCanvas(ctx, 1, 1, W - 2, H - 2, 20);
  ctx.stroke();

  // Chart Title & Legend
  ctx.fillStyle = "#121214";
  ctx.font = "bold 24px system-ui, -apple-system, Segoe UI, sans-serif";
  ctx.fillText("Monthly Attendance Trend", 32, 44);

  const legend = [
    { label: "Present", color: "#10B981" },
    { label: "Paid Leaves", color: "#FF5800" },
    { label: "Absent / LOP", color: "#F43F5E" },
  ];
  let lx = W - 380;
  ctx.font = "600 18px system-ui, -apple-system, Segoe UI, sans-serif";
  for (const item of legend) {
    ctx.fillStyle = item.color;
    drawRoundedRectCanvas(ctx, lx, 27, 16, 16, 4);
    ctx.fill();
    ctx.fillStyle = "#424242";
    ctx.fillText(item.label, lx + 24, 41);
    lx += item.label.length * 10 + 48;
  }

  const displayRows = rows.slice(-8);
  if (displayRows.length === 0) {
    ctx.fillStyle = "#94A3B8";
    ctx.font = "500 22px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("No monthly attendance snapshots recorded yet.", W / 2, H / 2 + 12);
    return dataUrlToUint8Array(canvas.toDataURL("image/png"));
  }

  const padL = 74;
  const padR = 36;
  const padT = 82;
  const padB = 64;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxVal = Math.max(
    31,
    ...displayRows.map((r) => Math.max(r.present, r.leaves, r.absent))
  );
  const yMax = Math.ceil(maxVal / 5) * 5;

  // Horizontal grid lines
  ctx.font = "500 16px system-ui, -apple-system, Segoe UI, sans-serif";
  ctx.textAlign = "right";
  for (let t = 0; t <= 4; t += 1) {
    const val = Math.round((yMax / 4) * t);
    const py = padT + plotH - (val / yMax) * plotH;
    ctx.strokeStyle = t === 0 ? "#CBD5E1" : "#F1F5F9";
    ctx.lineWidth = t === 0 ? 2 : 1.5;
    ctx.beginPath();
    ctx.moveTo(padL, py);
    ctx.lineTo(padL + plotW, py);
    ctx.stroke();
    ctx.fillStyle = "#64748B";
    ctx.fillText(String(val), padL - 12, py + 5);
  }

  // Grouped bars
  const groupW = plotW / displayRows.length;
  const barW = Math.min(28, Math.max(12, groupW * 0.22));
  const gap = Math.max(4, barW * 0.22);

  displayRows.forEach((row, idx) => {
    const cx = padL + idx * groupW + groupW / 2;
    const vals = [
      { v: row.present, color: "#10B981" },
      { v: row.leaves, color: "#FF5800" },
      { v: row.absent, color: "#F43F5E" },
    ];
    const totalW = vals.length * barW + (vals.length - 1) * gap;
    const startX = cx - totalW / 2;

    vals.forEach((item, bIdx) => {
      const bx = startX + bIdx * (barW + gap);
      const bh = Math.max(item.v > 0 ? 6 : 0, (item.v / yMax) * plotH);
      const by = padT + plotH - bh;
      ctx.fillStyle = item.color;
      if (bh > 0) {
        drawRoundedRectCanvas(ctx, bx, by, barW, bh, 6);
        ctx.fill();
        ctx.fillStyle = "#1E293B";
        ctx.font = "bold 14px system-ui, -apple-system, Segoe UI, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(String(item.v), bx + barW / 2, by - 6);
      }
    });

    // Month label
    ctx.fillStyle = "#334155";
    ctx.font = "600 17px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(row.monthLabel, cx, padT + plotH + 30);
  });

  return dataUrlToUint8Array(canvas.toDataURL("image/png"));
}

function renderDistributionAndQuotaChartsPng(
  rows: EmployeeReportMonthRow[],
  leaveStats: EmployeeLeaveStats,
  reportYear: number
): Uint8Array | null {
  if (typeof document === "undefined") return null;
  const W = 1120;
  const H = 400;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const drawCard = (x: number, y: number, w: number, h: number) => {
    ctx.fillStyle = "#FFFFFF";
    drawRoundedRectCanvas(ctx, x, y, w, h, 20);
    ctx.fill();
    ctx.strokeStyle = "#E5E7EB";
    ctx.lineWidth = 2;
    drawRoundedRectCanvas(ctx, x + 1, y + 1, w - 2, h - 2, 20);
    ctx.stroke();
  };

  // Left card: Overall Attendance Mix Donut
  const leftW = 540;
  drawCard(0, 0, leftW, H);
  ctx.fillStyle = "#121214";
  ctx.font = "bold 24px system-ui, -apple-system, Segoe UI, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText("Overall Attendance Mix", 30, 44);

  const totPresent = rows.reduce((s, r) => s + (Number(r.present) || 0), 0);
  const totLeaves = rows.reduce((s, r) => s + (Number(r.leaves) || 0), 0);
  const totAbsent = rows.reduce((s, r) => s + (Number(r.absent) || 0), 0);
  const totAll = totPresent + totLeaves + totAbsent;

  const cx = 148;
  const cy = 220;
  const radius = 104;
  const ringW = 28;

  if (totAll === 0) {
    ctx.strokeStyle = "#E2E8F0";
    ctx.lineWidth = ringW;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    const slices = [
      { v: totPresent, color: "#10B981" },
      { v: totLeaves, color: "#FF5800" },
      { v: totAbsent, color: "#F43F5E" },
    ];
    let angle = -Math.PI / 2;
    for (const s of slices) {
      if (s.v <= 0) continue;
      const sweep = (s.v / totAll) * Math.PI * 2;
      ctx.strokeStyle = s.color;
      ctx.lineWidth = ringW;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, angle, angle + sweep);
      ctx.stroke();
      angle += sweep;
    }
  }

  // Donut center label
  const presentPct = totAll > 0 ? Math.round((totPresent / totAll) * 100) : 0;
  ctx.fillStyle = "#121214";
  ctx.font = "bold 36px system-ui, -apple-system, Segoe UI, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(`${presentPct}%`, cx, cy + 4);
  ctx.fillStyle = "#64748B";
  ctx.font = "600 16px system-ui, -apple-system, Segoe UI, sans-serif";
  ctx.fillText("Present Rate", cx, cy + 28);

  // Donut legend rows
  const dLegend = [
    { label: "Present Days", value: totPresent, color: "#10B981" },
    { label: "Paid Leaves", value: totLeaves, color: "#FF5800" },
    { label: "Absent / LOP", value: totAbsent, color: "#F43F5E" },
  ];
  ctx.textAlign = "left";
  dLegend.forEach((item, idx) => {
    const y = 148 + idx * 64;
    ctx.fillStyle = item.color;
    drawRoundedRectCanvas(ctx, 294, y - 14, 16, 16, 4);
    ctx.fill();
    ctx.fillStyle = "#475569";
    ctx.font = "600 17px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.fillText(item.label, 320, y);
    ctx.fillStyle = "#121214";
    ctx.font = "bold 22px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.fillText(`${item.value} d`, 320, y + 26);
  });

  // Right card: Leave Quota Utilization
  const rightX = 564;
  const rightW = W - rightX;
  drawCard(rightX, 0, rightW, H);
  ctx.fillStyle = "#121214";
  ctx.font = "bold 24px system-ui, -apple-system, Segoe UI, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText(`Leave Quota Usage (${reportYear})`, rightX + 30, 44);

  const quotas = [
    { label: "Paid Leave (PL)", used: leaveStats.plTaken, limit: leaveStats.plLimit, color: "#10B981" },
    { label: "Sick Leave (SL)", used: leaveStats.slTaken, limit: leaveStats.slLimit, color: "#3B82F6" },
    { label: "Casual Leave (CL)", used: leaveStats.clTaken, limit: leaveStats.clLimit, color: "#FF5800" },
    { label: "Annual Policy Total", used: leaveStats.annualTaken, limit: leaveStats.annualLimit, color: "#121214" },
  ];

  quotas.forEach((q, idx) => {
    const y = 104 + idx * 72;
    const barX = rightX + 30;
    const barW = rightW - 60;
    const pct = q.limit > 0 ? Math.min(1, q.used / q.limit) : 0;

    ctx.fillStyle = "#334155";
    ctx.font = "bold 17px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(q.label, barX, y);

    ctx.fillStyle = "#64748B";
    ctx.font = "600 16px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.textAlign = "right";
    const rem = Math.max(0, q.limit - q.used);
    ctx.fillText(`${q.used} used / ${q.limit} (${rem} left)`, barX + barW, y);

    ctx.fillStyle = "#F1F5F9";
    drawRoundedRectCanvas(ctx, barX, y + 12, barW, 18, 9);
    ctx.fill();

    if (pct > 0) {
      ctx.fillStyle = q.color;
      drawRoundedRectCanvas(ctx, barX, y + 12, Math.max(18, barW * pct), 18, 9);
      ctx.fill();
    }
  });

  return dataUrlToUint8Array(canvas.toDataURL("image/png"));
}

function drawDroxcareHeader(
  page: PDFPage,
  logoImage: PDFImage | null,
  fonts: { regular: any; bold: any },
  subtitle: string,
  rightBadgeText: string
) {
  // Dark Ink banner at top
  const headerH = 68;
  page.drawRectangle({
    x: 0,
    y: PAGE_H - headerH,
    width: PAGE_W,
    height: headerH,
    color: COLOR_INK,
  });
  // Signature Droxcare orange stripe
  page.drawRectangle({
    x: 0,
    y: PAGE_H - headerH - 4,
    width: PAGE_W,
    height: 4,
    color: COLOR_ORANGE,
  });

  let textStartX = MARGIN;
  if (logoImage) {
    // Crisp white square pill behind logo so it pops cleanly in header
    page.drawRectangle({
      x: MARGIN,
      y: PAGE_H - 52,
      width: 36,
      height: 36,
      color: COLOR_WHITE,
      borderColor: COLOR_ORANGE,
      borderWidth: 1,
    });
    page.drawImage(logoImage, {
      x: MARGIN + 5,
      y: PAGE_H - 47,
      width: 26,
      height: 26,
    });
    textStartX = MARGIN + 48;
  }

  drawSafeText(page, "Droxcare", textStartX, PAGE_H - 31, fonts.bold, 20, COLOR_WHITE);
  drawSafeText(page, subtitle, textStartX, PAGE_H - 48, fonts.regular, 9.5, rgb(1, 0.675, 0.502));

  // Right report pill
  const pillW = 165;
  page.drawRectangle({
    x: PAGE_W - MARGIN - pillW,
    y: PAGE_H - 47,
    width: pillW,
    height: 26,
    color: COLOR_ORANGE,
  });
  drawSafeText(
    page,
    rightBadgeText,
    PAGE_W - MARGIN - pillW / 2,
    PAGE_H - 38,
    fonts.bold,
    9,
    COLOR_WHITE,
    { align: "center", maxWidth: pillW - 14 }
  );
}

function drawDroxcareFooter(
  page: PDFPage,
  fonts: { regular: any; bold: any },
  pageIndex: number,
  totalPages: number,
  generatedLabel: string
) {
  page.drawLine({
    start: { x: MARGIN, y: 36 },
    end: { x: PAGE_W - MARGIN, y: 36 },
    thickness: 0.75,
    color: COLOR_BORDER,
  });
  drawSafeText(
    page,
    `Droxcare HRMS - Confidential Employee Report  |  Generated: ${generatedLabel}`,
    MARGIN,
    22,
    fonts.regular,
    8,
    COLOR_MUTED
  );
  drawSafeText(
    page,
    `Page ${pageIndex} of ${totalPages}`,
    PAGE_W - MARGIN,
    22,
    fonts.bold,
    8.5,
    COLOR_SLATE,
    { align: "right" }
  );
}

/**
 * Generate a multi-page Droxcare branded Employee HR Report PDF:
 * - Page 1: Droxcare Header + Employee Image/Avatar, Identity, DOJ, Salary, Bank & Leave Summary
 * - Page 2+: Droxcare Header + Visual Charts (Monthly Attendance Bar Chart, Mix Donut, Quota Bars) & Monthly/Request Tables
 */
export async function createEmployeeReportPdfBytes(
  input: EmployeeReportInput
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  const regularFont = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fonts = { regular: regularFont, bold: boldFont };

  const generatedLabel = new Date().toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });

  // Load real transparent Droxcare logo (from passed server bytes or browser /droxcare-logo.png)
  let logoImage: PDFImage | null = null;
  const resolvedLogoBytes = input.logoBytes ?? (await fetchPublicAssetBytes("/droxcare-logo.png"));
  if (resolvedLogoBytes) {
    try {
      logoImage = await pdfDoc.embedPng(resolvedLogoBytes);
    } catch {
      logoImage = null;
    }
  }

  // Embed Employee Avatar / Uploaded Image (Canvas in browser, direct dataUrl bytes on Node server)
  let avatarImage: PDFImage | null = null;
  const avatarBytes = await buildAvatarPngBytes(input.employee.name, input.employee.photoUrl);
  if (avatarBytes) {
    try {
      avatarImage = await pdfDoc.embedPng(avatarBytes);
    } catch {
      avatarImage = null;
    }
  } else if (input.employee.photoUrl && input.employee.photoUrl.startsWith("data:image/")) {
    try {
      const rawBytes = dataUrlToUint8Array(input.employee.photoUrl);
      if (input.employee.photoUrl.startsWith("data:image/png")) {
        avatarImage = await pdfDoc.embedPng(rawBytes);
      } else {
        avatarImage = await pdfDoc.embedJpg(rawBytes);
      }
    } catch {
      avatarImage = null;
    }
  }

  // Render high-res analytics charts via Canvas
  const barChartBytes = renderMonthlyAttendanceBarChartPng(input.monthlyRows);
  const mixChartBytes = renderDistributionAndQuotaChartsPng(
    input.monthlyRows,
    input.leaveStats,
    input.reportYear
  );
  let barChartImg: PDFImage | null = null;
  let mixChartImg: PDFImage | null = null;
  if (barChartBytes) barChartImg = await pdfDoc.embedPng(barChartBytes);
  if (mixChartBytes) mixChartImg = await pdfDoc.embedPng(mixChartBytes);

  // ═══════════════════════════════════════════════════════════════════════════
  // PAGE 1 — Employee Profile, Details, Image, DOJ, Salary & Leave Summary
  // ═══════════════════════════════════════════════════════════════════════════
  const p1 = pdfDoc.addPage([PAGE_W, PAGE_H]);
  drawDroxcareHeader(
    p1,
    logoImage,
    fonts,
    "People, Attendance & Payroll Management",
    "EMPLOYEE DOSSIER"
  );

  let y = PAGE_H - 94;

  // Profile Hero Box
  const heroH = 122;
  p1.drawRectangle({
    x: MARGIN,
    y: y - heroH,
    width: CONTENT_W,
    height: heroH,
    color: COLOR_PEACH_BG,
    borderColor: COLOR_ORANGE,
    borderWidth: 1,
  });

  // Employee Image on Page 1
  const photoBox = 86;
  const photoX = MARGIN + 18;
  const photoY = y - heroH + (heroH - photoBox) / 2;
  if (avatarImage) {
    p1.drawImage(avatarImage, {
      x: photoX,
      y: photoY,
      width: photoBox,
      height: photoBox,
    });
  } else {
    // Pure vector monogram portrait badge (server-safe fallback)
    p1.drawRectangle({
      x: photoX,
      y: photoY,
      width: photoBox,
      height: photoBox,
      color: COLOR_INK,
      borderColor: COLOR_ORANGE,
      borderWidth: 2,
    });
    p1.drawRectangle({
      x: photoX,
      y: photoY + photoBox - 10,
      width: photoBox,
      height: 10,
      color: COLOR_ORANGE,
    });
    const parts = String(input.employee.name || "E")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const initials =
      parts.length >= 2
        ? `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
        : (parts[0]?.slice(0, 2) || "EM").toUpperCase();
    drawSafeText(p1, initials, photoX + photoBox / 2, photoY + 26, fonts.bold, 28, COLOR_WHITE, {
      align: "center",
    });
  }

  const infoX = photoX + photoBox + 20;
  drawSafeText(p1, input.employee.name || "Employee", infoX, y - 34, fonts.bold, 20, COLOR_INK, {
    maxWidth: CONTENT_W - (infoX - MARGIN) - 120,
  });
  drawSafeText(
    p1,
    `${input.employee.designation || "Employee"}  |  ${input.employee.department || "General"}`,
    infoX,
    y - 53,
    fonts.bold,
    10.5,
    COLOR_ORANGE,
    { maxWidth: CONTENT_W - (infoX - MARGIN) - 18 }
  );
  drawSafeText(
    p1,
    `Employee Code: ${input.employee.employeeCode || "-"}   |   Email: ${input.employee.email || "-"}`,
    infoX,
    y - 72,
    fonts.regular,
    9.5,
    COLOR_SLATE,
    { maxWidth: CONTENT_W - (infoX - MARGIN) - 18 }
  );
  drawSafeText(
    p1,
    `Date of Joining (DOJ): ${input.employee.dateOfJoining || "Not specified"}   |   Phone: ${input.employee.phone || "Not set"}`,
    infoX,
    y - 89,
    fonts.bold,
    9.5,
    COLOR_INK,
    { maxWidth: CONTENT_W - (infoX - MARGIN) - 18 }
  );

  // Active / Ex-Employee Status Badge
  const statusLabel = input.employee.isExEmployee ? "EX-EMPLOYEE" : "ACTIVE STAFF";
  const statusBg = input.employee.isExEmployee ? COLOR_ROSE : COLOR_EMERALD;
  p1.drawRectangle({
    x: MARGIN + CONTENT_W - 102,
    y: y - 36,
    width: 86,
    height: 20,
    color: statusBg,
  });
  drawSafeText(p1, statusLabel, MARGIN + CONTENT_W - 59, y - 29, fonts.bold, 8, COLOR_WHITE, {
    align: "center",
  });

  if (input.employee.isExEmployee && input.employee.exEmployeeAt) {
    drawSafeText(
      p1,
      `Relieved on: ${input.employee.exEmployeeAt}${
        input.employee.exEmployeeReason ? ` (${input.employee.exEmployeeReason})` : ""
      }`,
      infoX,
      y - 105,
      fonts.regular,
      8.5,
      COLOR_ROSE,
      { maxWidth: CONTENT_W - (infoX - MARGIN) - 18 }
    );
  }

  y -= heroH + 22;

  // Section 1: Employment & Personal Information + Compensation & Bank
  const colGap = 14;
  const colW = (CONTENT_W - colGap) / 2;
  const cardH = 192;

  const drawKvCard = (
    x: number,
    topY: number,
    title: string,
    rows: Array<{ label: string; value: string; highlight?: boolean }>
  ) => {
    p1.drawRectangle({
      x,
      y: topY - cardH,
      width: colW,
      height: cardH,
      color: COLOR_SOFT_BG,
      borderColor: COLOR_BORDER,
      borderWidth: 1,
    });
    p1.drawRectangle({
      x,
      y: topY - 28,
      width: colW,
      height: 28,
      color: COLOR_INK,
    });
    drawSafeText(p1, title, x + 12, topY - 18, fonts.bold, 10, COLOR_WHITE);

    rows.forEach((r, idx) => {
      const ry = topY - 48 - idx * 23;
      drawSafeText(p1, r.label, x + 12, ry, fonts.regular, 9, COLOR_MUTED);
      drawSafeText(
        p1,
        r.value || "-",
        x + colW - 12,
        ry,
        fonts.bold,
        9.2,
        r.highlight ? COLOR_ORANGE : COLOR_INK,
        { align: "right", maxWidth: colW * 0.58 }
      );
      if (idx < rows.length - 1) {
        p1.drawLine({
          start: { x: x + 12, y: ry - 7 },
          end: { x: x + colW - 12, y: ry - 7 },
          thickness: 0.5,
          color: COLOR_BORDER,
        });
      }
    });
  };

  drawKvCard(MARGIN, y, "IDENTITY & EMPLOYMENT DETAILS", [
    { label: "Full Name", value: input.employee.name },
    { label: "Official Email", value: input.employee.email || "-" },
    { label: "Phone Number", value: input.employee.phone || "Not provided" },
    { label: "Employee Code", value: input.employee.employeeCode || "-" },
    { label: "Date of Joining", value: input.employee.dateOfJoining || "-" },
    { label: "Department", value: `${input.employee.department || "General"} (${(input.employee.role || "employee").toUpperCase()})` },
  ]);

  drawKvCard(MARGIN + colW + colGap, y, "COMPENSATION & BANK DETAILS", [
    { label: "Monthly Gross", value: formatINR(input.salarySummary.totalMonthlySalary), highlight: true },
    { label: "Basic Salary", value: formatINR(input.salarySummary.basic) },
    { label: "HRA", value: formatINR(input.salarySummary.hra) },
    { label: "Other Allowances", value: formatINR(input.salarySummary.otherAllowances) },
    { label: "Bank Account", value: input.employee.bankAccount || "-" },
    { label: "IFSC Code", value: input.employee.ifscCode || "-" },
  ]);

  y -= cardH + 22;

  // Section 2: YTD Summary KPI Strip
  const totPresent = input.monthlyRows.reduce((s, r) => s + (Number(r.present) || 0), 0);
  const totLeaves = input.monthlyRows.reduce((s, r) => s + (Number(r.leaves) || 0), 0);
  const totAbsent = input.monthlyRows.reduce((s, r) => s + (Number(r.absent) || 0), 0);
  const totWfh = input.monthlyRows.reduce((s, r) => s + (Number(r.wfh) || 0), 0);
  const tracked = totPresent + totLeaves + totAbsent;
  const attPct = tracked > 0 ? Math.round((totPresent / tracked) * 100) : 100;

  drawSafeText(
    p1,
    `ANNUAL ATTENDANCE & LEAVE SUMMARY (${input.reportYear})`,
    MARGIN,
    y,
    fonts.bold,
    10.5,
    COLOR_INK
  );
  y -= 14;

  const kpiGap = 10;
  const kpiW = (CONTENT_W - kpiGap * 3) / 4;
  const kpiH = 68;
  const kpis = [
    { label: "Total Present", value: `${totPresent} d`, sub: `${attPct}% attendance rate`, accent: COLOR_EMERALD },
    { label: "Paid Leaves Used", value: `${input.leaveStats.annualTaken} / ${input.leaveStats.annualLimit}`, sub: `${input.leaveStats.annualRemaining} days remaining`, accent: COLOR_ORANGE },
    { label: "Absent / Unpaid", value: `${totAbsent} d`, sub: "Loss of Pay days", accent: COLOR_ROSE },
    { label: "WFH Approved", value: `${totWfh} d`, sub: `${input.monthlyRows.length} month(s) tracked`, accent: rgb(0.145, 0.388, 0.922) },
  ];

  kpis.forEach((k, i) => {
    const kx = MARGIN + i * (kpiW + kpiGap);
    p1.drawRectangle({
      x: kx,
      y: y - kpiH,
      width: kpiW,
      height: kpiH,
      color: COLOR_WHITE,
      borderColor: COLOR_BORDER,
      borderWidth: 1,
    });
    p1.drawRectangle({
      x: kx,
      y: y - 4,
      width: kpiW,
      height: 4,
      color: k.accent,
    });
    drawSafeText(p1, k.label, kx + 10, y - 20, fonts.bold, 8.5, COLOR_MUTED);
    drawSafeText(p1, k.value, kx + 10, y - 41, fonts.bold, 15, COLOR_INK, { maxWidth: kpiW - 20 });
    drawSafeText(p1, k.sub, kx + 10, y - 57, fonts.regular, 8, COLOR_SLATE, { maxWidth: kpiW - 20 });
  });

  y -= kpiH + 22;

  // Section 3: Leave Quota Cards on Page 1
  drawSafeText(
    p1,
    "LEAVE POLICY ENTITLEMENT BREAKDOWN",
    MARGIN,
    y,
    fonts.bold,
    10.5,
    COLOR_INK
  );
  y -= 14;

  const qGap = 12;
  const qW = (CONTENT_W - qGap * 2) / 3;
  const qH = 74;
  const quotaCards = [
    {
      title: "Paid Leave (PL)",
      used: input.leaveStats.plTaken,
      rem: input.leaveStats.plRemaining,
      limit: input.leaveStats.plLimit,
      color: COLOR_EMERALD,
    },
    {
      title: "Sick Leave (SL)",
      used: input.leaveStats.slTaken,
      rem: input.leaveStats.slRemaining,
      limit: input.leaveStats.slLimit,
      color: rgb(0.23, 0.51, 0.96),
    },
    {
      title: "Casual Leave (CL)",
      used: input.leaveStats.clTaken,
      rem: input.leaveStats.clRemaining,
      limit: input.leaveStats.clLimit,
      color: COLOR_ORANGE,
    },
  ];

  quotaCards.forEach((qc, i) => {
    const qx = MARGIN + i * (qW + qGap);
    p1.drawRectangle({
      x: qx,
      y: y - qH,
      width: qW,
      height: qH,
      color: COLOR_SOFT_BG,
      borderColor: COLOR_BORDER,
      borderWidth: 1,
    });
    drawSafeText(p1, qc.title, qx + 12, y - 20, fonts.bold, 9.5, COLOR_INK);
    drawSafeText(
      p1,
      `${qc.rem} left of ${qc.limit} (${qc.used} used)`,
      qx + 12,
      y - 38,
      fonts.bold,
      9,
      qc.rem <= 0 ? COLOR_ROSE : COLOR_SLATE
    );
    // Progress track
    const barW = qW - 24;
    const pct = qc.limit > 0 ? Math.min(1, qc.rem / qc.limit) : 0;
    p1.drawRectangle({
      x: qx + 12,
      y: y - 58,
      width: barW,
      height: 7,
      color: rgb(0.89, 0.91, 0.93),
    });
    if (pct > 0) {
      p1.drawRectangle({
        x: qx + 12,
        y: y - 58,
        width: barW * pct,
        height: 7,
        color: qc.color,
      });
    }
  });

  // Note pointing to Page 2 analytics
  y -= qH + 24;
  p1.drawRectangle({
    x: MARGIN,
    y: y - 34,
    width: CONTENT_W,
    height: 34,
    color: COLOR_PEACH_BG,
    borderColor: rgb(1, 0.675, 0.502),
    borderWidth: 0.8,
  });
  drawSafeText(
    p1,
    "See Page 2 onwards for interactive analytics charts, monthly attendance breakdown, and request history.",
    MARGIN + 14,
    y - 21,
    fonts.bold,
    9,
    rgb(0.72, 0.24, 0)
  );

  // ═══════════════════════════════════════════════════════════════════════════
  // PAGE 2 — Analytics Charts & Monthly Attendance Report Table
  // ═══════════════════════════════════════════════════════════════════════════
  const p2 = pdfDoc.addPage([PAGE_W, PAGE_H]);
  drawDroxcareHeader(
    p2,
    logoImage,
    fonts,
    `${input.employee.name} (${input.employee.employeeCode || "-"})`,
    "ANALYTICS & REPORT"
  );

  let y2 = PAGE_H - 92;

  drawSafeText(
    p2,
    "ATTENDANCE ANALYTICS & QUOTA CHARTS",
    MARGIN,
    y2,
    fonts.bold,
    11,
    COLOR_INK
  );
  y2 -= 12;

  if (barChartImg) {
    const chartH1 = 198;
    p2.drawImage(barChartImg, {
      x: MARGIN,
      y: y2 - chartH1,
      width: CONTENT_W,
      height: chartH1,
    });
    y2 -= chartH1 + 14;
  } else {
    // Server-safe pure vector Monthly Attendance Bar Chart
    const chartH1 = 198;
    const cardBottom = y2 - chartH1;
    p2.drawRectangle({
      x: MARGIN,
      y: cardBottom,
      width: CONTENT_W,
      height: chartH1,
      color: COLOR_WHITE,
      borderColor: COLOR_BORDER,
      borderWidth: 1,
    });
    drawSafeText(p2, "Monthly Attendance Trend", MARGIN + 14, y2 - 22, fonts.bold, 11, COLOR_INK);

    // Legend
    const leg = [
      { label: "Present", color: COLOR_EMERALD, lx: MARGIN + CONTENT_W - 210 },
      { label: "Leaves", color: COLOR_ORANGE, lx: MARGIN + CONTENT_W - 140 },
      { label: "Absent", color: COLOR_ROSE, lx: MARGIN + CONTENT_W - 72 },
    ];
    leg.forEach((l) => {
      p2.drawRectangle({ x: l.lx, y: y2 - 22, width: 9, height: 9, color: l.color });
      drawSafeText(p2, l.label, l.lx + 13, y2 - 21, fonts.bold, 8, COLOR_SLATE);
    });

    const displayRows = input.monthlyRows.slice(-8);
    if (displayRows.length === 0) {
      drawSafeText(
        p2,
        "No monthly attendance snapshots recorded yet.",
        MARGIN + CONTENT_W / 2,
        y2 - chartH1 / 2,
        fonts.regular,
        10,
        COLOR_MUTED,
        { align: "center" }
      );
    } else {
      const plotX = MARGIN + 34;
      const plotW = CONTENT_W - 50;
      const plotY = cardBottom + 28;
      const plotH = chartH1 - 68;
      const maxVal = Math.max(30, ...displayRows.map((r) => Math.max(r.present, r.leaves, r.absent)));
      const yMax = Math.ceil(maxVal / 5) * 5;

      for (let t = 0; t <= 3; t += 1) {
        const val = Math.round((yMax / 3) * t);
        const gy = plotY + (val / yMax) * plotH;
        p2.drawLine({
          start: { x: plotX, y: gy },
          end: { x: plotX + plotW, y: gy },
          thickness: t === 0 ? 1 : 0.5,
          color: t === 0 ? rgb(0.78, 0.82, 0.86) : rgb(0.92, 0.94, 0.96),
        });
        drawSafeText(p2, String(val), plotX - 6, gy - 3, fonts.regular, 7.5, COLOR_MUTED, { align: "right" });
      }

      const groupW = plotW / displayRows.length;
      const barW = Math.min(13, Math.max(6, groupW * 0.22));
      const gap = 3;
      displayRows.forEach((row, idx) => {
        const cx = plotX + idx * groupW + groupW / 2;
        const bars = [
          { v: row.present, color: COLOR_EMERALD },
          { v: row.leaves, color: COLOR_ORANGE },
          { v: row.absent, color: COLOR_ROSE },
        ];
        const totalBW = bars.length * barW + (bars.length - 1) * gap;
        const bxStart = cx - totalBW / 2;
        bars.forEach((b, bIdx) => {
          const bx = bxStart + bIdx * (barW + gap);
          const bh = b.v > 0 ? Math.max(3, (b.v / yMax) * plotH) : 0;
          if (bh > 0) {
            p2.drawRectangle({ x: bx, y: plotY, width: barW, height: bh, color: b.color });
            drawSafeText(p2, String(b.v), bx + barW / 2, plotY + bh + 3, fonts.bold, 7, COLOR_INK, { align: "center" });
          }
        });
        drawSafeText(p2, row.monthLabel, cx, cardBottom + 12, fonts.bold, 7.5, COLOR_SLATE, { align: "center" });
      });
    }
    y2 -= chartH1 + 14;
  }

  if (mixChartImg) {
    const chartH2 = 184;
    p2.drawImage(mixChartImg, {
      x: MARGIN,
      y: y2 - chartH2,
      width: CONTENT_W,
      height: chartH2,
    });
    y2 -= chartH2 + 20;
  } else {
    // Server-safe pure vector Attendance Mix + Leave Quota cards
    const chartH2 = 184;
    const cardBottom = y2 - chartH2;
    const gap = 12;
    const leftW = (CONTENT_W - gap) * 0.48;
    const rightX = MARGIN + leftW + gap;
    const rightW = CONTENT_W - leftW - gap;

    // Left: Overall Attendance Mix card
    p2.drawRectangle({
      x: MARGIN,
      y: cardBottom,
      width: leftW,
      height: chartH2,
      color: COLOR_WHITE,
      borderColor: COLOR_BORDER,
      borderWidth: 1,
    });
    drawSafeText(p2, "Overall Attendance Mix", MARGIN + 14, y2 - 22, fonts.bold, 11, COLOR_INK);

    const mixTot = totPresent + totLeaves + totAbsent;
    const pctText = mixTot > 0 ? `${Math.round((totPresent / mixTot) * 100)}%` : "100%";
    drawSafeText(p2, `${pctText} Present Rate`, MARGIN + 14, y2 - 44, fonts.bold, 14, COLOR_EMERALD);

    // Segmented horizontal ratio bar
    const ratioBarX = MARGIN + 14;
    const ratioBarW = leftW - 28;
    const ratioBarY = y2 - 70;
    p2.drawRectangle({ x: ratioBarX, y: ratioBarY, width: ratioBarW, height: 14, color: rgb(0.92, 0.94, 0.96) });
    if (mixTot > 0) {
      let curX = ratioBarX;
      [
        { v: totPresent, color: COLOR_EMERALD },
        { v: totLeaves, color: COLOR_ORANGE },
        { v: totAbsent, color: COLOR_ROSE },
      ].forEach((s) => {
        if (s.v <= 0) return;
        const w = (s.v / mixTot) * ratioBarW;
        p2.drawRectangle({ x: curX, y: ratioBarY, width: w, height: 14, color: s.color });
        curX += w;
      });
    }

    [
      { label: "Present Days", v: `${totPresent} d`, color: COLOR_EMERALD },
      { label: "Paid Leaves Used", v: `${totLeaves} d`, color: COLOR_ORANGE },
      { label: "Absent / LOP", v: `${totAbsent} d`, color: COLOR_ROSE },
    ].forEach((item, idx) => {
      const ry = y2 - 104 - idx * 24;
      p2.drawRectangle({ x: MARGIN + 14, y: ry - 1, width: 10, height: 10, color: item.color });
      drawSafeText(p2, item.label, MARGIN + 30, ry, fonts.regular, 9, COLOR_SLATE);
      drawSafeText(p2, item.v, MARGIN + leftW - 14, ry, fonts.bold, 9.5, COLOR_INK, { align: "right" });
    });

    // Right: Leave Quota Utilization card
    p2.drawRectangle({
      x: rightX,
      y: cardBottom,
      width: rightW,
      height: chartH2,
      color: COLOR_WHITE,
      borderColor: COLOR_BORDER,
      borderWidth: 1,
    });
    drawSafeText(p2, `Leave Quota Usage (${input.reportYear})`, rightX + 14, y2 - 22, fonts.bold, 11, COLOR_INK);

    [
      { label: "Paid Leave (PL)", used: input.leaveStats.plTaken, limit: input.leaveStats.plLimit, color: COLOR_EMERALD },
      { label: "Sick Leave (SL)", used: input.leaveStats.slTaken, limit: input.leaveStats.slLimit, color: rgb(0.23, 0.51, 0.96) },
      { label: "Casual Leave (CL)", used: input.leaveStats.clTaken, limit: input.leaveStats.clLimit, color: COLOR_ORANGE },
      { label: "Annual Policy Total", used: input.leaveStats.annualTaken, limit: input.leaveStats.annualLimit, color: COLOR_INK },
    ].forEach((q, idx) => {
      const qy = y2 - 50 - idx * 33;
      const barX = rightX + 14;
      const barW = rightW - 28;
      const rem = Math.max(0, q.limit - q.used);
      drawSafeText(p2, q.label, barX, qy, fonts.bold, 8.5, COLOR_SLATE);
      drawSafeText(p2, `${q.used}/${q.limit} (${rem} left)`, barX + barW, qy, fonts.regular, 8, COLOR_MUTED, { align: "right" });
      p2.drawRectangle({ x: barX, y: qy - 12, width: barW, height: 7, color: rgb(0.92, 0.94, 0.96) });
      const pct = q.limit > 0 ? Math.min(1, q.used / q.limit) : 0;
      if (pct > 0) {
        p2.drawRectangle({ x: barX, y: qy - 12, width: barW * pct, height: 7, color: q.color });
      }
    });

    y2 -= chartH2 + 20;
  }

  // Monthly Attendance Breakdown Table
  drawSafeText(
    p2,
    "MONTHLY ATTENDANCE SUMMARY TABLE",
    MARGIN,
    y2,
    fonts.bold,
    10.5,
    COLOR_INK
  );
  y2 -= 12;

  const cols = [125, 80, 80, 80, 70, 88];
  const headers = ["Month", "Present", "Leaves", "Absent", "WFH", "Rate (%)"];
  const drawTableHeader = (page: PDFPage, topY: number) => {
    page.drawRectangle({
      x: MARGIN,
      y: topY - 22,
      width: CONTENT_W,
      height: 22,
      color: COLOR_INK,
    });
    let cx = MARGIN + 10;
    headers.forEach((h, i) => {
      drawSafeText(page, h, cx, topY - 15, fonts.bold, 8.5, COLOR_WHITE);
      cx += cols[i];
    });
    return topY - 22;
  };

  let curPage = p2;
  let curY = drawTableHeader(curPage, y2);

  if (input.monthlyRows.length === 0) {
    curPage.drawRectangle({
      x: MARGIN,
      y: curY - 24,
      width: CONTENT_W,
      height: 24,
      color: COLOR_SOFT_BG,
      borderColor: COLOR_BORDER,
      borderWidth: 0.7,
    });
    drawSafeText(curPage, "No monthly attendance rows available yet.", MARGIN + 12, curY - 15, fonts.regular, 9, COLOR_MUTED);
    curY -= 24;
  } else {
    for (let idx = 0; idx < input.monthlyRows.length; idx += 1) {
      if (curY - 22 < 56) {
        curPage = pdfDoc.addPage([PAGE_W, PAGE_H]);
        drawDroxcareHeader(
          curPage,
          logoImage,
          fonts,
          `${input.employee.name} - Continued`,
          "MONTHLY REPORT"
        );
        curY = drawTableHeader(curPage, PAGE_H - 96);
      }

      const row = input.monthlyRows[idx];
      const total = row.present + row.leaves + row.absent;
      const rate = total > 0 ? Math.round((row.present / total) * 100) : 100;

      curPage.drawRectangle({
        x: MARGIN,
        y: curY - 20,
        width: CONTENT_W,
        height: 20,
        color: idx % 2 === 0 ? COLOR_WHITE : COLOR_SOFT_BG,
        borderColor: COLOR_BORDER,
        borderWidth: 0.4,
      });

      let cx = MARGIN + 10;
      const vals = [
        row.monthLabel,
        `${row.present}`,
        `${row.leaves}`,
        `${row.absent}`,
        `${row.wfh}`,
        `${rate}%`,
      ];
      vals.forEach((v, cIdx) => {
        drawSafeText(
          curPage,
          v,
          cx,
          curY - 13,
          cIdx === 0 || cIdx === 5 ? fonts.bold : fonts.regular,
          8.5,
          cIdx === 3 && row.absent > 0 ? COLOR_ROSE : COLOR_INK
        );
        cx += cols[cIdx];
      });
      curY -= 20;
    }
  }

  // Recent Leave & WFH Request Log
  curY -= 22;
  const combinedLogs = [
    ...input.leaves.map((l) => ({
      kind: l.leaveType === "UL" ? "Unpaid Leave (UL)" : `Leave (${l.leaveType || "PL"})`,
      dates: `${l.fromDate} -> ${l.toDate}`,
      status: l.deletionRequested ? "Deletion Req." : l.status,
      reason: l.reason || "-",
    })),
    ...input.wfhRequests.map((w) => ({
      kind: "WFH",
      dates: `${w.fromDate} -> ${w.toDate}`,
      status: w.deletionRequested ? "Deletion Req." : w.status,
      reason: w.reason || "-",
    })),
  ].slice(0, 14);

  if (combinedLogs.length > 0) {
    if (curY - 70 < 56) {
      curPage = pdfDoc.addPage([PAGE_W, PAGE_H]);
      drawDroxcareHeader(
        curPage,
        logoImage,
        fonts,
        `${input.employee.name} - Request Log`,
        "REQUEST HISTORY"
      );
      curY = PAGE_H - 96;
    }

    drawSafeText(
      curPage,
      "RECENT LEAVE & WFH REQUEST HISTORY",
      MARGIN,
      curY,
      fonts.bold,
      10.5,
      COLOR_INK
    );
    curY -= 12;

    const reqCols = [105, 130, 75, 213];
    const drawReqHeader = (page: PDFPage, topY: number) => {
      page.drawRectangle({
        x: MARGIN,
        y: topY - 22,
        width: CONTENT_W,
        height: 22,
        color: COLOR_INK,
      });
      let rx = MARGIN + 10;
      ["Type", "Dates", "Status", "Reason"].forEach((h, i) => {
        drawSafeText(page, h, rx, topY - 15, fonts.bold, 8.5, COLOR_WHITE);
        rx += reqCols[i];
      });
      return topY - 22;
    };

    curY = drawReqHeader(curPage, curY);

    for (let idx = 0; idx < combinedLogs.length; idx += 1) {
      if (curY - 20 < 54) {
        curPage = pdfDoc.addPage([PAGE_W, PAGE_H]);
        drawDroxcareHeader(
          curPage,
          logoImage,
          fonts,
          `${input.employee.name} - Request Log`,
          "REQUEST HISTORY"
        );
        curY = drawReqHeader(curPage, PAGE_H - 96);
      }

      const log = combinedLogs[idx];
      curPage.drawRectangle({
        x: MARGIN,
        y: curY - 20,
        width: CONTENT_W,
        height: 20,
        color: idx % 2 === 0 ? COLOR_WHITE : COLOR_SOFT_BG,
        borderColor: COLOR_BORDER,
        borderWidth: 0.4,
      });
      let rx = MARGIN + 10;
      [log.kind, log.dates, log.status.toUpperCase(), log.reason].forEach((val, cIdx) => {
        const colColor =
          cIdx === 2
            ? log.status === "approved"
              ? COLOR_EMERALD
              : log.status === "rejected"
              ? COLOR_ROSE
              : COLOR_ORANGE
            : COLOR_INK;
        drawSafeText(
          curPage,
          val,
          rx,
          curY - 13,
          cIdx === 2 || cIdx === 0 ? fonts.bold : fonts.regular,
          8,
          colColor,
          { maxWidth: reqCols[cIdx] - 10 }
        );
        rx += reqCols[cIdx];
      });
      curY -= 20;
    }
  }

  // Stamp running footers across all pages
  const allPages = pdfDoc.getPages();
  allPages.forEach((page, i) => {
    drawDroxcareFooter(page, fonts, i + 1, allPages.length, generatedLabel);
  });

  return pdfDoc.save();
}

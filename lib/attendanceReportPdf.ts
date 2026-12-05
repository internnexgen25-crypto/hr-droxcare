import { PDFDocument, PDFImage, PDFPage, StandardFonts, rgb } from "pdf-lib";

export interface AttendanceReportEmployeeRow {
  employeeCode: string;
  employeeName: string;
  designation?: string;
  department?: string;
  present: number;
  leaves: number;
  absent: number;
}

export interface MonthlyAttendanceReportInput {
  monthLabel: string;
  rawRange?: string;
  fileName?: string;
  companyName?: string;
  searchFilter?: string;
  rows: AttendanceReportEmployeeRow[];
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
const COLOR_EMERALD = rgb(0.063, 0.725, 0.506); // #10B981
const COLOR_ROSE = rgb(0.882, 0.114, 0.282); // #E11D48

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

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(",")[1] || "";
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function fetchPublicAssetBytes(path: string): Promise<Uint8Array | null> {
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

export interface ComputedAttendanceStats {
  totalStaff: number;
  totalPresent: number;
  totalLeaves: number;
  totalAbsent: number;
  totalDays: number;
  presentRatePct: number;
  zeroAbsentCount: number;
  tiers: Array<{ label: string; count: number; color: string }>;
}

export function computeAttendanceReportStats(rows: AttendanceReportEmployeeRow[]): ComputedAttendanceStats {
  const totalStaff = rows.length;
  const totalPresent = rows.reduce((s, r) => s + Math.max(0, Number(r.present) || 0), 0);
  const totalLeaves = rows.reduce((s, r) => s + Math.max(0, Number(r.leaves) || 0), 0);
  const totalAbsent = rows.reduce((s, r) => s + Math.max(0, Number(r.absent) || 0), 0);
  const totalDays = totalPresent + totalLeaves + totalAbsent;
  const presentRatePct = totalDays > 0 ? Math.round((totalPresent / totalDays) * 100) : 0;

  let zeroAbsentCount = 0;
  let tier95 = 0;
  let tier85 = 0;
  let tier75 = 0;
  let tierLow = 0;

  for (const r of rows) {
    const p = Math.max(0, Number(r.present) || 0);
    const l = Math.max(0, Number(r.leaves) || 0);
    const a = Math.max(0, Number(r.absent) || 0);
    const tot = p + l + a;
    if (a === 0 && tot > 0) zeroAbsentCount += 1;
    const rate = tot > 0 ? (p / tot) * 100 : 0;
    if (rate >= 95) tier95 += 1;
    else if (rate >= 85) tier85 += 1;
    else if (rate >= 75) tier75 += 1;
    else tierLow += 1;
  }

  return {
    totalStaff,
    totalPresent,
    totalLeaves,
    totalAbsent,
    totalDays,
    presentRatePct,
    zeroAbsentCount,
    tiers: [
      { label: "Excellent (>= 95%)", count: tier95, color: "#10B981" },
      { label: "Good (85% - 94%)", count: tier85, color: "#3B82F6" },
      { label: "Moderate (75% - 84%)", count: tier75, color: "#FF5800" },
      { label: "Needs Review (< 75%)", count: tierLow, color: "#F43F5E" },
    ],
  };
}

function renderMixAndTierChartsPng(stats: ComputedAttendanceStats): Uint8Array | null {
  if (typeof document === "undefined") return null;
  const W = 1120;
  const H = 390;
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

  const cx = 148;
  const cy = 216;
  const radius = 102;
  const ringW = 28;

  if (stats.totalDays === 0) {
    ctx.strokeStyle = "#E2E8F0";
    ctx.lineWidth = ringW;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    const slices = [
      { v: stats.totalPresent, color: "#10B981" },
      { v: stats.totalLeaves, color: "#FF5800" },
      { v: stats.totalAbsent, color: "#F43F5E" },
    ];
    let angle = -Math.PI / 2;
    for (const s of slices) {
      if (s.v <= 0) continue;
      const sweep = (s.v / stats.totalDays) * Math.PI * 2;
      ctx.strokeStyle = s.color;
      ctx.lineWidth = ringW;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, angle, angle + sweep);
      ctx.stroke();
      angle += sweep;
    }
  }

  // Center label
  ctx.fillStyle = "#121214";
  ctx.font = "bold 38px system-ui, -apple-system, Segoe UI, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(`${stats.presentRatePct}%`, cx, cy + 4);
  ctx.fillStyle = "#64748B";
  ctx.font = "600 16px system-ui, -apple-system, Segoe UI, sans-serif";
  ctx.fillText("Present Rate", cx, cy + 28);

  const dLegend = [
    { label: "Present Days", value: stats.totalPresent, color: "#10B981" },
    { label: "Paid Leaves", value: stats.totalLeaves, color: "#FF5800" },
    { label: "Absent / LOP", value: stats.totalAbsent, color: "#F43F5E" },
  ];
  ctx.textAlign = "left";
  dLegend.forEach((item, idx) => {
    const ly = 144 + idx * 64;
    const pct = stats.totalDays > 0 ? Math.round((item.value / stats.totalDays) * 100) : 0;
    ctx.fillStyle = item.color;
    drawRoundedRectCanvas(ctx, 294, ly - 14, 16, 16, 4);
    ctx.fill();
    ctx.fillStyle = "#475569";
    ctx.font = "600 17px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.fillText(item.label, 320, ly);
    ctx.fillStyle = "#121214";
    ctx.font = "bold 21px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.fillText(`${item.value} d (${pct}%)`, 320, ly + 26);
  });

  // Right card: Staff Attendance Tier Distribution
  const rightX = 564;
  const rightW = W - rightX;
  drawCard(rightX, 0, rightW, H);
  ctx.fillStyle = "#121214";
  ctx.font = "bold 24px system-ui, -apple-system, Segoe UI, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText("Staff Punctuality Brackets", rightX + 30, 44);

  const denom = Math.max(1, stats.totalStaff);
  stats.tiers.forEach((t, idx) => {
    const ty = 104 + idx * 66;
    ctx.fillStyle = "#334155";
    ctx.font = "600 17px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(t.label, rightX + 30, ty);

    ctx.fillStyle = "#121214";
    ctx.font = "bold 17px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.textAlign = "right";
    const share = stats.totalStaff > 0 ? Math.round((t.count / stats.totalStaff) * 100) : 0;
    ctx.fillText(`${t.count} staff (${share}%)`, rightX + rightW - 30, ty);

    const barX = rightX + 30;
    const barW = rightW - 60;
    ctx.fillStyle = "#F1F5F9";
    drawRoundedRectCanvas(ctx, barX, ty + 14, barW, 18, 9);
    ctx.fill();

    const fillW = t.count > 0 ? Math.max(14, (t.count / denom) * barW) : 0;
    if (fillW > 0) {
      ctx.fillStyle = t.color;
      drawRoundedRectCanvas(ctx, barX, ty + 14, fillW, 18, 9);
      ctx.fill();
    }
  });

  return dataUrlToUint8Array(canvas.toDataURL("image/png"));
}

function renderEmployeeBreakdownBarChartPng(rows: AttendanceReportEmployeeRow[]): Uint8Array | null {
  if (typeof document === "undefined") return null;
  const W = 1120;
  const H = 430;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.fillStyle = "#FFFFFF";
  drawRoundedRectCanvas(ctx, 0, 0, W, H, 20);
  ctx.fill();
  ctx.strokeStyle = "#E5E7EB";
  ctx.lineWidth = 2;
  drawRoundedRectCanvas(ctx, 1, 1, W - 2, H - 2, 20);
  ctx.stroke();

  const sorted = [...rows].sort((a, b) => {
    const da = (Number(b.present) || 0) - (Number(a.present) || 0);
    if (da !== 0) return da;
    return String(a.employeeName).localeCompare(String(b.employeeName));
  });
  const displayRows = sorted.slice(0, 14);

  ctx.fillStyle = "#121214";
  ctx.font = "bold 23px system-ui, -apple-system, Segoe UI, sans-serif";
  ctx.textAlign = "left";
  const titleSuffix = rows.length > 14 ? ` (Top 14 of ${rows.length} Staff)` : "";
  ctx.fillText(`Employee Attendance Comparison${titleSuffix}`, 30, 44);

  const legend = [
    { label: "Present", color: "#10B981" },
    { label: "Leaves", color: "#FF5800" },
    { label: "Absent", color: "#F43F5E" },
  ];
  let lx = W - 340;
  ctx.font = "600 17px system-ui, -apple-system, Segoe UI, sans-serif";
  for (const item of legend) {
    ctx.fillStyle = item.color;
    drawRoundedRectCanvas(ctx, lx, 27, 16, 16, 4);
    ctx.fill();
    ctx.fillStyle = "#424242";
    ctx.fillText(item.label, lx + 23, 41);
    lx += item.label.length * 10 + 46;
  }

  if (displayRows.length === 0) {
    ctx.fillStyle = "#94A3B8";
    ctx.font = "500 22px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("No attendance records available for chart preview.", W / 2, H / 2 + 12);
    return dataUrlToUint8Array(canvas.toDataURL("image/png"));
  }

  const padL = 68;
  const padR = 30;
  const padT = 82;
  const padB = 90;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxDayTotal = Math.max(
    30,
    ...displayRows.map(
      (r) =>
        Math.max(0, Number(r.present) || 0) +
        Math.max(0, Number(r.leaves) || 0) +
        Math.max(0, Number(r.absent) || 0)
    )
  );
  const yMax = Math.ceil(maxDayTotal / 5) * 5;

  // Gridlines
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

  // Stacked vertical bars per employee
  const slotW = plotW / displayRows.length;
  const barW = Math.min(44, Math.max(18, slotW * 0.56));

  displayRows.forEach((row, idx) => {
    const cx = padL + idx * slotW + slotW / 2;
    const bx = cx - barW / 2;
    const p = Math.max(0, Number(row.present) || 0);
    const l = Math.max(0, Number(row.leaves) || 0);
    const a = Math.max(0, Number(row.absent) || 0);

    let cursorY = padT + plotH;
    const segments = [
      { v: p, color: "#10B981" },
      { v: l, color: "#FF5800" },
      { v: a, color: "#F43F5E" },
    ];

    for (const seg of segments) {
      if (seg.v <= 0) continue;
      const segH = Math.max(3, (seg.v / yMax) * plotH);
      cursorY -= segH;
      ctx.fillStyle = seg.color;
      ctx.fillRect(bx, cursorY, barW, segH);
    }

    // Total present days above stack
    ctx.fillStyle = "#1E293B";
    ctx.font = "bold 14px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(String(p), cx, cursorY - 7);

    // Employee label rotated slightly if dense
    const rawFirst = String(row.employeeName || row.employeeCode || "").trim();
    const shortLabel =
      rawFirst.length > 10 ? `${rawFirst.split(/\s+/)[0].slice(0, 9)}.` : rawFirst;

    ctx.save();
    ctx.translate(cx, padT + plotH + 18);
    ctx.rotate(-Math.PI / 5);
    ctx.fillStyle = "#334155";
    ctx.font = "600 14px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(shortLabel, 4, 10);
    ctx.restore();
  });

  return dataUrlToUint8Array(canvas.toDataURL("image/png"));
}

async function tryEmbedImage(pdfDoc: PDFDocument, bytes?: Uint8Array | null): Promise<PDFImage | null> {
  if (!bytes || bytes.length === 0) return null;
  try {
    return await pdfDoc.embedPng(bytes);
  } catch {
    try {
      return await pdfDoc.embedJpg(bytes);
    } catch {
      return null;
    }
  }
}

export async function createMonthlyAttendanceReportPdfBytes(
  input: MonthlyAttendanceReportInput
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  const regular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fonts = { regular, bold };

  const stats = computeAttendanceReportStats(input.rows);
  const logoImage = await tryEmbedImage(pdfDoc, input.logoBytes);
  const mixChartImg = await tryEmbedImage(pdfDoc, renderMixAndTierChartsPng(stats));
  const barChartImg = await tryEmbedImage(pdfDoc, renderEmployeeBreakdownBarChartPng(input.rows));

  const generatedAtIst = `${new Date().toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })} IST`;

  // ==================== PAGE 1: EXECUTIVE ANALYTICS ====================
  const p1 = pdfDoc.addPage([PAGE_W, PAGE_H]);

  // Top Header Banner
  const headerH = 92;
  p1.drawRectangle({ x: 0, y: PAGE_H - headerH, width: PAGE_W, height: headerH, color: COLOR_INK });
  p1.drawRectangle({ x: 0, y: PAGE_H - headerH, width: PAGE_W, height: 4, color: COLOR_ORANGE });

  let titleX = MARGIN;
  if (logoImage) {
    const aspect = logoImage.width / Math.max(1, logoImage.height);
    const lh = 34;
    const lw = Math.min(120, lh * aspect);
    p1.drawImage(logoImage, { x: MARGIN, y: PAGE_H - 58, width: lw, height: lh });
    titleX = MARGIN + lw + 14;
  }

  drawSafeText(p1, "ATTENDANCE ANALYTICS & REPORT", titleX, PAGE_H - 38, bold, 16, COLOR_WHITE);
  drawSafeText(
    p1,
    input.companyName || "NEXGEN CONSUMER ELECTRONIC SERVICES PVT. LTD.",
    titleX,
    PAGE_H - 55,
    regular,
    9,
    rgb(0.82, 0.85, 0.9)
  );
  drawSafeText(
    p1,
    `Period: ${input.monthLabel}${input.rawRange ? `  |  Range: ${input.rawRange}` : ""}${
      input.searchFilter ? `  |  Filter: "${input.searchFilter}"` : ""
    }`,
    titleX,
    PAGE_H - 72,
    bold,
    9.5,
    rgb(1, 0.67, 0.5)
  );
  drawSafeText(p1, `Generated: ${generatedAtIst}`, PAGE_W - MARGIN, PAGE_H - 38, regular, 8.5, rgb(0.75, 0.78, 0.84), {
    align: "right",
  });
  drawSafeText(p1, `Roster Count: ${stats.totalStaff} Staff`, PAGE_W - MARGIN, PAGE_H - 54, bold, 9, COLOR_WHITE, {
    align: "right",
  });

  let y = PAGE_H - headerH - 24;

  // Section 1: KPI Cards
  drawSafeText(p1, "1. EXECUTIVE ATTENDANCE SUMMARY", MARGIN, y, bold, 10.5, COLOR_INK);
  y -= 14;

  const kpiGap = 8;
  const kpiCount = 5;
  const kpiW = (CONTENT_W - kpiGap * (kpiCount - 1)) / kpiCount;
  const kpiH = 62;
  const kpis = [
    { label: "Total Staff", value: String(stats.totalStaff), sub: `${stats.zeroAbsentCount} zero-absent`, accent: COLOR_INK },
    { label: "Present Days", value: String(stats.totalPresent), sub: "Recorded days", accent: COLOR_EMERALD },
    { label: "Paid Leaves", value: String(stats.totalLeaves), sub: "Approved/logged", accent: COLOR_ORANGE },
    { label: "Absent / LOP", value: String(stats.totalAbsent), sub: "Unpaid/absent", accent: COLOR_ROSE },
    { label: "Present Rate", value: `${stats.presentRatePct}%`, sub: `${stats.totalDays} total days`, accent: COLOR_INK },
  ];

  kpis.forEach((k, idx) => {
    const kx = MARGIN + idx * (kpiW + kpiGap);
    p1.drawRectangle({
      x: kx,
      y: y - kpiH,
      width: kpiW,
      height: kpiH,
      color: idx === 4 ? COLOR_PEACH_BG : COLOR_SOFT_BG,
      borderColor: idx === 4 ? COLOR_ORANGE : COLOR_BORDER,
      borderWidth: 1,
    });
    p1.drawRectangle({ x: kx, y: y - 4, width: kpiW, height: 4, color: k.accent });
    drawSafeText(p1, k.label, kx + 9, y - 20, bold, 8, COLOR_MUTED);
    drawSafeText(p1, k.value, kx + 9, y - 41, bold, 16, k.accent, { maxWidth: kpiW - 18 });
    drawSafeText(p1, k.sub, kx + 9, y - 54, regular, 7.2, COLOR_SLATE, { maxWidth: kpiW - 18 });
  });

  y -= kpiH + 22;

  // Section 2: Attendance Mix & Punctuality Charts
  drawSafeText(p1, "2. VISUAL ANALYTICS & BREAKDOWN", MARGIN, y, bold, 10.5, COLOR_INK);
  y -= 10;

  const mixChartH = 182;
  if (mixChartImg) {
    p1.drawImage(mixChartImg, { x: MARGIN, y: y - mixChartH, width: CONTENT_W, height: mixChartH });
  } else {
    // Clean vector chart card fallback (e.g. Node unit tests / SSR)
    p1.drawRectangle({
      x: MARGIN,
      y: y - mixChartH,
      width: CONTENT_W,
      height: mixChartH,
      color: COLOR_SOFT_BG,
      borderColor: COLOR_BORDER,
      borderWidth: 1,
    });
    drawSafeText(p1, "Attendance Share & Punctuality Tiers", MARGIN + 14, y - 22, bold, 10, COLOR_INK);
    const total = Math.max(1, stats.totalDays);
    const barMaxW = CONTENT_W - 180;
    const shareRows = [
      { label: "Present Days", count: stats.totalPresent, color: COLOR_EMERALD },
      { label: "Paid Leaves", count: stats.totalLeaves, color: COLOR_ORANGE },
      { label: "Absent / LOP", count: stats.totalAbsent, color: COLOR_ROSE },
    ];
    shareRows.forEach((sr, idx) => {
      const sy = y - 50 - idx * 34;
      drawSafeText(p1, sr.label, MARGIN + 14, sy, bold, 8.5, COLOR_SLATE);
      p1.drawRectangle({ x: MARGIN + 110, y: sy - 2, width: barMaxW, height: 12, color: COLOR_WHITE });
      const w = (sr.count / total) * barMaxW;
      if (w > 0) p1.drawRectangle({ x: MARGIN + 110, y: sy - 2, width: w, height: 12, color: sr.color });
      drawSafeText(
        p1,
        `${sr.count} d (${Math.round((sr.count / total) * 100)}%)`,
        MARGIN + CONTENT_W - 14,
        sy,
        bold,
        8.5,
        COLOR_INK,
        { align: "right" }
      );
    });
  }

  y -= mixChartH + 16;

  // Section 3: Employee Attendance Comparison Chart
  const barChartH = 202;
  if (barChartImg) {
    p1.drawImage(barChartImg, { x: MARGIN, y: y - barChartH, width: CONTENT_W, height: barChartH });
  } else {
    p1.drawRectangle({
      x: MARGIN,
      y: y - barChartH,
      width: CONTENT_W,
      height: barChartH,
      color: COLOR_SOFT_BG,
      borderColor: COLOR_BORDER,
      borderWidth: 1,
    });
    drawSafeText(p1, "Staff Attendance Comparison (Vector Preview)", MARGIN + 14, y - 22, bold, 10, COLOR_INK);
    const preview = input.rows.slice(0, 6);
    preview.forEach((r, idx) => {
      const ry = y - 46 - idx * 24;
      const tot = Math.max(1, r.present + r.leaves + r.absent);
      drawSafeText(p1, r.employeeName, MARGIN + 14, ry, regular, 8.5, COLOR_INK, { maxWidth: 115 });
      const bw = CONTENT_W - 210;
      const pw = (Math.max(0, r.present) / tot) * bw;
      if (pw > 0) p1.drawRectangle({ x: MARGIN + 135, y: ry - 2, width: pw, height: 10, color: COLOR_EMERALD });
      drawSafeText(p1, `${r.present}P / ${r.leaves}L / ${r.absent}A`, MARGIN + CONTENT_W - 14, ry, bold, 8, COLOR_SLATE, {
        align: "right",
      });
    });
  }

  // ==================== PAGE 2+: COMPLETE ROSTER TABLE ====================
  const sortedRows = [...input.rows].sort((a, b) =>
    String(a.employeeName).localeCompare(String(b.employeeName))
  );

  const rowH = 22;
  const maxRowsPerPage = 28;
  const chunks: AttendanceReportEmployeeRow[][] = [];
  for (let i = 0; i < sortedRows.length; i += maxRowsPerPage) {
    chunks.push(sortedRows.slice(i, i + maxRowsPerPage));
  }
  if (chunks.length === 0) chunks.push([]);

  let globalRowIndex = 0;
  chunks.forEach((chunk, chunkIdx) => {
    const page = pdfDoc.addPage([PAGE_W, PAGE_H]);

    // Compact header bar on table pages
    page.drawRectangle({ x: 0, y: PAGE_H - 54, width: PAGE_W, height: 54, color: COLOR_INK });
    page.drawRectangle({ x: 0, y: PAGE_H - 54, width: PAGE_W, height: 3, color: COLOR_ORANGE });
    drawSafeText(
      page,
      `STAFF ATTENDANCE ROSTER - ${input.monthLabel.toUpperCase()}`,
      MARGIN,
      PAGE_H - 30,
      bold,
      12,
      COLOR_WHITE
    );
    drawSafeText(
      page,
      `Detailed Attendance Register${chunks.length > 1 ? ` (Part ${chunkIdx + 1}/${chunks.length})` : ""}`,
      PAGE_W - MARGIN,
      PAGE_H - 30,
      regular,
      8.5,
      rgb(0.8, 0.84, 0.9),
      { align: "right" }
    );

    let ty = PAGE_H - 78;

    // Column headers
    const cols = {
      idx: MARGIN + 8,
      code: MARGIN + 34,
      name: MARGIN + 96,
      role: MARGIN + 245,
      present: MARGIN + 382,
      leaves: MARGIN + 432,
      absent: MARGIN + 478,
      rate: MARGIN + CONTENT_W - 10,
    };

    page.drawRectangle({ x: MARGIN, y: ty - 22, width: CONTENT_W, height: 22, color: COLOR_INK });
    drawSafeText(page, "#", cols.idx, ty - 14, bold, 8, COLOR_WHITE);
    drawSafeText(page, "CODE", cols.code, ty - 14, bold, 8, COLOR_WHITE);
    drawSafeText(page, "EMPLOYEE NAME", cols.name, ty - 14, bold, 8, COLOR_WHITE);
    drawSafeText(page, "DESIGNATION / DEPT", cols.role, ty - 14, bold, 8, COLOR_WHITE);
    drawSafeText(page, "PRESENT", cols.present, ty - 14, bold, 8, COLOR_WHITE, { align: "right" });
    drawSafeText(page, "LEAVES", cols.leaves, ty - 14, bold, 8, COLOR_WHITE, { align: "right" });
    drawSafeText(page, "ABSENT", cols.absent, ty - 14, bold, 8, COLOR_WHITE, { align: "right" });
    drawSafeText(page, "RATE", cols.rate, ty - 14, bold, 8, COLOR_WHITE, { align: "right" });
    ty -= 22;

    if (chunk.length === 0) {
      page.drawRectangle({
        x: MARGIN,
        y: ty - 34,
        width: CONTENT_W,
        height: 34,
        color: COLOR_SOFT_BG,
        borderColor: COLOR_BORDER,
        borderWidth: 1,
      });
      drawSafeText(page, "No attendance records recorded for this month.", MARGIN + CONTENT_W / 2, ty - 21, regular, 9.5, COLOR_MUTED, {
        align: "center",
      });
      return;
    }

    chunk.forEach((r, idx) => {
      globalRowIndex += 1;
      const ryTop = ty;
      const bg = idx % 2 === 0 ? COLOR_WHITE : COLOR_SOFT_BG;
      page.drawRectangle({
        x: MARGIN,
        y: ryTop - rowH,
        width: CONTENT_W,
        height: rowH,
        color: bg,
        borderColor: COLOR_BORDER,
        borderWidth: 0.5,
      });

      const p = Math.max(0, Number(r.present) || 0);
      const l = Math.max(0, Number(r.leaves) || 0);
      const a = Math.max(0, Number(r.absent) || 0);
      const tot = p + l + a;
      const ratePct = tot > 0 ? Math.round((p / tot) * 100) : 0;
      const rateColor = ratePct >= 90 ? COLOR_EMERALD : ratePct >= 75 ? COLOR_ORANGE : COLOR_ROSE;
      const roleText = [r.designation, r.department].filter(Boolean).join(" / ") || "-";

      const textY = ryTop - 14.5;
      drawSafeText(page, String(globalRowIndex), cols.idx, textY, regular, 8.2, COLOR_MUTED);
      drawSafeText(page, r.employeeCode || "-", cols.code, textY, bold, 8.2, COLOR_SLATE, { maxWidth: 56 });
      drawSafeText(page, r.employeeName || "-", cols.name, textY, bold, 8.5, COLOR_INK, { maxWidth: 142 });
      drawSafeText(page, roleText, cols.role, textY, regular, 8, COLOR_MUTED, { maxWidth: 100 });
      drawSafeText(page, String(p), cols.present, textY, bold, 8.5, COLOR_EMERALD, { align: "right" });
      drawSafeText(page, String(l), cols.leaves, textY, bold, 8.5, COLOR_ORANGE, { align: "right" });
      drawSafeText(page, String(a), cols.absent, textY, bold, 8.5, a > 0 ? COLOR_ROSE : COLOR_MUTED, { align: "right" });
      drawSafeText(page, `${ratePct}%`, cols.rate, textY, bold, 8.5, rateColor, { align: "right" });

      ty -= rowH;
    });

    // Draw Totals Row at bottom of final table chunk
    if (chunkIdx === chunks.length - 1) {
      page.drawRectangle({
        x: MARGIN,
        y: ty - 24,
        width: CONTENT_W,
        height: 24,
        color: COLOR_PEACH_BG,
        borderColor: COLOR_ORANGE,
        borderWidth: 1,
      });
      const totY = ty - 15.5;
      drawSafeText(page, `TOTAL (${stats.totalStaff} STAFF)`, cols.code, totY, bold, 8.8, COLOR_INK);
      drawSafeText(page, String(stats.totalPresent), cols.present, totY, bold, 9, COLOR_EMERALD, { align: "right" });
      drawSafeText(page, String(stats.totalLeaves), cols.leaves, totY, bold, 9, COLOR_ORANGE, { align: "right" });
      drawSafeText(page, String(stats.totalAbsent), cols.absent, totY, bold, 9, COLOR_ROSE, { align: "right" });
      drawSafeText(page, `${stats.presentRatePct}%`, cols.rate, totY, bold, 9, COLOR_ORANGE, { align: "right" });
    }
  });

  // Consistent footers on all pages
  const allPages = pdfDoc.getPages();
  allPages.forEach((pg, index) => {
    pg.drawLine({
      start: { x: MARGIN, y: 34 },
      end: { x: PAGE_W - MARGIN, y: 34 },
      thickness: 0.6,
      color: COLOR_BORDER,
    });
    drawSafeText(
      pg,
      "Confidential HR Attendance Report - Generated via Droxcare HRIS",
      MARGIN,
      20,
      fonts.regular,
      8,
      COLOR_MUTED
    );
    drawSafeText(
      pg,
      `Page ${index + 1} of ${allPages.length}`,
      PAGE_W - MARGIN,
      20,
      fonts.bold,
      8,
      COLOR_SLATE,
      { align: "right" }
    );
  });

  return pdfDoc.save();
}

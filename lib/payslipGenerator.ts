import { PDFDocument, PDFPage, StandardFonts, rgb } from "pdf-lib";

export type PayslipInput = {
  employeeName: string;
  employeeId: string;
  monthLabel: string;
  department: string;
  designation: string;
  doj: string;
  bankAccount: string;
  ifscCode: string;
  monthDays: number;
  lopDays: number;
  empDays: number;
  basicM: number;
  hraM: number;
  otherAllowancesM: number;
  telephoneExpensesM: number;
  incentiveM: number;
  totalGrossSalaryM: number;
  basicA: number;
  hraA: number;
  otherAllowancesA: number;
  telephoneExpensesA: number;
  incentiveA: number;
  foodAllowancesA: number;
  grossA: number;
  pf: number;
  esi: number;
  pt: number;
  otherDeductions: number;
  totalDeduction: number;
  netTotal: number;
  isDirect?: boolean;
  isIntern?: boolean;
  deductionReasons?: string[];
};

type TextOptions = {
  size?: number;
  bold?: boolean;
  align?: "left" | "center" | "right";
  maxWidth?: number;
  minSize?: number;
};

const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;
const MARGIN_X = 36;

function drawText(
  page: PDFPage,
  textInput: string | number,
  x: number,
  y: number,
  font: { normal: any; bold: any },
  options: TextOptions = {}
) {
  const text = String(textInput ?? "");
  const baseSize = options.size ?? 10;
  const minSize = options.minSize ?? 7;
  const activeFont = options.bold ? font.bold : font.normal;
  let size = baseSize;
  if (options.maxWidth) {
    while (size > minSize && activeFont.widthOfTextAtSize(text, size) > options.maxWidth) {
      size -= 0.5;
    }
  }
  const width = activeFont.widthOfTextAtSize(text, size);
  let drawX = x;
  if (options.align === "center") drawX = x - width / 2;
  if (options.align === "right") drawX = x - width;
  page.drawText(text, { x: drawX, y, size, font: activeFont, color: rgb(0, 0, 0) });
}

function drawLine(
  page: PDFPage,
  x1: number,
  y1: number,
  x2: number,
  y2: number
) {
  page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 1, color: rgb(0, 0, 0) });
}

function toWords(value: number): string {
  const safe = Math.max(0, Math.floor(value));
  if (safe === 0) return "Zero";

  const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
  const teens = ["Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

  const twoDigits = (num: number): string => {
    if (num === 0) return "";
    if (num < 10) return ones[num];
    if (num < 20) return teens[num - 10];
    const t = Math.floor(num / 10);
    const o = num % 10;
    return `${tens[t]}${o ? " " + ones[o] : ""}`;
  };

  const threeDigits = (num: number): string => {
    const h = Math.floor(num / 100);
    const r = num % 100;
    if (h === 0) return twoDigits(r);
    const tail = twoDigits(r);
    return `${ones[h]} Hundred${tail ? " " + tail : ""}`;
  };

  const parts: string[] = [];
  const crore = Math.floor(safe / 10000000);
  const lakh = Math.floor((safe % 10000000) / 100000);
  const thousand = Math.floor((safe % 100000) / 1000);
  const rest = safe % 1000;

  if (crore) parts.push(`${threeDigits(crore)} Crore`);
  if (lakh) parts.push(`${threeDigits(lakh)} Lakh`);
  if (thousand) parts.push(`${threeDigits(thousand)} Thousand`);
  if (rest) parts.push(threeDigits(rest));

  return parts.join(" ").trim();
}

export async function createPayslipPdfBytes(input: PayslipInput): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  const page = pdfDoc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  const normalFont = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const font = { normal: normalFont, bold: boldFont };

  const headerY = 800;
  drawText(page, "NEXGEN CONSUMER ELECTRONIC SERVICES PVT LTD.", PAGE_WIDTH / 2, headerY, font, { size: 12, bold: true, align: "center" });
  drawLine(page, MARGIN_X, headerY - 12, PAGE_WIDTH - MARGIN_X, headerY - 12);
  drawText(
    page,
    "603,6 Floor 9 Business Bay Bldg. Khakhar Property, Off New Link Road, Mindspace Malad West",
    PAGE_WIDTH / 2,
    headerY - 26,
    font,
    { size: 8, align: "center" }
  );
  drawText(page, `Payslip for the Month of ${input.monthLabel}`, PAGE_WIDTH / 2, headerY - 52, font, { size: 11, bold: true, align: "center" });

  const boxTop = headerY - 72;
  const boxLeft = MARGIN_X;
  const boxRight = PAGE_WIDTH - MARGIN_X;
  const boxWidth = boxRight - boxLeft;
  const detailRows = 6;
  const detailRowHeight = 22;
  const detailHeight = detailRows * detailRowHeight;
  const boxBottom = boxTop - detailHeight;

  const leftLabels = [
    "Employee Name :",
    "Date Of Joining :",
    "Department :",
    "Designation :",
    "Working Days :",
    "LOP Days :",
  ];
  const leftValues = [
    input.employeeName || "0",
    input.doj || "0",
    input.department || "0",
    input.designation || "0",
    String(input.monthDays ?? 0),
    String(input.lopDays ?? 0),
  ];
  const rightLabels = [
    "Employee ID :",
    "Branch :",
    "Bank A/c No:",
    "IFSC Code :",
    "",
    "",
  ];
  const rightValues = [
    input.employeeId || "0",
    "Nexgen",
    input.bankAccount || "0",
    input.ifscCode || "0",
    "",
    "",
  ];

  drawLine(page, boxLeft, boxTop, boxRight, boxTop);
  drawLine(page, boxLeft, boxBottom, boxRight, boxBottom);
  drawLine(page, boxLeft, boxTop, boxLeft, boxBottom);
  drawLine(page, boxRight, boxTop, boxRight, boxBottom);

  const col1 = boxLeft + 0;
  const col2 = boxLeft + boxWidth * 0.28;
  const col3 = boxLeft + boxWidth * 0.5;
  const col4 = boxLeft + boxWidth * 0.72;
  const col5 = boxRight;

  drawLine(page, col2, boxTop, col2, boxBottom);
  drawLine(page, col3, boxTop, col3, boxBottom);
  drawLine(page, col4, boxTop, col4, boxBottom);

  for (let i = 1; i < detailRows; i += 1) {
    const y = boxTop - i * detailRowHeight;
    drawLine(page, boxLeft, y, boxRight, y);
  }

  for (let i = 0; i < detailRows; i += 1) {
    const rowY = boxTop - i * detailRowHeight - 15;
    const leftLabelX = col1 + 6;
    const leftValueX = col2 + 6;
    const rightLabelX = col3 + 6;
    const rightValueX = col4 + 6;
    const leftLabelMax = col2 - 12 - col1;
    const leftValueMax = col3 - 12 - col2;
    const rightLabelMax = col4 - 12 - col3;
    const rightValueMax = col5 - 12 - col4;
    drawText(page, leftLabels[i], leftLabelX, rowY, font, { size: 9, bold: true, maxWidth: leftLabelMax });
    drawText(page, leftValues[i], leftValueX, rowY, font, { size: 9, maxWidth: leftValueMax, minSize: 7 });
    drawText(page, rightLabels[i], rightLabelX, rowY, font, { size: 9, bold: true, maxWidth: rightLabelMax });
    drawText(page, rightValues[i], rightValueX, rowY, font, { size: 9, maxWidth: rightValueMax, minSize: 7 });
  }
  
  if (input.isDirect) {
    const netTop = boxBottom - 60;
    drawLine(page, boxLeft, netTop, boxRight, netTop);
    drawLine(page, boxLeft, netTop - 30, boxRight, netTop - 30);
    drawText(page, "Net amount Payable for the month:", boxLeft + 6, netTop - 20, font, { size: 10, bold: true });
    drawText(page, `${input.netTotal} /-`, boxRight - 8, netTop - 20, font, { size: 10, bold: true, align: "right" });

    const wordsTop = netTop - 30;
    drawText(page, "Amount (in words):", boxLeft + 6, wordsTop - 20, font, { size: 10, bold: true });
    const words = `${toWords(input.netTotal)} Only/-`;
    drawText(page, words, boxLeft + 120, wordsTop - 20, font, { size: 10 });

    const footerTop = wordsTop - 60;
    drawLine(page, boxLeft, footerTop, boxRight, footerTop);
    drawLine(page, boxLeft, footerTop - 40, boxRight, footerTop - 40);
    drawText(
      page,
      "This is a system generated payslip and does not require a signature",
      PAGE_WIDTH / 2,
      footerTop - 26,
      font,
      { size: 9, align: "center" }
    );
    return pdfDoc.save();
  }

  const tableTop = boxBottom - 24;
  const tableLeft = boxLeft;
  const tableRight = boxRight;
  const tableRows = 8;
  const tableRowHeight = 30;
  const tableHeight = tableRows * tableRowHeight;
  const tableBottom = tableTop - tableHeight;

  drawLine(page, tableLeft, tableTop, tableRight, tableTop);
  drawLine(page, tableLeft, tableBottom, tableRight, tableBottom);
  drawLine(page, tableLeft, tableTop, tableLeft, tableBottom);
  drawLine(page, tableRight, tableTop, tableRight, tableBottom);

  const tCol1 = tableLeft + 0;
  const tCol2 = tableLeft + boxWidth * 0.2;
  const tCol3 = tableLeft + boxWidth * 0.4;
  const tCol4 = tableLeft + boxWidth * 0.6;
  const tCol5 = tableLeft + boxWidth * 0.8;
  const tCol6 = tableRight;

  drawLine(page, tCol2, tableTop, tCol2, tableBottom);
  drawLine(page, tCol3, tableTop, tCol3, tableBottom);
  drawLine(page, tCol4, tableTop, tCol4, tableBottom);
  drawLine(page, tCol5, tableTop, tCol5, tableBottom);

  for (let i = 1; i < tableRows; i += 1) {
    const y = tableTop - i * tableRowHeight;
    drawLine(page, tableLeft, y, tableRight, y);
  }

  const headerTop = tableTop - 4;
  const headerLine1 = headerTop - 2;
  const headerLine2 = headerTop - 12;
  const headerLine3 = headerTop - 22;
  const headerCenterY = tableTop - tableRowHeight / 2 - 4;

  drawText(page, "Salary Heads", (tCol1 + tCol2) / 2, headerCenterY, font, { size: 9, bold: true, align: "center" });

  drawText(page, "Master", (tCol3 + tCol2) / 2, headerLine1, font, { size: 8, bold: true, align: "center" });
  drawText(page, "Amount", (tCol3 + tCol2) / 2, headerLine2, font, { size: 8, bold: true, align: "center" });
  drawText(page, "(Rs.)", (tCol3 + tCol2) / 2, headerLine3, font, { size: 8, bold: true, align: "center" });

  drawText(page, "Actual", (tCol4 + tCol3) / 2, headerLine1, font, { size: 8, bold: true, align: "center" });
  drawText(page, "Amount", (tCol4 + tCol3) / 2, headerLine2, font, { size: 8, bold: true, align: "center" });
  drawText(page, "(Rs.)", (tCol4 + tCol3) / 2, headerLine3, font, { size: 8, bold: true, align: "center" });

  drawText(page, "Deductions", (tCol5 + tCol4) / 2, headerLine1, font, { size: 8, bold: true, align: "center" });
  drawText(page, "Amounts", (tCol5 + tCol4) / 2, headerLine2, font, { size: 8, bold: true, align: "center" });
  drawText(page, "(Rs.)", (tCol5 + tCol4) / 2, headerLine3, font, { size: 8, bold: true, align: "center" });

  drawText(page, "Actual", (tCol6 + tCol5) / 2, headerLine1, font, { size: 8, bold: true, align: "center" });
  drawText(page, "Amounts", (tCol6 + tCol5) / 2, headerLine2, font, { size: 8, bold: true, align: "center" });
  drawText(page, "(Rs.)", (tCol6 + tCol5) / 2, headerLine3, font, { size: 8, bold: true, align: "center" });

  const salaryRows = [
    input.isIntern ? "Monthly Stipend" : "Basic",
    "HRA",
    "Other Allowance",
    "Telephone Expenses",
    "Incentive",
    "Total Earnings : INR",
  ];
  const deductionRows = [
    "PF Employees",
    "ESIC Employee",
    "PT",
    "Other Deduction",
    "",
    "Total Deduction : INR",
  ];

  const masterValues = [
    input.basicM,
    input.hraM,
    input.otherAllowancesM,
    input.telephoneExpensesM,
    input.incentiveM,
    input.totalGrossSalaryM,
  ];
  const actualValues = [
    input.basicA,
    input.hraA,
    input.otherAllowancesA,
    input.telephoneExpensesA,
    input.incentiveA,
    input.grossA,
  ];
  const deductionValues = [
    input.pf,
    input.esi,
    input.pt,
    input.otherDeductions,
    0,
    input.totalDeduction,
  ];

  for (let i = 0; i < salaryRows.length; i += 1) {
    const rowY = tableTop - (i + 2) * tableRowHeight + 5;
    let deductionLabel = deductionRows[i];
    if (deductionLabel === "Other Deduction" && input.deductionReasons && input.deductionReasons.length > 0) {
      const joined = input.deductionReasons.filter(Boolean).join(", ");
      if (joined) deductionLabel = `Other Deduction (${joined})`;
    }
    drawText(page, salaryRows[i], tCol1 + 6, rowY, font, { size: 9, bold: i === salaryRows.length - 1, maxWidth: tCol2 - tCol1 - 12 });
    drawText(page, String(masterValues[i] ?? 0), tCol3 - 8, rowY, font, { size: 9, align: "right" });
    drawText(page, String(actualValues[i] ?? 0), tCol4 - 8, rowY, font, { size: 9, align: "right" });
    drawText(page, deductionLabel, tCol4 + 6, rowY, font, { size: 9, bold: i === deductionRows.length - 1, maxWidth: tCol5 - tCol4 - 12 });
    drawText(page, String(deductionValues[i] ?? 0), tCol6 - 8, rowY, font, { size: 9, align: "right" });
  }

  const netTop = tableBottom - 18;
  drawLine(page, boxLeft, netTop, boxRight, netTop);
  drawLine(page, boxLeft, netTop - 20, boxRight, netTop - 20);
  drawText(page, "Net amount Payable for the month (Subject to TDS, as applicable):", boxLeft + 6, netTop - 14, font, { size: 9, bold: true });
  drawText(page, `${input.netTotal} /-`, boxRight - 8, netTop - 14, font, { size: 9, bold: true, align: "right" });

  const wordsTop = netTop - 20;
  drawText(page, "Amount (in words):", boxLeft + 6, wordsTop - 14, font, { size: 9, bold: true });
  const words = `${toWords(input.netTotal)} Only/-`;
  drawText(page, words, boxLeft + 120, wordsTop - 14, font, { size: 9 });

  const footerTop = wordsTop - 26;
  drawLine(page, boxLeft, footerTop, boxRight, footerTop);
  drawLine(page, boxLeft, footerTop - 40, boxRight, footerTop - 40);
  drawText(
    page,
    "This is a system generated payslip and does not require a signature",
    PAGE_WIDTH / 2,
    footerTop - 26,
    font,
    { size: 9, align: "center" }
  );

  return pdfDoc.save();
}

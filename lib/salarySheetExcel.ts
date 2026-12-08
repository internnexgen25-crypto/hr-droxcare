import ExcelJS from "exceljs";
import {
  SALARY_SHEET_COLUMNS,
  SAMPLE_SHEET_COLORS,
  computeSalarySheetRowMetrics,
  computeSalarySheetTotals,
  defaultSalarySheetName,
  formatDateToYmd,
  numberToIndianRupeesWords,
  parseFlexibleDate,
  type SalarySheetDocument,
  type SalarySheetHighlight,
  type SalarySheetRow,
} from "@/lib/salarySheet";

function sanitizeSheetTabName(raw: string): string {
  const cleaned = String(raw || "Salary Sheet")
    .replace(/[\\/?*\[\]:]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (cleaned || "Salary Sheet").slice(0, 31);
}

function columnLetter(colIndex1Based: number): string {
  let n = colIndex1Based;
  let s = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function thinBorder(): Partial<ExcelJS.Borders> {
  return {
    top: { style: "thin", color: { argb: SAMPLE_SHEET_COLORS.borderThin } },
    left: { style: "thin", color: { argb: SAMPLE_SHEET_COLORS.borderThin } },
    bottom: { style: "thin", color: { argb: SAMPLE_SHEET_COLORS.borderThin } },
    right: { style: "thin", color: { argb: SAMPLE_SHEET_COLORS.borderThin } },
  };
}

function solidFill(argb: string): ExcelJS.Fill {
  return {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb },
  };
}

const COLUMN_WIDTHS = [
  7, // A Sr.No
  11, // B EMP CODE
  26, // C Name
  12, // D Dept
  30, // E Designation
  13, // F DOJ
  16, // G Confirmation Date
  10, // H Gender
  10, // I Status
  12, // J Month Days
  11, // K LOP Days
  15, // L Emp Work Days
  12, // M Basic
  12, // N HRA
  18, // O Other Allwances
  17, // P Total Gross Salary
  13, // Q Earned Basic
  13, // R Earned HRA
  19, // S Earned Other
  17, // T Telephone expenses
  28, // U Food Allwances/ TA / Assets
  14, // V Gross
  11, // W PF
  11, // X ESIC
  10, // Y PT
  13, // Z Other Dedu
  13, // AA Total Ded
  15, // AB Net Total
  16, // AC EMPLOYER PF 12%
  18, // AD Employer ESIC 3.25%
  15, // AE Monthly CTC
  22, // AF Bank Account No
  16, // AG IFSC Code
  26, // AH Beneficiary Name
  15, // AI Pan No
  16, // AJ UAN No
  28, // AK HR Remark
  36, // AL words
  12, // AM Closing AL
  12, // AN Closing CL
  12, // AO Closing SL
  14, // AP DOB
  18, // AQ Salary Revision date
];

export async function buildSalarySheetWorkbookBuffer(doc: SalarySheetDocument): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Droxcare HRIS Portal";
  workbook.created = new Date();

  const tabName = sanitizeSheetTabName(doc.sheetName || defaultSalarySheetName(doc.monthLabel));
  const ws = workbook.addWorksheet(tabName, {
    views: [{ state: "frozen", ySplit: 1 }],
  });

  // Set column widths & default alignment
  SALARY_SHEET_COLUMNS.forEach((_, idx) => {
    const col = ws.getColumn(idx + 1);
    col.width = COLUMN_WIDTHS[idx] ?? 15;
  });

  // ── Header Row (Row 1) ────────────────────────────────────────────────────
  const headerRow = ws.getRow(1);
  headerRow.height = 30;
  SALARY_SHEET_COLUMNS.forEach((label, idx) => {
    const colNum = idx + 1;
    const cell = headerRow.getCell(colNum);
    cell.value = label;
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = thinBorder();

    if (colNum <= 16) {
      cell.fill = solidFill(SAMPLE_SHEET_COLORS.headerMaster);
      cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: SAMPLE_SHEET_COLORS.white } };
    } else if (colNum === 28) {
      // AB1 Net Total highlighted Gold with dark bold text
      cell.fill = solidFill(SAMPLE_SHEET_COLORS.headerNetTotal);
      cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: SAMPLE_SHEET_COLORS.black } };
    } else {
      cell.fill = solidFill(SAMPLE_SHEET_COLORS.headerPayroll);
      cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: SAMPLE_SHEET_COLORS.white } };
    }
  });

  // Sort employees first then expense rows, so employee SUM ranges stay contiguous like the sample sheet
  const employeeRows = doc.rows.filter((r) => r.rowType !== "expense");
  const expenseRows = doc.rows.filter((r) => r.rowType === "expense");
  const orderedRows = [...employeeRows, ...expenseRows];

  const firstEmpExcelRow = 2;
  const lastEmpExcelRow = employeeRows.length > 0 ? firstEmpExcelRow + employeeRows.length - 1 : 1;
  const totals = computeSalarySheetTotals(orderedRows);

  orderedRows.forEach((rawRow, idx) => {
    const r = idx + 2;
    const row = ws.getRow(r);
    row.height = 20;
    const c = computeSalarySheetRowMetrics(rawRow);
    const isExpense = c.rowType === "expense";

    if (!isExpense) {
      const dojDate = parseFlexibleDate(c.doj);
      const dobDate = parseFlexibleDate(c.dob);
      const confDate = parseFlexibleDate(c.confirmationDate);

      row.getCell(1).value = rawRow.srNo ?? idx + 1;
      row.getCell(2).value = c.empCode || "";
      row.getCell(3).value = c.name || "";
      row.getCell(4).value = c.department || "NEXGEN";
      row.getCell(5).value = c.designation || "";

      if (dojDate) {
        row.getCell(6).value = dojDate;
        row.getCell(6).numFmt = "d-mmm-yy";
      } else {
        row.getCell(6).value = c.doj || "";
      }

      if (dojDate) {
        row.getCell(7).value = { formula: `=(EDATE(F${r},6)-1)`, result: confDate ?? undefined };
        row.getCell(7).numFmt = "d-mmm-yy";
      } else if (confDate) {
        row.getCell(7).value = confDate;
        row.getCell(7).numFmt = "d-mmm-yy";
      } else {
        row.getCell(7).value = c.confirmationDate || "";
      }

      row.getCell(8).value = c.gender || "";
      row.getCell(9).value = c.status || "Active";
      row.getCell(10).value = Number(c.monthDays) || 30;
      row.getCell(11).value = Number(c.lopDays) || 0;
      row.getCell(12).value = { formula: `=(J${r}-K${r})`, result: c.empWorkDays };

      row.getCell(13).value = Number(c.masterBasic) || 0;
      row.getCell(14).value = Number(c.masterHra) || 0;
      row.getCell(15).value = Number(c.masterOther) || 0;
      row.getCell(16).value = { formula: `=M${r}+N${r}+O${r}`, result: c.totalGrossSalary };
      for (let mCol = 13; mCol <= 16; mCol += 1) row.getCell(mCol).numFmt = "#,##0";

      row.getCell(17).value = { formula: `=ROUND(M${r}*L${r}/J${r},0)`, result: c.earnedBasic };
      row.getCell(18).value = { formula: `=ROUND(N${r}*L${r}/J${r},0)`, result: c.earnedHra };
      row.getCell(19).value = { formula: `=ROUND(O${r}*L${r}/J${r},0)`, result: c.earnedOther };
      row.getCell(20).value = Number(c.telephoneExpenses) || 0;
      row.getCell(21).value = Number(c.foodTaArrears) || 0;
      row.getCell(22).value = { formula: `=Q${r}+R${r}+S${r}+T${r}+U${r}`, result: c.gross };

      row.getCell(23).value = Number(c.pf) || 0;
      row.getCell(24).value = Number(c.esic) || 0;
      row.getCell(25).value = Number(c.pt) || 0;
      row.getCell(26).value = Number(c.otherDeductions) || 0;
      row.getCell(27).value = { formula: `=W${r}+X${r}+Y${r}+Z${r}`, result: c.totalDed };
      row.getCell(28).value = { formula: `=V${r}-AA${r}`, result: c.netTotal };
      row.getCell(29).value = { formula: `=W${r}`, result: c.employerPf };
      row.getCell(30).value = Number(c.employerEsic) || 0;
      row.getCell(31).value = { formula: `=V${r}+AC${r}+AD${r}`, result: c.monthlyCtc };

      for (let numCol = 17; numCol <= 31; numCol += 1) {
        row.getCell(numCol).numFmt = numCol === 30 ? "0" : "#,##0.00";
      }

      row.getCell(32).value = String(c.bankAccount || "");
      row.getCell(32).numFmt = "@";
      row.getCell(33).value = String(c.ifscCode || "");
      row.getCell(34).value = c.beneficiaryName || c.name || "";
      row.getCell(35).value = String(c.panNo || "");
      row.getCell(36).value = String(c.uanNo || "");
      row.getCell(37).value = c.hrRemark || "";
      row.getCell(38).value = c.words || numberToIndianRupeesWords(c.netTotal);
      row.getCell(39).value = c.closingAl === "" ? null : Number(c.closingAl);
      row.getCell(40).value = c.closingCl === "" ? null : Number(c.closingCl);
      row.getCell(41).value = c.closingSl === "" ? null : Number(c.closingSl);

      if (dobDate) {
        row.getCell(42).value = dobDate;
        row.getCell(42).numFmt = "d-mmm-yy";
      } else {
        row.getCell(42).value = c.dob || "";
      }
      row.getCell(43).value = c.salaryRevisionDate || "";

      // Apply exact sample row colors
      for (let colNum = 1; colNum <= 43; colNum += 1) {
        const cell = row.getCell(colNum);
        cell.border = thinBorder();
        cell.alignment = {
          vertical: "middle",
          horizontal: colNum === 1 || (colNum >= 6 && colNum <= 12) ? "center" : colNum >= 13 && colNum <= 31 ? "right" : "left",
        };

        if (c.highlight === "red" && (colNum <= 28 || colNum === 32 || colNum === 33)) {
          cell.fill = solidFill(SAMPLE_SHEET_COLORS.highlightRed);
          cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: SAMPLE_SHEET_COLORS.white } };
        } else if (c.highlight === "yellow" && (colNum <= 28 || colNum === 32 || colNum === 33)) {
          cell.fill = solidFill(SAMPLE_SHEET_COLORS.highlightYellow);
          cell.font = { name: "Calibri", size: 10, bold: colNum === 28, color: { argb: SAMPLE_SHEET_COLORS.black } };
        } else if (colNum >= 17 && colNum <= 27) {
          // Payroll earnings + deductions zone (Q..AA): Warm Gray #FFD0CECE
          cell.fill = solidFill(SAMPLE_SHEET_COLORS.payrollBand);
          cell.font = { name: "Calibri", size: 10, bold: colNum === 22 || colNum === 27, color: { argb: SAMPLE_SHEET_COLORS.black } };
        } else {
          cell.fill = solidFill(SAMPLE_SHEET_COLORS.white);
          cell.font = {
            name: "Calibri",
            size: 10,
            bold: colNum === 28,
            color: { argb: SAMPLE_SHEET_COLORS.black },
          };
        }
      }
    } else {
      // Non-employee expense/payout row (e.g. Rent, Loan, Tea Exp, Electricity) — Yellow Highlight #FFFFFF00
      row.getCell(3).value = c.name || "";
      row.getCell(4).value = c.department || "";
      row.getCell(5).value = c.designation || "";
      row.getCell(28).value = c.netTotal;
      row.getCell(28).numFmt = "#,##0.00";
      row.getCell(32).value = String(c.bankAccount || "");
      row.getCell(32).numFmt = "@";
      row.getCell(33).value = String(c.ifscCode || "");
      row.getCell(34).value = c.beneficiaryName || "";
      row.getCell(35).value = String(c.panNo || "");
      row.getCell(37).value = c.hrRemark || "";
      row.getCell(38).value = c.words || "";

      const yellowCols = new Set([3, 4, 5, 28, 29, 30, 32, 33, 34, 35, 37]);
      for (let colNum = 1; colNum <= 43; colNum += 1) {
        const cell = row.getCell(colNum);
        cell.border = thinBorder();
        cell.alignment = {
          vertical: "middle",
          horizontal: colNum === 28 ? "right" : "left",
        };
        if (yellowCols.has(colNum) && (cell.value !== undefined && cell.value !== null && cell.value !== "" || colNum <= 5 || colNum === 28)) {
          cell.fill = solidFill(SAMPLE_SHEET_COLORS.highlightYellow);
          cell.font = { name: "Calibri", size: 10, bold: colNum === 3 || colNum === 28, color: { argb: SAMPLE_SHEET_COLORS.black } };
        } else {
          cell.fill = solidFill(SAMPLE_SHEET_COLORS.white);
          cell.font = { name: "Calibri", size: 10, color: { argb: SAMPLE_SHEET_COLORS.black } };
        }
      }
    }
  });

  // ── Total Row (Bottom Row, Fill #FFBFBFBF) ────────────────────────────────
  const lastDataRow = orderedRows.length > 0 ? orderedRows.length + 1 : 1;
  const totalRowIdx = lastDataRow + 1;
  const totalRow = ws.getRow(totalRowIdx);
  totalRow.height = 22;

  totalRow.getCell(3).value = "Total";

  const sumEmployeeCols: Array<{ col: number; cached: number; fmt: string }> = [
    { col: 10, cached: totals.monthDays, fmt: "0" },
    { col: 11, cached: totals.lopDays, fmt: "0" },
    { col: 12, cached: totals.empWorkDays, fmt: "0" },
    { col: 13, cached: totals.masterBasic, fmt: "#,##0" },
    { col: 14, cached: totals.masterHra, fmt: "#,##0" },
    { col: 15, cached: totals.masterOther, fmt: "#,##0" },
    { col: 16, cached: totals.totalGrossSalary, fmt: "#,##0" },
    { col: 17, cached: totals.earnedBasic, fmt: "#,##0.00" },
    { col: 18, cached: totals.earnedHra, fmt: "#,##0.00" },
    { col: 19, cached: totals.earnedOther, fmt: "#,##0.00" },
    { col: 20, cached: totals.telephoneExpenses, fmt: "#,##0.00" },
    { col: 21, cached: totals.foodTaArrears, fmt: "#,##0.00" },
    { col: 22, cached: totals.gross, fmt: "#,##0.00" },
    { col: 23, cached: totals.pf, fmt: "#,##0.00" },
    { col: 24, cached: totals.esic, fmt: "#,##0.00" },
    { col: 25, cached: totals.pt, fmt: "#,##0.00" },
    { col: 26, cached: totals.otherDeductions, fmt: "#,##0.00" },
    { col: 27, cached: totals.totalDed, fmt: "#,##0.00" },
    { col: 29, cached: totals.employerPf, fmt: "#,##0.00" },
    { col: 30, cached: totals.employerEsic, fmt: "0" },
    { col: 31, cached: totals.monthlyCtc, fmt: "#,##0.00" },
  ];

  for (const item of sumEmployeeCols) {
    const letter = columnLetter(item.col);
    const cell = totalRow.getCell(item.col);
    cell.value =
      employeeRows.length > 0
        ? { formula: `=SUM(${letter}${firstEmpExcelRow}:${letter}${lastEmpExcelRow})`, result: item.cached }
        : 0;
    cell.numFmt = item.fmt;
  }

  // AB Net Total sums ALL rows (employees + Rent/Loan/Tea/Electricity payouts)
  totalRow.getCell(28).value =
    orderedRows.length > 0
      ? { formula: `=SUM(AB2:AB${lastDataRow})`, result: totals.netTotal }
      : 0;
  totalRow.getCell(28).numFmt = "#,##0.00";

  for (let colNum = 1; colNum <= 43; colNum += 1) {
    const cell = totalRow.getCell(colNum);
    cell.border = thinBorder();
    if (colNum === 3 || (colNum >= 10 && colNum <= 31)) {
      cell.fill = solidFill(SAMPLE_SHEET_COLORS.totalsRow);
      cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: SAMPLE_SHEET_COLORS.black } };
      cell.alignment = {
        vertical: "middle",
        horizontal: colNum === 3 ? "left" : "right",
      };
    }
  }

  if (lastDataRow >= 2) {
    ws.autoFilter = {
      from: "A1",
      to: `AQ${lastDataRow}`,
    };
  }

  const outBuffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(outBuffer as ArrayBuffer);
}

function unwrapCellValue(val: ExcelJS.CellValue): unknown {
  if (val === null || val === undefined) return "";
  if (typeof val === "object") {
    if ("result" in val && (val as ExcelJS.CellFormulaValue).result !== undefined) {
      return (val as ExcelJS.CellFormulaValue).result;
    }
    if ("richText" in val && Array.isArray((val as ExcelJS.CellRichTextValue).richText)) {
      return (val as ExcelJS.CellRichTextValue).richText.map((rt) => rt.text).join("");
    }
    if ("text" in val) return (val as ExcelJS.CellHyperlinkValue).text;
    if ("error" in val) return "";
  }
  return val;
}

function asNum(val: unknown, fallback = 0): number {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  const cleaned = String(val ?? "").replace(/,/g, "").trim();
  if (!cleaned) return fallback;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : fallback;
}

function detectRowHighlight(row: ExcelJS.Row): SalarySheetHighlight {
  const fillC = row.getCell(3).fill;
  const fillA = row.getCell(1).fill;
  const argb =
    (fillA && fillA.type === "pattern" ? fillA.fgColor?.argb : undefined) ||
    (fillC && fillC.type === "pattern" ? fillC.fgColor?.argb : undefined) ||
    "";
  const upper = String(argb).toUpperCase();
  if (upper.endsWith("FF0000")) return "red";
  if (upper.endsWith("FFFF00")) return "yellow";
  return "none";
}

export async function parseSalarySheetWorkbookBuffer(
  buffer: ArrayBuffer | Uint8Array
): Promise<{ sheetName: string; rows: SalarySheetRow[] }> {
  const workbook = new ExcelJS.Workbook();
  const nodeBuf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : buffer);
  await workbook.xlsx.load(nodeBuf as unknown as ExcelJS.Buffer);

  const ws = workbook.worksheets[0];
  if (!ws) {
    return { sheetName: "Nexgen Consumers Sheet", rows: [] };
  }

  const rows: SalarySheetRow[] = [];
  let empIdx = 0;
  let expIdx = 0;

  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return; // header

    const name = String(unwrapCellValue(row.getCell(3).value) ?? "").trim();
    const empCode = String(unwrapCellValue(row.getCell(2).value) ?? "").trim();
    const dept = String(unwrapCellValue(row.getCell(4).value) ?? "").trim();
    const desig = String(unwrapCellValue(row.getCell(5).value) ?? "").trim();
    if (!name && !empCode) return;
    if (name.toLowerCase() === "total") return;

    const monthDaysVal = asNum(unwrapCellValue(row.getCell(10).value), 0);
    const basicVal = asNum(unwrapCellValue(row.getCell(13).value), 0);
    const manualNet = asNum(unwrapCellValue(row.getCell(28).value), 0);
    const isEmployee = monthDaysVal > 0 || basicVal > 0 || Boolean(empCode);

    if (!isEmployee) {
      expIdx += 1;
      rows.push({
        id: `exp_${Date.now()}_${expIdx}`,
        rowType: "expense",
        srNo: null,
        empCode: "",
        name,
        department: dept,
        designation: desig,
        doj: "",
        confirmationDate: "",
        gender: "",
        status: "",
        monthDays: 0,
        lopDays: 0,
        masterBasic: 0,
        masterHra: 0,
        masterOther: 0,
        telephoneExpenses: 0,
        foodTaArrears: 0,
        pf: 0,
        esic: 0,
        pt: 0,
        otherDeductions: 0,
        employerEsic: asNum(unwrapCellValue(row.getCell(30).value), 0),
        manualNetTotal: manualNet,
        bankAccount: String(unwrapCellValue(row.getCell(32).value) ?? "").trim(),
        ifscCode: String(unwrapCellValue(row.getCell(33).value) ?? "").trim(),
        beneficiaryName: String(unwrapCellValue(row.getCell(34).value) ?? "").trim(),
        panNo: String(unwrapCellValue(row.getCell(35).value) ?? "").trim(),
        uanNo: String(unwrapCellValue(row.getCell(36).value) ?? "").trim(),
        hrRemark: String(unwrapCellValue(row.getCell(37).value) ?? "").trim(),
        words: String(unwrapCellValue(row.getCell(38).value) ?? "").trim(),
        closingAl: "",
        closingCl: "",
        closingSl: "",
        dob: "",
        salaryRevisionDate: "",
        highlight: "yellow",
      });
      return;
    }

    empIdx += 1;
    const rawSr = unwrapCellValue(row.getCell(1).value);
    const srNo = typeof rawSr === "number" ? rawSr : empIdx;
    const rawAl = unwrapCellValue(row.getCell(39).value);
    const rawCl = unwrapCellValue(row.getCell(40).value);
    const rawSl = unwrapCellValue(row.getCell(41).value);
    const rawRev = unwrapCellValue(row.getCell(43).value);
    const revStr =
      rawRev instanceof Date
        ? rawRev.toLocaleString("en-US", { month: "short", year: "2-digit" }).replace(/\s+/, "-")
        : String(rawRev ?? "").trim();

    rows.push({
      id: `emp_${Date.now()}_${empIdx}`,
      rowType: "employee",
      srNo,
      empCode,
      name,
      department: dept || "NEXGEN",
      designation: desig,
      doj: formatDateToYmd(unwrapCellValue(row.getCell(6).value)),
      confirmationDate: formatDateToYmd(unwrapCellValue(row.getCell(7).value)),
      gender: String(unwrapCellValue(row.getCell(8).value) ?? "").trim(),
      status: String(unwrapCellValue(row.getCell(9).value) ?? "Active").trim() || "Active",
      monthDays: monthDaysVal > 0 ? monthDaysVal : 30,
      lopDays: asNum(unwrapCellValue(row.getCell(11).value), 0),
      masterBasic: basicVal,
      masterHra: asNum(unwrapCellValue(row.getCell(14).value), 0),
      masterOther: asNum(unwrapCellValue(row.getCell(15).value), 0),
      telephoneExpenses: asNum(unwrapCellValue(row.getCell(20).value), 0),
      foodTaArrears: asNum(unwrapCellValue(row.getCell(21).value), 0),
      pf: asNum(unwrapCellValue(row.getCell(23).value), 0),
      esic: asNum(unwrapCellValue(row.getCell(24).value), 0),
      pt: asNum(unwrapCellValue(row.getCell(25).value), 0),
      otherDeductions: asNum(unwrapCellValue(row.getCell(26).value), 0),
      employerEsic: asNum(unwrapCellValue(row.getCell(30).value), 0),
      bankAccount: String(unwrapCellValue(row.getCell(32).value) ?? "").trim(),
      ifscCode: String(unwrapCellValue(row.getCell(33).value) ?? "").trim(),
      beneficiaryName: String(unwrapCellValue(row.getCell(34).value) ?? "").trim(),
      panNo: String(unwrapCellValue(row.getCell(35).value) ?? "").trim(),
      uanNo: String(unwrapCellValue(row.getCell(36).value) ?? "").trim(),
      hrRemark: String(unwrapCellValue(row.getCell(37).value) ?? "").trim(),
      words: String(unwrapCellValue(row.getCell(38).value) ?? "").trim(),
      closingAl: rawAl === "" || rawAl === null || rawAl === undefined ? "" : asNum(rawAl, 0),
      closingCl: rawCl === "" || rawCl === null || rawCl === undefined ? "" : asNum(rawCl, 0),
      closingSl: rawSl === "" || rawSl === null || rawSl === undefined ? "" : asNum(rawSl, 0),
      dob: formatDateToYmd(unwrapCellValue(row.getCell(42).value)),
      salaryRevisionDate: revStr,
      highlight: detectRowHighlight(row),
    });
  });

  return { sheetName: ws.name || "Nexgen Consumers Sheet", rows };
}

export type PayslipPdfData = {
  employeeName: string;
  employeeId: string;
  employeeEmail: string;
  monthLabel: string;
  salaryInr: number;
  issuedOn: string;
};

function escapePdfText(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function buildContentStream(lines: string[]): string {
  const escaped = lines.map((line) => `(${escapePdfText(line)}) Tj\nT*`).join("\n");
  return `BT\n/F1 12 Tf\n50 760 Td\n14 TL\n${escaped}\nET`;
}

export function createPayslipPdfBlob(data: PayslipPdfData): Blob {
  const lines = [
    "Company Payslip",
    "",
    `Month: ${data.monthLabel}`,
    `Issued on: ${data.issuedOn}`,
    "",
    `Employee: ${data.employeeName}`,
    `Employee ID: ${data.employeeId}`,
    `Email: ${data.employeeEmail}`,
    "",
    `Salary (INR): ${data.salaryInr.toLocaleString("en-IN")}`,
  ];

  const contentStream = buildContentStream(lines);
  const chunks: string[] = [];
  let offset = 0;
  const offsets: number[] = [];

  const add = (value: string) => {
    chunks.push(value);
    offset += value.length;
  };

  const addObj = (id: number, body: string) => {
    offsets[id] = offset;
    add(`${id} 0 obj\n${body}\nendobj\n`);
  };

  add("%PDF-1.3\n");
  addObj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  addObj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  addObj(
    3,
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> >>"
  );
  addObj(4, `<< /Length ${contentStream.length} >>\nstream\n${contentStream}\nendstream`);
  addObj(5, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");

  const xrefStart = offset;
  add("xref\n0 6\n");
  add("0000000000 65535 f \n");
  for (let i = 1; i <= 5; i += 1) {
    const entry = String(offsets[i] ?? 0).padStart(10, "0");
    add(`${entry} 00000 n \n`);
  }
  add(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);

  return new Blob(chunks, { type: "application/pdf" });
}

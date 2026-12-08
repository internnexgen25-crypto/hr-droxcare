import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/authServer";
import { isKrunalOfferAdmin, NEXGEN_ENTITY_NAME } from "@/lib/offerValidity";
import { defaultSalarySheetName, type SalarySheetDocument } from "@/lib/salarySheet";
import { buildSalarySheetWorkbookBuffer } from "@/lib/salarySheetExcel";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    if (!isKrunalOfferAdmin(auth.user)) {
      return NextResponse.json(
        { error: "Forbidden. Only Krunal admin can export the Salary Sheet." },
        { status: 403 }
      );
    }

    const body = await req.json();
    const sheet = (body?.sheet ?? body) as Partial<SalarySheetDocument>;
    if (!sheet || !sheet.monthLabel || !Array.isArray(sheet.rows)) {
      return NextResponse.json({ error: "Valid salary sheet payload is required." }, { status: 400 });
    }

    const normalizedDoc: SalarySheetDocument = {
      monthLabel: sheet.monthLabel,
      monthKey: sheet.monthKey || "",
      sheetName: sheet.sheetName || defaultSalarySheetName(sheet.monthLabel),
      companyName: sheet.companyName || NEXGEN_ENTITY_NAME,
      rows: sheet.rows,
    };

    const bytes = await buildSalarySheetWorkbookBuffer(normalizedDoc);
    const safeFilename = `${normalizedDoc.sheetName.replace(/[^a-zA-Z0-9 _-]+/g, "").trim() || "Salary_Sheet"}.xlsx`;

    return new NextResponse(Buffer.from(bytes), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${safeFilename}"`,
        "Cache-Control": "no-store, max-age=0",
      },
    });
  } catch (error) {
    console.error("POST /api/salary-sheet/export error:", error);
    return NextResponse.json({ error: "Failed to export salary sheet workbook." }, { status: 500 });
  }
}

import { NextRequest, NextResponse } from "next/server";
import { deleteDoc, getCollection } from "@/lib/localdb";
import { getGroupedPayslips, PayslipRecord } from "@/lib/payroll";
import { requireAdmin, requireAuth } from "@/lib/authServer";
import { fuzzySalaryNameMatch, normalizeSalaryName } from "@/lib/salaryBreakdown";

export const dynamic = "force-dynamic";

type PayslipGroup = {
  id: string;
  monthLabel: string;
  generatedAt: string;
  count: number;
  records: PayslipRecord[];
};

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;

    const { searchParams } = new URL(req.url);
    const monthLabel = searchParams.get("monthLabel") ?? "";
    const groups = await getGroupedPayslips();
    let payslips = monthLabel ? groups.filter((group) => group.monthLabel === monthLabel) : groups;

    if (auth.user.role !== "admin") {
      const userNameNorm = normalizeSalaryName(auth.user.name ?? "");
      const userCodeNorm = normalizeSalaryName(String(auth.user.employeeCode ?? auth.user.empCode ?? ""));
      payslips = payslips
        .map((group) => {
          const filtered = group.records.filter((r) => {
            if (r.employeeId === auth.user.id) return true;
            const rCode = normalizeSalaryName(String(r.employeeCode ?? ""));
            if (userCodeNorm && userCodeNorm !== "—" && userCodeNorm !== "-" && rCode === userCodeNorm) return true;
            const rName = normalizeSalaryName(r.employeeName ?? "");
            return Boolean(rName && userNameNorm && (rName === userNameNorm || fuzzySalaryNameMatch(rName, userNameNorm)));
          });
          return { ...group, records: filtered, count: filtered.length };
        })
        .filter((group) => group.records.length > 0);
    }

    return NextResponse.json({ payslips }, { status: 200 });
  } catch (error) {
    console.error("GET payslips error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    const { searchParams } = new URL(req.url);
    const monthLabel = searchParams.get("monthLabel");

    if (!monthLabel) {
      return NextResponse.json({ error: "monthLabel is required." }, { status: 400 });
    }

    const payslips = await getCollection<PayslipRecord>("payslips");
    const matches = payslips.filter((payslip) => payslip.monthLabel === monthLabel);
    for (const payslip of matches) {
      await deleteDoc("payslips", payslip.id);
    }

    return NextResponse.json({ message: "Deleted.", count: matches.length }, { status: 200 });
  } catch (error) {
    console.error("DELETE payslips error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}
import { NextRequest, NextResponse } from "next/server";
import { getCollection, addDoc, updateDoc } from "@/lib/localdb";
import { requireAdmin } from "@/lib/authServer";

export async function GET(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    const overrides = await getCollection("payslipOverrides");
    return NextResponse.json({ overrides }, { status: 200 });
  } catch (error) {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (auth.error) return auth.error;
    const { recordId, employeeName, monthLabel, overrides } = await req.json();

    if (!recordId || !employeeName || !monthLabel || !overrides) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    }

    const allOverrides = await getCollection<any>("payslipOverrides");
    const existing = allOverrides.find(o => o.recordId === recordId);

    if (existing) {
      await updateDoc("payslipOverrides", existing.id, { overrides });
    } else {
      await addDoc("payslipOverrides", { recordId, employeeName, monthLabel, overrides });
    }

    return NextResponse.json({ message: "Override saved successfully" }, { status: 200 });
  } catch (error) {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

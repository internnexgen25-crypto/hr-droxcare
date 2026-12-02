import { addDoc } from "@/lib/localdb";

export interface RecordAuditLogInput {
  editorId: string;
  editorName: string;
  employeeCode?: string;
  employeeName: string;
  monthLabel?: string;
  date: string;
  field: string;
  fromState: string;
  toState: string;
  changeType?: "summary" | "daily";
}

/**
 * Derive standard short monthLabel ("Dec 2026") from an ISO date string ("2026-12-02").
 */
export function monthLabelFromIsoDate(isoDate?: string): string {
  if (isoDate) {
    const d = new Date(`${isoDate.slice(0, 10)}T00:00:00`);
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleString("en-US", { month: "short", year: "numeric" });
    }
  }
  return new Date().toLocaleString("en-US", { month: "short", year: "numeric" });
}

/**
 * Persist an audit trail entry in the `attendanceLogs` collection so leave/WFH approvals,
 * rejections, attendance changes, and profile updates appear in the Admin Audit Logs tab.
 * Non-throwing so logging never blocks primary workflows.
 */
export async function recordAuditLog(input: RecordAuditLogInput): Promise<void> {
  try {
    await addDoc("attendanceLogs", {
      editorId: input.editorId || "system",
      editorName: input.editorName || "HR System",
      employeeCode: input.employeeCode || "—",
      employeeName: input.employeeName || "Employee",
      monthLabel: input.monthLabel || monthLabelFromIsoDate(input.date),
      date: input.date || new Date().toISOString().split("T")[0],
      field: input.field,
      fromState: input.fromState,
      toState: input.toState,
      changeType: input.changeType || "summary",
      createdAt: new Date().toISOString(),
    });
  } catch (error) {
    console.warn("[AuditLog] Failed to record audit entry:", error);
  }
}

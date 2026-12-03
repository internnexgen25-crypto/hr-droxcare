import { getCollection, getDoc, updateDoc } from "@/lib/localdb";
import type { ResignationRequest, User } from "@/lib/types";
import { getTodayIstDateStr } from "@/lib/resignationUtils";
import { recordAuditLog } from "@/lib/auditLogger";
import { sendResignationStatusEmail } from "@/lib/emailService";

const SYNC_THROTTLE_MS = 10 * 60_000;

const globalSync = globalThis as unknown as {
  __hrResignationSyncAt?: number;
  __hrResignationSyncPromise?: Promise<number> | null;
};

/**
 * Automatically moves employees with approved resignations to Ex-Employees
 * once `exEmployeeEffectiveDate` <= today (IST).
 * Throttled in-memory for 60s on normal reads unless `force: true`.
 */
export async function syncScheduledResignations(options?: {
  force?: boolean;
  referenceDate?: Date;
}): Promise<number> {
  const nowMs = Date.now();
  if (
    !options?.force &&
    globalSync.__hrResignationSyncAt &&
    nowMs - globalSync.__hrResignationSyncAt < SYNC_THROTTLE_MS
  ) {
    return 0;
  }

  if (globalSync.__hrResignationSyncPromise && !options?.force) {
    return globalSync.__hrResignationSyncPromise;
  }

  const run = async (): Promise<number> => {
    try {
      const todayIst = getTodayIstDateStr(options?.referenceDate ?? new Date());
      const resignations = await getCollection<Omit<ResignationRequest, "id">>("resignations");
      const dueList = resignations.filter(
        (r) =>
          r.status === "approved" &&
          !r.autoMovedToExEmployee &&
          Boolean(r.exEmployeeEffectiveDate) &&
          String(r.exEmployeeEffectiveDate).slice(0, 10) <= todayIst
      );

      let movedCount = 0;
      for (const reqDoc of dueList) {
        if (!reqDoc.id) continue;
        const effectiveDate = String(reqDoc.exEmployeeEffectiveDate).slice(0, 10);
        const targetUser = await getDoc<User>("users", reqDoc.userId);
        const nowIso = new Date().toISOString();

        if (targetUser && !targetUser.isExEmployee) {
          await updateDoc("users", reqDoc.userId, {
            isExEmployee: true,
            exEmployeeAt: effectiveDate,
            exEmployeeReason: reqDoc.reason
              ? `Resigned — ${reqDoc.reason}`
              : "Approved resignation completed",
          });

          await recordAuditLog({
            editorId: "system",
            editorName: "Resignation Auto-Scheduler",
            employeeCode: targetUser.employeeCode || targetUser.empCode || "—",
            employeeName: targetUser.name || reqDoc.userName || "Employee",
            date: effectiveDate,
            field: "Employment Status (Auto Ex-Employee)",
            fromState: "active (approved resignation)",
            toState: `ex-employee (effective ${effectiveDate})`,
            changeType: "summary",
          });

          if (targetUser.email) {
            await sendResignationStatusEmail({
              employeeName: targetUser.name || reqDoc.userName || "Employee",
              employeeEmail: targetUser.email,
              stage: "auto_ex_employee",
              subject: reqDoc.subject,
              reason: reqDoc.reason,
              lastWorkingDate: reqDoc.lastWorkingDate,
              exEmployeeEffectiveDate: effectiveDate,
            }).catch((err) => {
              console.warn("Resignation auto-move email failed:", err);
            });
          }
        }

        const existingHistory = Array.isArray(reqDoc.history) ? reqDoc.history : [];
        await updateDoc("resignations", reqDoc.id, {
          autoMovedToExEmployee: true,
          autoMovedAt: nowIso,
          updatedAt: nowIso,
          history: [
            ...existingHistory,
            {
              status: "auto_ex_employee",
              note: `Automatically moved to Ex-Employees effective ${effectiveDate}.`,
              actorName: "HRIS Auto Scheduler",
              at: nowIso,
            },
          ],
        });
        movedCount += 1;
      }

      globalSync.__hrResignationSyncAt = Date.now();
      return movedCount;
    } catch (error) {
      console.warn("syncScheduledResignations skipped:", error instanceof Error ? error.message : error);
      return 0;
    } finally {
      globalSync.__hrResignationSyncPromise = null;
    }
  };

  globalSync.__hrResignationSyncPromise = run();
  return globalSync.__hrResignationSyncPromise;
}

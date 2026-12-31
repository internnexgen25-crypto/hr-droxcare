import { getCollection, getDoc, updateDoc } from "@/lib/localdb";
import {
  sendCompanyHolidayAnnouncementEmail,
  sendCompanyHolidayReminderEmail,
} from "@/lib/emailService";
import { recordAuditLog } from "@/lib/auditLogger";
import {
  findHolidayOnDate,
  formatHolidayDateDisplay,
  getTomorrowDateStr,
  HOLIDAY_REMINDER_TIMEZONE,
  isHolidayReminderWindowReached,
} from "@/lib/holidayScheduleUtils";
import type { Policies, User } from "@/lib/types";

function isNonRoutablePlaceholder(email: string): boolean {
  const lower = email.trim().toLowerCase();
  return (
    !lower ||
    !lower.includes("@") ||
    lower.endsWith("@admin.com") ||
    lower.endsWith("@employee.com") ||
    lower.endsWith("@example.com")
  );
}

async function getRoutableRecipients(): Promise<Array<{ id: string; name: string; email: string }>> {
  const users = await getCollection<User & { id: string }>("users");
  const seenEmails = new Set<string>();
  const recipients: Array<{ id: string; name: string; email: string }> = [];

  for (const u of users) {
    if (u.isExEmployee) continue;
    const email = String(u.email ?? "").trim();
    const normEmail = email.toLowerCase();
    if (!email || isNonRoutablePlaceholder(normEmail) || seenEmails.has(normEmail)) {
      continue;
    }
    seenEmails.add(normEmail);
    recipients.push({
      id: u.id,
      name: u.name || "Team Member",
      email,
    });
  }

  return recipients;
}

export interface HolidayBroadcastResult {
  success: boolean;
  dateStr: string;
  formattedDate: string;
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  message: string;
}

/**
 * Notify all active employees & team members when a Company Holiday is declared or canceled,
 * and write a corresponding Audit Log entry.
 */
export async function notifyAllAboutCompanyHolidayChange(params: {
  dateStr: string;
  action: "declared" | "canceled";
  holidayTitle?: string;
  adminId?: string;
  adminName?: string;
}): Promise<HolidayBroadcastResult> {
  const formattedDate = formatHolidayDateDisplay(params.dateStr);
  const recipients = await getRoutableRecipients();

  let sentCount = 0;
  let failedCount = 0;

  for (const person of recipients) {
    const res = await sendCompanyHolidayAnnouncementEmail({
      employeeName: person.name,
      employeeEmail: person.email,
      dateStr: params.dateStr,
      formattedDate,
      action: params.action,
      holidayTitle: params.holidayTitle,
      adminName: params.adminName,
    });
    if (res.success) sentCount += 1;
    else failedCount += 1;
  }

  await recordAuditLog({
    editorId: params.adminId || "admin",
    editorName: params.adminName || "Administrator",
    employeeCode: "ALL",
    employeeName: "All Employees",
    date: params.dateStr,
    field: params.holidayTitle
      ? `Company Holiday (${params.holidayTitle})`
      : "Company Holiday",
    fromState: params.action === "declared" ? "working day" : "company holiday",
    toState: params.action === "declared" ? "company holiday" : "canceled (working day)",
    changeType: "summary",
  });

  const actionVerb = params.action === "declared" ? "declared" : "canceled";
  return {
    success: true,
    dateStr: params.dateStr,
    formattedDate,
    totalRecipients: recipients.length,
    sentCount,
    failedCount,
    message:
      recipients.length === 0
        ? `Company holiday ${actionVerb} for ${formattedDate}. No routable employee emails found.`
        : `Company holiday ${actionVerb} for ${formattedDate}. Emailed ${sentCount}/${recipients.length} team member(s).`,
  };
}

export interface HolidayReminderResult {
  success: boolean;
  tomorrowDateStr: string;
  isHoliday: boolean;
  skippedAlreadySent?: boolean;
  holidayKind?: string;
  holidayTitle?: string;
  sentCount: number;
  failedCount: number;
  message: string;
}

/**
 * Check if tomorrow (in IST) is a Company Holiday or Bank Holiday, and if so,
 * email all active team members a festive reminder (idempotent per date unless forced).
 */
export async function runTomorrowHolidayReminderCheck(options?: {
  referenceDate?: Date;
  force?: boolean;
  triggerSource?: "cron" | "manual";
}): Promise<HolidayReminderResult> {
  const referenceDate = options?.referenceDate ?? new Date();
  const force = Boolean(options?.force);
  const triggerSource = options?.triggerSource ?? "cron";

  const tomorrowDateStr = getTomorrowDateStr(referenceDate, HOLIDAY_REMINDER_TIMEZONE);
  const policies = await getDoc<Policies>("policies", "default");
  const holiday = findHolidayOnDate(tomorrowDateStr, policies);

  if (!holiday) {
    return {
      success: true,
      tomorrowDateStr,
      isHoliday: false,
      sentCount: 0,
      failedCount: 0,
      message: `No Company or Bank Holiday scheduled for tomorrow (${tomorrowDateStr}).`,
    };
  }

  const logDocId = `holiday_${tomorrowDateStr}`;
  const existingLog = await getDoc<{ sent?: boolean; inProgress?: boolean; startedAt?: string }>(
    "holidayReminderLogs",
    logDocId,
    true
  );
  if (!force && existingLog?.sent) {
    return {
      success: true,
      tomorrowDateStr,
      isHoliday: true,
      skippedAlreadySent: true,
      holidayKind: holiday.holidayKind,
      holidayTitle: holiday.holidayTitle,
      sentCount: 0,
      failedCount: 0,
      message: `Tomorrow holiday reminder already sent for ${holiday.formattedDate}.`,
    };
  }
  if (!force && existingLog?.inProgress && existingLog.startedAt) {
    const ageMs = Date.now() - new Date(existingLog.startedAt).getTime();
    if (!Number.isNaN(ageMs) && ageMs < 4 * 60_000) {
      return {
        success: true,
        tomorrowDateStr,
        isHoliday: true,
        skippedAlreadySent: true,
        holidayKind: holiday.holidayKind,
        holidayTitle: holiday.holidayTitle,
        sentCount: 0,
        failedCount: 0,
        message: `Holiday reminder dispatch for ${holiday.formattedDate} is already in progress.`,
      };
    }
  }

  await updateDoc("holidayReminderLogs", logDocId, {
    dateStr: tomorrowDateStr,
    inProgress: true,
    startedAt: new Date().toISOString(),
    triggerSource,
  });

  const recipients = await getRoutableRecipients();
  let sentCount = 0;
  let failedCount = 0;

  for (const person of recipients) {
    const res = await sendCompanyHolidayReminderEmail({
      employeeName: person.name,
      employeeEmail: person.email,
      dateStr: holiday.dateStr,
      formattedDate: holiday.formattedDate,
      holidayKind: holiday.holidayKind,
      holidayTitle: holiday.holidayTitle,
    });
    if (res.success) sentCount += 1;
    else failedCount += 1;
  }

  await updateDoc("holidayReminderLogs", logDocId, {
    dateStr: tomorrowDateStr,
    formattedDate: holiday.formattedDate,
    holidayKind: holiday.holidayKind,
    holidayTitle: holiday.holidayTitle || "",
    inProgress: false,
    sent: sentCount > 0 || recipients.length === 0,
    sentCount,
    failedCount,
    triggerSource,
    sentAt: new Date().toISOString(),
  });

  await recordAuditLog({
    editorId: triggerSource === "cron" ? "system-cron" : "admin",
    editorName: triggerSource === "cron" ? "Holiday Reminder Scheduler" : "Administrator",
    employeeCode: "ALL",
    employeeName: "All Employees",
    date: tomorrowDateStr,
    field: `Tomorrow Holiday Reminder (${holiday.holidayKind})`,
    fromState: "scheduled",
    toState: `emailed ${sentCount}/${recipients.length}`,
    changeType: "summary",
  });

  return {
    success: true,
    tomorrowDateStr,
    isHoliday: true,
    holidayKind: holiday.holidayKind,
    holidayTitle: holiday.holidayTitle,
    sentCount,
    failedCount,
    message: `Sent tomorrow's holiday reminder (${holiday.formattedDate}) to ${sentCount}/${recipients.length} team member(s).`,
  };
}

/**
 * Idempotent 5:00 PM IST catch-up for tomorrow's holiday reminder.
 * Ensures even if Vercel serverless slept past 5:00 PM IST or cron jitter occurred,
 * the next keep-alive / page request sends tomorrow's holiday email once cleanly.
 */
export async function ensureDueTomorrowHolidayReminder(options?: {
  referenceDate?: Date;
}): Promise<{ triggered: boolean; result?: HolidayReminderResult; reason: string }> {
  const refDate = options?.referenceDate ?? new Date();
  if (!isHolidayReminderWindowReached(refDate, HOLIDAY_REMINDER_TIMEZONE)) {
    return {
      triggered: false,
      reason: "Today's 5:00 PM IST holiday reminder window not reached yet.",
    };
  }

  const tomorrowDateStr = getTomorrowDateStr(refDate, HOLIDAY_REMINDER_TIMEZONE);
  const policies = await getDoc<Policies>("policies", "default", true);
  const holiday = findHolidayOnDate(tomorrowDateStr, policies);
  if (!holiday) {
    return {
      triggered: false,
      reason: `No holiday tomorrow (${tomorrowDateStr}).`,
    };
  }

  const logDocId = `holiday_${tomorrowDateStr}`;
  const existingLog = await getDoc<{ sent?: boolean }>("holidayReminderLogs", logDocId, true);
  if (existingLog?.sent) {
    return {
      triggered: false,
      reason: `Tomorrow holiday reminder (${tomorrowDateStr}) already sent.`,
    };
  }

  const result = await runTomorrowHolidayReminderCheck({
    referenceDate: refDate,
    force: false,
    triggerSource: "cron",
  });
  return {
    triggered: result.sentCount > 0,
    result,
    reason: result.message,
  };
}

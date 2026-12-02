/**
 * lib/emailService.ts
 * Unified, executive HRIS Portal email templates with embedded Droxcare branding & SMTP delivery.
 */

import fs from "fs";
import path from "path";
import nodemailer from "nodemailer";

interface EmailConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
}

// Fallback administrative recipients when no real admin email is set in env/DB
const ADMIN_RECIPIENTS = "akshay.parakh@unvnexgenatm.com";
const SENDER_DISPLAY_NAME = "HRIS Portal";

function isPlaceholderEmail(email: string): boolean {
  const lower = email.trim().toLowerCase();
  return (
    !lower ||
    !lower.includes("@") ||
    lower.endsWith("@admin.com") ||
    lower.endsWith("@employee.com") ||
    lower.endsWith("@example.com")
  );
}

/**
 * Resolve routable admin recipient list from env (`ADMIN_NOTIFICATION_EMAILS`),
 * explicit `adminEmail` argument(s), and fallback `ADMIN_RECIPIENTS`.
 */
function resolveAdminRecipients(adminEmail?: string): string {
  const rawList = [
    ...(process.env.ADMIN_NOTIFICATION_EMAILS || "").split(","),
    ...(adminEmail || "").split(","),
    ...ADMIN_RECIPIENTS.split(","),
  ]
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e && e.includes("@"));

  const unique = Array.from(new Set(rawList));
  const routable = unique.filter((e) => !isPlaceholderEmail(e));
  return (routable.length > 0 ? routable : unique).join(", ");
}

/**
 * Extract pure email address and format sender consistently as `"HRIS Portal" <address>`.
 */
export function formatHrisSender(rawFrom: string): string {
  const trimmed = String(rawFrom || "").trim();
  const angleMatch = trimmed.match(/<([^>]+)>/);
  const address = (angleMatch ? angleMatch[1] : trimmed).trim();
  if (!address) return SENDER_DISPLAY_NAME;
  return `"${SENDER_DISPLAY_NAME}" <${address}>`;
}

function escapeEmailHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getDroxcareLogoBuffer(): Buffer | null {
  try {
    const logoPath = path.join(process.cwd(), "public", "droxcare-logo.png");
    if (fs.existsSync(logoPath)) {
      return fs.readFileSync(logoPath);
    }
  } catch {
    // Non-fatal if logo file cannot be read
  }
  return null;
}

interface LeaveApprovalEmailParams {
  employeeName: string;
  employeeEmail: string;
  fromDate: string;
  toDate: string;
  reason: string;
  approveToken: string;
  rejectToken: string;
  adminEmail: string;
  approveUrl: string;
  rejectUrl: string;
}

interface PayslipEmailParams {
  employeeName: string;
  employeeEmail: string;
  monthLabel: string;
  employeeCode?: string;
  designation?: string;
  department?: string;
  baseSalary?: number;
  grossSalary?: number;
  netSalary: number;
  deductions?: number;
  presentDays?: number;
  leaveDays?: number;
  lopDays?: number;
  workingDays?: number;
  leavesRemaining?: number;
  annualLimit?: number;
  reportYear?: number;
  pdfBytes?: Uint8Array;
  reportPdfBytes?: Uint8Array;
}

interface WfhApprovalEmailParams {
  employeeName: string;
  employeeEmail: string;
  fromDate: string;
  toDate: string;
  reason: string;
  adminEmail: string;
  approveUrl: string;
  rejectUrl: string;
}

export interface CompanyHolidayEmailParams {
  employeeName: string;
  employeeEmail: string;
  dateStr: string;
  formattedDate: string;
  action: "declared" | "canceled";
  holidayTitle?: string;
  adminName?: string;
}

export interface TomorrowHolidayReminderParams {
  employeeName: string;
  employeeEmail: string;
  dateStr: string;
  formattedDate: string;
  holidayKind: "Company Holiday" | "Bank Holiday";
  holidayTitle?: string;
}

interface MailAttachment {
  filename: string;
  content: Buffer;
  contentType?: string;
  cid?: string;
}

interface BrandedEmailShellOptions {
  headerSubtitle: string;
  badgeText: string;
  badgeBg?: string;
  badgeColor?: string;
  accentBorderColor?: string;
  topStripGradient?: string;
  heroSectionHtml?: string;
  bodyHtml: string;
  footerSubnote?: string;
  extraHeadCss?: string;
  logoSrc?: string;
  includeLogo?: boolean;
}

function getEmailConfig(): EmailConfig | null {
  const host = process.env.SMTP_HOST;
  const port = parseInt(process.env.SMTP_PORT || "587", 10);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const from = process.env.SMTP_FROM || user || "";

  if (!host || !user || !pass) {
    console.warn(
      "Email service not configured. Set SMTP_HOST, SMTP_USER, SMTP_PASS, and optionally SMTP_FROM and SMTP_PORT in .env.local"
    );
    return null;
  }

  return { host, port, user, pass, from };
}

let transporter: nodemailer.Transporter | null = null;

function getTransporter(): nodemailer.Transporter | null {
  if (transporter) return transporter;

  const config = getEmailConfig();
  if (!config) return null;

  transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.port === 465,
    auth: {
      user: config.user,
      pass: config.pass,
    },
  });

  return transporter;
}

/**
 * Shared branded HTML wrapper: `#121214` Droxcare Ink header with circular Droxcare profile-pic badge,
 * "HRIS Portal" sender identity, clean card body, and unified Droxcare footer.
 */
function buildBrandedEmailShell(opts: BrandedEmailShellOptions): string {
  const logoBuffer = getDroxcareLogoBuffer();
  const logoSrc = opts.logoSrc || "cid:droxcare-logo";
  const showLogo = opts.includeLogo ?? Boolean(logoBuffer);

  const logoHtml = showLogo
    ? `<td style="width:54px;vertical-align:middle;padding-right:14px;">
         <div style="width:44px;height:44px;border-radius:50%;background:#FFFFFF;padding:5px;border:2px solid #FF5800;text-align:center;box-sizing:border-box;box-shadow:0 2px 10px rgba(255,88,0,0.30);">
           <img src="${logoSrc}" alt="Droxcare Logo" width="30" height="30" style="display:block;width:30px;height:30px;border-radius:50%;border:0;margin:0 auto;" />
         </div>
       </td>`
    : "";

  const badgeBg = opts.badgeBg || "#FF5800";
  const badgeColor = opts.badgeColor || "#FFFFFF";
  const accentColor = opts.accentBorderColor || "#FF5800";

  return `<!doctype html>
  <html>
  <head>
    <meta charset="utf-8" />
    ${opts.extraHeadCss || ""}
  </head>
  <body style="margin:0;padding:0;background-color:#F4F5F7;font-family:'Segoe UI',Arial,sans-serif;color:#121214;">
    <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background-color:#F4F5F7;padding:28px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" cellpadding="0" cellspacing="0" width="600" style="max-width:600px;width:100%;background-color:#FFFFFF;border-radius:20px;overflow:hidden;border:1px solid #E5E7EB;box-shadow:0 16px 40px rgba(18,18,20,0.09);">
            ${
              opts.topStripGradient
                ? `<tr><td style="background:${opts.topStripGradient};height:6px;font-size:0;line-height:0;">&nbsp;</td></tr>`
                : ""
            }
            <!-- HRIS Portal + Droxcare Logo Header -->
            <tr>
              <td style="background-color:#121214;padding:22px 28px;border-bottom:4px solid ${accentColor};">
                <table role="presentation" cellpadding="0" cellspacing="0" width="100%">
                  <tr>
                    ${logoHtml}
                    <td style="vertical-align:middle;">
                      <div style="font-size:20px;font-weight:800;color:#FFFFFF;letter-spacing:-0.2px;line-height:1.15;">HRIS Portal</div>
                      <div style="font-size:11px;color:#FFAC80;font-weight:600;margin-top:3px;letter-spacing:0.7px;text-transform:uppercase;">Droxcare &bull; ${escapeEmailHtml(opts.headerSubtitle)}</div>
                    </td>
                    <td align="right" style="vertical-align:middle;">
                      <span style="display:inline-block;background-color:${badgeBg};color:${badgeColor};font-size:11px;font-weight:700;padding:6px 13px;border-radius:999px;letter-spacing:0.4px;white-space:nowrap;">
                        ${opts.badgeText}
                      </span>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            ${opts.heroSectionHtml || ""}
            ${opts.bodyHtml}
            <!-- Unified Footer -->
            <tr>
              <td style="background-color:#121214;padding:16px 28px;text-align:center;">
                <div style="font-size:12px;font-weight:700;color:#FFFFFF;">HRIS Portal &bull; Droxcare</div>
                <div style="font-size:11px;color:#9CA3AF;margin-top:4px;">
                  ${opts.footerSubnote || "Automated notification from Droxcare HRIS Portal. Please do not reply directly unless specified."}
                </div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
  </html>`;
}

/**
 * Shared SMTP delivery helper: formats `"HRIS Portal" <address>`, attaches inline Droxcare logo,
 * checks `accepted`/`rejected`, and returns clear status.
 */
async function deliverBrandedMail(params: {
  to: string;
  subject: string;
  text: string;
  html: string;
  replyTo?: string;
  extraAttachments?: MailAttachment[];
  logLabel: string;
}): Promise<{ success: boolean; error?: string }> {
  try {
    const mailTransporter = getTransporter();
    if (!mailTransporter) {
      console.warn(`Email service not configured, skipping ${params.logLabel}`);
      return { success: false, error: "Email service not configured." };
    }

    const config = getEmailConfig();
    if (!config) {
      return { success: false, error: "Email config not found." };
    }

    const attachments: MailAttachment[] = [];
    const logoBuffer = getDroxcareLogoBuffer();
    if (logoBuffer) {
      attachments.push({
        filename: "droxcare-logo.png",
        content: logoBuffer,
        contentType: "image/png",
        cid: "droxcare-logo",
      });
    }
    if (params.extraAttachments?.length) {
      attachments.push(...params.extraAttachments);
    }

    const info = await mailTransporter.sendMail({
      from: formatHrisSender(config.from),
      to: params.to,
      ...(params.replyTo ? { replyTo: params.replyTo } : {}),
      subject: params.subject,
      text: params.text,
      html: params.html,
      attachments,
    });

    if (
      (Array.isArray(info?.rejected) && info.rejected.length > 0) ||
      (Array.isArray(info?.accepted) && info.accepted.length === 0)
    ) {
      console.error(`[Email] ${params.logLabel} rejected by SMTP:`, {
        to: params.to,
        rejected: info?.rejected,
      });
      return {
        success: false,
        error: `Email delivery was rejected for ${params.to}.`,
      };
    }

    console.log(
      `[Email] ${params.logLabel} sent to ${params.to} (messageId=${info?.messageId ?? "unknown"})`
    );
    return { success: true };
  } catch (error) {
    console.error(`[Email] Failed to send ${params.logLabel}:`, error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to send email.",
    };
  }
}

/**
 * Build the HTML, plain text, and attachment filenames for the HRIS Portal Payslip & Report email.
 */
export function buildPayslipEmailPayload(
  params: PayslipEmailParams,
  options?: { logoSrc?: string; includeLogo?: boolean }
) {
  const baseSalary = Math.round(params.baseSalary || 0);
  const grossSalary = Math.round(params.grossSalary ?? baseSalary);
  const deductions = Math.round(params.deductions || 0);
  const netSalary = Math.round(params.netSalary || 0);
  const presentDays = params.presentDays ?? 0;
  const leaveDays = params.leaveDays ?? 0;
  const lopDays = params.lopDays ?? 0;
  const workingDays = params.workingDays ?? presentDays + leaveDays + lopDays;
  const reportYear = params.reportYear ?? new Date().getFullYear();

  const safeName = escapeEmailHtml(params.employeeName || "Employee");
  const safeMonth = escapeEmailHtml(params.monthLabel);
  const safeCode = escapeEmailHtml(params.employeeCode || "-");
  const safeDesig = escapeEmailHtml(params.designation || "Employee");
  const safeDept = escapeEmailHtml(params.department || "General");

  const logoBuffer = getDroxcareLogoBuffer();
  const safeFileName = (params.employeeName || "Employee").replace(/[^a-zA-Z0-9_-]+/g, "_");
  const safeMonthFile = params.monthLabel.replace(/\s+/g, "-");
  const payslipFilename = `Payslip-${safeMonthFile}-${safeFileName}.pdf`;
  const reportFilename = `Droxcare-Employee-Report-${safeFileName}-${reportYear}.pdf`;

  const hasLeaveQuota =
    typeof params.leavesRemaining === "number" && typeof params.annualLimit === "number";

  const bodyHtml = `
    <!-- Greeting & Employee Pill -->
    <tr>
      <td style="padding:26px 28px 14px 28px;">
        <h2 style="margin:0 0 8px 0;font-size:20px;font-weight:800;color:#121214;">Hello ${safeName},</h2>
        <p style="margin:0;font-size:13.5px;color:#424242;line-height:1.6;">
          Your monthly payslip and comprehensive HR attendance report for <strong style="color:#121214;">${safeMonth}</strong> are ready and attached to this email.
        </p>
        <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin-top:16px;background-color:#FFF4EE;border:1px solid #FFD6BF;border-radius:12px;">
          <tr>
            <td style="padding:12px 16px;font-size:12px;color:#424242;">
              <strong style="color:#B83D00;">Role:</strong> ${safeDesig} &nbsp;&bull;&nbsp;
              <strong style="color:#B83D00;">Dept:</strong> ${safeDept} &nbsp;&bull;&nbsp;
              <strong style="color:#B83D00;">Code:</strong> <span style="font-family:monospace;">${safeCode}</span>
            </td>
          </tr>
        </table>
      </td>
    </tr>

    <!-- Attendance Summary KPIs -->
    <tr>
      <td style="padding:8px 28px 14px 28px;">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.8px;color:#6B7280;margin-bottom:8px;">Attendance &amp; Leave Snapshot</div>
        <table role="presentation" cellpadding="0" cellspacing="0" width="100%">
          <tr>
            <td width="25%" style="padding-right:6px;">
              <div style="background:#ECFDF5;border:1px solid #A7F3D0;border-radius:10px;padding:10px 8px;text-align:center;">
                <div style="font-size:16px;font-weight:800;color:#065F46;">${presentDays}</div>
                <div style="font-size:10px;font-weight:700;color:#047857;margin-top:2px;">Present</div>
              </div>
            </td>
            <td width="25%" style="padding:0 3px;">
              <div style="background:#FFF4EE;border:1px solid #FFD6BF;border-radius:10px;padding:10px 8px;text-align:center;">
                <div style="font-size:16px;font-weight:800;color:#FF5800;">${leaveDays}</div>
                <div style="font-size:10px;font-weight:700;color:#B83D00;margin-top:2px;">Paid Leaves</div>
              </div>
            </td>
            <td width="25%" style="padding:0 3px;">
              <div style="background:#FFF1F2;border:1px solid #FECDD3;border-radius:10px;padding:10px 8px;text-align:center;">
                <div style="font-size:16px;font-weight:800;color:#BE123C;">${lopDays}</div>
                <div style="font-size:10px;font-weight:700;color:#9F1239;margin-top:2px;">LOP / Absent</div>
              </div>
            </td>
            <td width="25%" style="padding-left:6px;">
              <div style="background:#F8FAFC;border:1px solid #E2E8F0;border-radius:10px;padding:10px 8px;text-align:center;">
                <div style="font-size:16px;font-weight:800;color:#121214;">${workingDays}</div>
                <div style="font-size:10px;font-weight:700;color:#475569;margin-top:2px;">Month Days</div>
              </div>
            </td>
          </tr>
        </table>
        ${
          hasLeaveQuota
            ? `<div style="margin-top:10px;font-size:12px;color:#424242;">
                 Annual Leave Balance Remaining (${reportYear}): <strong style="color:#FF5800;">${params.leavesRemaining} of ${params.annualLimit} day(s)</strong>
               </div>`
            : ""
        }
      </td>
    </tr>

    <!-- Salary Summary Table -->
    <tr>
      <td style="padding:8px 28px 18px 28px;">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.8px;color:#6B7280;margin-bottom:8px;">Salary Summary</div>
        <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border:1px solid #E5E7EB;border-radius:12px;overflow:hidden;border-collapse:separate;border-spacing:0;">
          <tr>
            <td style="padding:12px 16px;font-size:13px;color:#4B5563;border-bottom:1px solid #F1F5F9;">Master Basic Salary</td>
            <td align="right" style="padding:12px 16px;font-size:13px;font-weight:700;color:#121214;border-bottom:1px solid #F1F5F9;">₹${baseSalary.toLocaleString("en-IN")}</td>
          </tr>
          <tr>
            <td style="padding:12px 16px;font-size:13px;color:#4B5563;border-bottom:1px solid #F1F5F9;">Earned Gross Salary</td>
            <td align="right" style="padding:12px 16px;font-size:13px;font-weight:700;color:#121214;border-bottom:1px solid #F1F5F9;">₹${grossSalary.toLocaleString("en-IN")}</td>
          </tr>
          <tr>
            <td style="padding:12px 16px;font-size:13px;color:#4B5563;border-bottom:1px solid #F1F5F9;">Total Deductions (PT / Statutory / LOP)</td>
            <td align="right" style="padding:12px 16px;font-size:13px;font-weight:700;color:#E11D48;border-bottom:1px solid #F1F5F9;">-₹${deductions.toLocaleString("en-IN")}</td>
          </tr>
          <tr style="background-color:#FFF4EE;">
            <td style="padding:14px 16px;font-size:14px;font-weight:800;color:#121214;">Net Amount Payable (In-Hand, Subject to TDS)</td>
            <td align="right" style="padding:14px 16px;font-size:20px;font-weight:900;color:#FF5800;">₹${netSalary.toLocaleString("en-IN")}</td>
          </tr>
        </table>
      </td>
    </tr>

    <!-- Attached Documents Summary -->
    <tr>
      <td style="padding:0 28px 24px 28px;">
        <div style="background-color:#F8F9FA;border:1px solid #E5E7EB;border-radius:12px;padding:14px 16px;">
          <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.8px;color:#121214;margin-bottom:8px;">Attached PDF Documents</div>
          ${
            params.pdfBytes
              ? `<div style="font-size:12.5px;color:#424242;margin-bottom:4px;">&#128196; <strong>${escapeEmailHtml(payslipFilename)}</strong> &mdash; Official Monthly Salary Statement</div>`
              : ""
          }
          ${
            params.reportPdfBytes
              ? `<div style="font-size:12.5px;color:#424242;">&#128202; <strong>${escapeEmailHtml(reportFilename)}</strong> &mdash; Profile Dossier, Attendance Charts &amp; Leave Report</div>`
              : ""
          }
        </div>
      </td>
    </tr>`;

  const htmlContent = buildBrandedEmailShell({
    headerSubtitle: "Payroll &amp; HR Operations",
    badgeText: safeMonth,
    bodyHtml,
    footerSubnote:
      "This is an automated confidential HR communication. Please contact your HR Administrator for any discrepancy.",
    logoSrc: options?.logoSrc,
    includeLogo: options?.includeLogo,
  });

  const textContent = `
HRIS Portal (Droxcare) - Payslip & HR Report - ${params.monthLabel}

Hello ${params.employeeName},
Role: ${params.designation || "Employee"} | Dept: ${params.department || "General"} | Code: ${params.employeeCode || "-"}

Attendance Snapshot:
- Present: ${presentDays} day(s)
- Paid Leaves: ${leaveDays} day(s)
- LOP / Absent: ${lopDays} day(s)
${hasLeaveQuota ? `- Annual Leave Balance Left (${reportYear}): ${params.leavesRemaining} / ${params.annualLimit}` : ""}

Salary Summary:
- Master Basic Salary: ₹${baseSalary.toLocaleString("en-IN")}
- Earned Gross Salary: ₹${grossSalary.toLocaleString("en-IN")}
- Total Deductions: -₹${deductions.toLocaleString("en-IN")}
- Net Amount Payable (In-Hand, Subject to TDS): ₹${netSalary.toLocaleString("en-IN")}

Attached Documents:
${params.pdfBytes ? `- ${payslipFilename}` : ""}
${params.reportPdfBytes ? `- ${reportFilename}` : ""}

HRIS Portal • Droxcare
  `.trim();

  return {
    htmlContent,
    textContent,
    logoBuffer,
    payslipFilename,
    reportFilename,
  };
}

/**
 * Send executive HRIS Portal payslip & employee analytics report email.
 */
export async function sendPayslipEmail(
  params: PayslipEmailParams
): Promise<{ success: boolean; error?: string }> {
  const { htmlContent, textContent, payslipFilename, reportFilename } =
    buildPayslipEmailPayload(params);

  const extraAttachments: MailAttachment[] = [];
  if (params.pdfBytes) {
    extraAttachments.push({
      filename: payslipFilename,
      content: Buffer.from(params.pdfBytes),
      contentType: "application/pdf",
    });
  }
  if (params.reportPdfBytes) {
    extraAttachments.push({
      filename: reportFilename,
      content: Buffer.from(params.reportPdfBytes),
      contentType: "application/pdf",
    });
  }

  return deliverBrandedMail({
    to: params.employeeEmail,
    subject: `HRIS Portal — Your ${params.monthLabel} Payslip & HR Report | Droxcare`,
    text: textContent,
    html: htmlContent,
    extraAttachments,
    logLabel: `Payslip email (${params.monthLabel})`,
  });
}

/**
 * Send Leave Request approval notification email to admins with one-click action buttons.
 */
export async function sendLeaveApprovalEmail(
  params: LeaveApprovalEmailParams
): Promise<boolean> {
  const recipients = resolveAdminRecipients(params.adminEmail);
  const safeEmp = escapeEmailHtml(params.employeeName);
  const safeEmail = escapeEmailHtml(params.employeeEmail);
  const safeFrom = escapeEmailHtml(params.fromDate);
  const safeTo = escapeEmailHtml(params.toDate);
  const safeReason = escapeEmailHtml(params.reason);

  const html = buildBrandedEmailShell({
    headerSubtitle: "Leave Approval Required",
    badgeText: "NEW LEAVE REQUEST",
    badgeBg: "#2563EB",
    accentBorderColor: "#2563EB",
    bodyHtml: `
      <tr>
        <td style="padding:26px 28px;">
          <h2 style="margin:0 0 8px 0;font-size:20px;font-weight:800;color:#121214;">Leave Approval Request</h2>
          <p style="margin:0 0 18px 0;font-size:13.5px;color:#4B5563;line-height:1.6;">
            <strong>${safeEmp}</strong> submitted a leave request that needs your review.
          </p>
          <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background-color:#F8FAFC;border:1px solid #E2E8F0;border-left:4px solid #FF5800;border-radius:12px;margin-bottom:22px;">
            <tr>
              <td style="padding:16px 18px;font-size:13px;line-height:1.7;color:#1E293B;">
                <div><strong>Employee:</strong> ${safeEmp}</div>
                <div><strong>Email:</strong> ${safeEmail}</div>
                <div><strong>Period:</strong> ${safeFrom} &rarr; ${safeTo}</div>
                <div><strong>Reason:</strong> ${safeReason}</div>
              </td>
            </tr>
          </table>
          <table role="presentation" cellpadding="0" cellspacing="0" width="100%">
            <tr>
              <td align="center" style="padding-top:4px;">
                <a href="${params.approveUrl}" style="display:inline-block;background-color:#16A34A;color:#FFFFFF;font-size:13px;font-weight:700;padding:12px 24px;border-radius:10px;text-decoration:none;margin:0 6px;">
                  &#10003; Approve Leave
                </a>
                <a href="${params.rejectUrl}" style="display:inline-block;background-color:#DC2626;color:#FFFFFF;font-size:13px;font-weight:700;padding:12px 24px;border-radius:10px;text-decoration:none;margin:0 6px;">
                  &#10007; Reject Leave
                </a>
              </td>
            </tr>
          </table>
        </td>
      </tr>`,
    footerSubnote: "One-click approval tokens expire in 7 days.",
  });

  const text = `HRIS Portal - New Leave Request\n\nEmployee: ${params.employeeName} (${params.employeeEmail})\nPeriod: ${params.fromDate} to ${params.toDate}\nReason: ${params.reason}\n\nApprove: ${params.approveUrl}\nReject: ${params.rejectUrl}`;

  const res = await deliverBrandedMail({
    to: recipients,
    replyTo: params.employeeEmail,
    subject: `[LEAVE] Request from ${params.employeeName} (${params.fromDate})`,
    text,
    html,
    logLabel: "Leave approval email to admin",
  });
  return res.success;
}

/**
 * Send Leave Request approved/rejected status notification email to the employee.
 */
export async function sendLeaveStatusEmail(
  employeeName: string,
  employeeEmail: string,
  fromDate: string,
  toDate: string,
  status: "approved" | "rejected",
  adminName?: string
): Promise<boolean> {
  const isApproved = status === "approved";
  const statusText = isApproved ? "APPROVED" : "REJECTED";
  const badgeBg = isApproved ? "#16A34A" : "#DC2626";
  const cardBg = isApproved ? "#F0FDF4" : "#FFF1F2";
  const cardBorder = isApproved ? "#86EFAC" : "#FECDD3";

  const html = buildBrandedEmailShell({
    headerSubtitle: "Leave Request Update",
    badgeText: `LEAVE ${statusText}`,
    badgeBg,
    accentBorderColor: badgeBg,
    bodyHtml: `
      <tr>
        <td style="padding:26px 28px;">
          <h2 style="margin:0 0 8px 0;font-size:20px;font-weight:800;color:#121214;">
            Leave Request ${statusText}
          </h2>
          <p style="margin:0 0 18px 0;font-size:13.5px;color:#4B5563;line-height:1.6;">
            Hello <strong>${escapeEmailHtml(employeeName)}</strong>, your leave request status has been updated.
          </p>
          <div style="background-color:${cardBg};border:1px solid ${cardBorder};border-left:4px solid ${badgeBg};border-radius:12px;padding:16px 18px;font-size:13px;line-height:1.7;color:#1E293B;">
            <div><strong>Status:</strong> <span style="color:${badgeBg};font-weight:800;">${statusText}</span></div>
            <div><strong>Period:</strong> ${escapeEmailHtml(fromDate)} &rarr; ${escapeEmailHtml(toDate)}</div>
            ${adminName ? `<div><strong>Reviewed by:</strong> ${escapeEmailHtml(adminName)}</div>` : ""}
          </div>
        </td>
      </tr>`,
  });

  const text = `HRIS Portal - Leave Request ${statusText}\n\nHello ${employeeName},\nPeriod: ${fromDate} to ${toDate}\n${adminName ? `Reviewed by: ${adminName}\n` : ""}Status: ${statusText}`;

  const res = await deliverBrandedMail({
    to: employeeEmail,
    subject: `HRIS Portal — Your Leave Request is ${statusText}`,
    text,
    html,
    logLabel: "Leave status email",
  });
  return res.success;
}

/**
 * Send WFH Request approval notification email to admins with one-click action buttons.
 */
export async function sendWfhApprovalEmail(
  params: WfhApprovalEmailParams
): Promise<boolean> {
  const recipients = resolveAdminRecipients(params.adminEmail);
  const safeEmp = escapeEmailHtml(params.employeeName);
  const safeEmail = escapeEmailHtml(params.employeeEmail);
  const safeFrom = escapeEmailHtml(params.fromDate);
  const safeTo = escapeEmailHtml(params.toDate);
  const safeReason = escapeEmailHtml(params.reason);

  const html = buildBrandedEmailShell({
    headerSubtitle: "WFH Approval Required",
    badgeText: "NEW WFH REQUEST",
    badgeBg: "#7C3AED",
    accentBorderColor: "#7C3AED",
    bodyHtml: `
      <tr>
        <td style="padding:26px 28px;">
          <h2 style="margin:0 0 8px 0;font-size:20px;font-weight:800;color:#121214;">Work From Home Request</h2>
          <p style="margin:0 0 18px 0;font-size:13.5px;color:#4B5563;line-height:1.6;">
            <strong>${safeEmp}</strong> submitted a Work From Home request for your review.
          </p>
          <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background-color:#F5F3FF;border:1px solid #DDD6FE;border-left:4px solid #7C3AED;border-radius:12px;margin-bottom:22px;">
            <tr>
              <td style="padding:16px 18px;font-size:13px;line-height:1.7;color:#1E293B;">
                <div><strong>Employee:</strong> ${safeEmp}</div>
                <div><strong>Email:</strong> ${safeEmail}</div>
                <div><strong>Period:</strong> ${safeFrom} &rarr; ${safeTo}</div>
                <div><strong>Reason:</strong> ${safeReason}</div>
              </td>
            </tr>
          </table>
          <table role="presentation" cellpadding="0" cellspacing="0" width="100%">
            <tr>
              <td align="center" style="padding-top:4px;">
                <a href="${params.approveUrl}" style="display:inline-block;background-color:#16A34A;color:#FFFFFF;font-size:13px;font-weight:700;padding:12px 24px;border-radius:10px;text-decoration:none;margin:0 6px;">
                  &#10003; Approve WFH
                </a>
                <a href="${params.rejectUrl}" style="display:inline-block;background-color:#DC2626;color:#FFFFFF;font-size:13px;font-weight:700;padding:12px 24px;border-radius:10px;text-decoration:none;margin:0 6px;">
                  &#10007; Reject WFH
                </a>
              </td>
            </tr>
          </table>
        </td>
      </tr>`,
    footerSubnote: "One-click approval tokens expire in 7 days.",
  });

  const text = `HRIS Portal - New WFH Request\n\nEmployee: ${params.employeeName} (${params.employeeEmail})\nPeriod: ${params.fromDate} to ${params.toDate}\nReason: ${params.reason}\n\nApprove: ${params.approveUrl}\nReject: ${params.rejectUrl}`;

  const res = await deliverBrandedMail({
    to: recipients,
    replyTo: params.employeeEmail,
    subject: `[WFH] Request from ${params.employeeName} (${params.fromDate})`,
    text,
    html,
    logLabel: "WFH approval email to admin",
  });
  return res.success;
}

/**
 * Send WFH status (approved/rejected) confirmation email to the employee.
 */
export async function sendWfhStatusEmail(
  employeeName: string,
  employeeEmail: string,
  fromDate: string,
  toDate: string,
  status: "approved" | "rejected",
  adminName?: string
): Promise<boolean> {
  const isApproved = status === "approved";
  const statusText = isApproved ? "APPROVED" : "REJECTED";
  const badgeBg = isApproved ? "#16A34A" : "#DC2626";
  const cardBg = isApproved ? "#F0FDF4" : "#FFF1F2";
  const cardBorder = isApproved ? "#86EFAC" : "#FECDD3";

  const html = buildBrandedEmailShell({
    headerSubtitle: "WFH Request Update",
    badgeText: `WFH ${statusText}`,
    badgeBg,
    accentBorderColor: badgeBg,
    bodyHtml: `
      <tr>
        <td style="padding:26px 28px;">
          <h2 style="margin:0 0 8px 0;font-size:20px;font-weight:800;color:#121214;">
            Work From Home Request ${statusText}
          </h2>
          <p style="margin:0 0 18px 0;font-size:13.5px;color:#4B5563;line-height:1.6;">
            Hello <strong>${escapeEmailHtml(employeeName)}</strong>, your WFH request has been reviewed.
          </p>
          <div style="background-color:${cardBg};border:1px solid ${cardBorder};border-left:4px solid ${badgeBg};border-radius:12px;padding:16px 18px;font-size:13px;line-height:1.7;color:#1E293B;">
            <div><strong>Status:</strong> <span style="color:${badgeBg};font-weight:800;">${statusText}</span></div>
            <div><strong>Period:</strong> ${escapeEmailHtml(fromDate)} &rarr; ${escapeEmailHtml(toDate)}</div>
            ${adminName ? `<div><strong>Reviewed by:</strong> ${escapeEmailHtml(adminName)}</div>` : ""}
          </div>
        </td>
      </tr>`,
  });

  const text = `HRIS Portal - WFH Request ${statusText}\n\nHello ${employeeName},\nPeriod: ${fromDate} to ${toDate}\n${adminName ? `Reviewed by: ${adminName}\n` : ""}Status: ${statusText}`;

  const res = await deliverBrandedMail({
    to: employeeEmail,
    subject: `HRIS Portal — Your WFH Request is ${statusText}`,
    text,
    html,
    logLabel: "WFH status email",
  });
  return res.success;
}

/**
 * Shared 6-digit OTP email builder for password reset, profile updates, and email changes.
 */
function buildOtpEmailHtml(params: {
  subtitle: string;
  badgeText: string;
  heading: string;
  greetingName: string;
  instructionHtml: string;
  code: string;
  footnote: string;
}): string {
  return buildBrandedEmailShell({
    headerSubtitle: params.subtitle,
    badgeText: params.badgeText,
    bodyHtml: `
      <tr>
        <td style="padding:26px 28px;">
          <h2 style="margin:0 0 8px 0;font-size:20px;font-weight:800;color:#121214;">${params.heading}</h2>
          <p style="margin:0 0 16px 0;font-size:13.5px;color:#4B5563;line-height:1.6;">
            Hello <strong>${escapeEmailHtml(params.greetingName)}</strong>, ${params.instructionHtml}
          </p>
          <div style="background-color:#FFF4EE;border:2px solid #FFAC80;border-radius:14px;padding:18px;text-align:center;font-size:30px;font-weight:900;letter-spacing:8px;color:#FF5800;margin:18px 0;font-family:monospace;">
            ${escapeEmailHtml(params.code)}
          </div>
          <p style="margin:0;font-size:12px;color:#6B7280;line-height:1.5;">
            ${params.footnote}
          </p>
        </td>
      </tr>`,
    footerSubnote: "For security, this one-time verification code expires in 15 minutes.",
  });
}

/**
 * Send 6-digit OTP verification code for password reset.
 */
export async function sendPasswordResetCodeEmail(
  employeeEmail: string,
  employeeName: string,
  code: string
): Promise<{ success: boolean; error?: string }> {
  const html = buildOtpEmailHtml({
    subtitle: "Account Security",
    badgeText: "PASSWORD RESET",
    heading: "Password Reset Code",
    greetingName: employeeName,
    instructionHtml: "use the 6-digit verification code below to reset your HRIS Portal password:",
    code,
    footnote:
      "This code expires in 15 minutes. If you did not request a password reset, you can safely ignore this email.",
  });

  return deliverBrandedMail({
    to: employeeEmail,
    subject: "HRIS Portal — Password Reset Verification Code",
    text: `Hello ${employeeName},\n\nYour HRIS Portal password reset verification code is: ${code}\n\nThis code expires in 15 minutes.`,
    html,
    logLabel: "Password reset OTP",
  });
}

/**
 * Send 6-digit OTP to an employee's registered email before saving profile edits.
 */
export async function sendProfileUpdateOtpEmail(
  registeredEmail: string,
  employeeName: string,
  code: string
): Promise<{ success: boolean; error?: string }> {
  const html = buildOtpEmailHtml({
    subtitle: "Profile Security",
    badgeText: "PROFILE OTP",
    heading: "Confirm Profile Update",
    greetingName: employeeName,
    instructionHtml:
      "use the 6-digit verification code below to confirm updates to your profile details:",
    code,
    footnote: `Sent to your registered email (${escapeEmailHtml(registeredEmail)}). Expires in 15 minutes.`,
  });

  return deliverBrandedMail({
    to: registeredEmail,
    subject: "HRIS Portal — Profile Update Verification Code",
    text: `Hello ${employeeName},\n\nYour 6-digit verification code to confirm updating your profile details is: ${code}\n\nThis code expires in 15 minutes.`,
    html,
    logLabel: "Profile update OTP",
  });
}

/**
 * Send 6-digit OTP to a new email ID when Admin updates an employee's registered email.
 */
export async function sendAdminEmailChangeOtpEmail(
  newEmail: string,
  employeeName: string,
  adminName: string,
  code: string
): Promise<{ success: boolean; error?: string }> {
  const html = buildOtpEmailHtml({
    subtitle: "Email Verification",
    badgeText: "NEW EMAIL OTP",
    heading: "Verify New Registered Email",
    greetingName: employeeName,
    instructionHtml: `your HR Administrator (<strong>${escapeEmailHtml(adminName)}</strong>) initiated a request to set <strong>${escapeEmailHtml(newEmail)}</strong> as your registered Login ID. Share this OTP with HR to confirm:`,
    code,
    footnote: "This verification code expires in 15 minutes.",
  });

  return deliverBrandedMail({
    to: newEmail,
    subject: "HRIS Portal — Verify New Registered Email ID",
    text: `Hello ${employeeName},\n\nHR Administrator (${adminName}) initiated a request to update your HRIS Portal email to ${newEmail}.\n\nVerification OTP Code: ${code}\n\nThis code expires in 15 minutes.`,
    html,
    logLabel: "Admin email-change OTP",
  });
}

/**
 * Send a party-animated Company Holiday declaration email OR a polite Holiday Cancellation email.
 */
export async function sendCompanyHolidayAnnouncementEmail(
  params: CompanyHolidayEmailParams
): Promise<{ success: boolean; error?: string }> {
  const safeName = escapeEmailHtml(params.employeeName || "Team Member");
  const safeDate = escapeEmailHtml(params.formattedDate);
  const safeTitle = escapeEmailHtml(params.holidayTitle?.trim() || "");
  const safeAdmin = escapeEmailHtml(params.adminName || "HR Administration");
  const isDeclared = params.action === "declared";

  const extraHeadCss = isDeclared
    ? `<style>
        @keyframes partyFloat {
          0%, 100% { transform: translateY(0px) rotate(0deg); }
          50% { transform: translateY(-6px) rotate(4deg); }
        }
        @keyframes shimmerGlow {
          0%, 100% { box-shadow: 0 0 0 rgba(255,88,0,0.15); }
          50% { box-shadow: 0 8px 28px rgba(255,88,0,0.35); }
        }
        .party-float { display: inline-block; animation: partyFloat 2.4s ease-in-out infinite; }
        .party-card { animation: shimmerGlow 2.8s ease-in-out infinite; }
      </style>`
    : "";

  const html = isDeclared
    ? buildBrandedEmailShell({
        headerSubtitle: "Official Holiday Celebration",
        badgeText: "🎉 CELEBRATION",
        topStripGradient:
          "linear-gradient(90deg,#FF5800 0%,#F59E0B 25%,#10B981 50%,#3B82F6 75%,#EC4899 100%)",
        extraHeadCss,
        heroSectionHtml: `
          <tr>
            <td style="background:linear-gradient(135deg,#FFF4EE 0%,#FEF3C7 50%,#ECFDF5 100%);padding:26px 28px;text-align:center;border-bottom:1px solid #F3E8FF;">
              <div class="party-float" style="font-size:38px;line-height:1;margin-bottom:8px;">🎉 &nbsp;🥳 &nbsp;🎊</div>
              <div style="font-size:11px;font-weight:800;letter-spacing:2px;text-transform:uppercase;color:#B83D00;">✨ &nbsp; ● &nbsp; ★ &nbsp; Company Holiday Announced &nbsp; ★ &nbsp; ● &nbsp; ✨</div>
              <h1 style="margin:10px 0 4px 0;font-size:24px;font-weight:900;color:#121214;">Enjoy Your Day Off!</h1>
              <p style="margin:0;font-size:14px;color:#4B5563;">Hi <strong>${safeName}</strong>, great news from ${safeAdmin}!</p>
            </td>
          </tr>`,
        bodyHtml: `
          <tr>
            <td style="padding:28px;">
              <div class="party-card" style="background-color:#FFF7ED;border:2px solid #FFAC80;border-radius:16px;padding:22px;text-align:center;margin-bottom:20px;">
                <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:1.2px;color:#C2410C;">Declared Company Holiday</div>
                <div style="font-size:22px;font-weight:900;color:#121214;margin-top:6px;">📅 ${safeDate}</div>
                ${
                  safeTitle
                    ? `<div style="display:inline-block;margin-top:10px;background-color:#FFFFFF;border:1px solid #FED7AA;color:#9A3412;font-size:13px;font-weight:700;padding:6px 14px;border-radius:999px;">🎈 ${safeTitle}</div>`
                    : ""
                }
              </div>
              <p style="margin:0 0 12px 0;font-size:14px;line-height:1.6;color:#374151;">
                <strong>${safeDate}</strong> has officially been marked as a <strong>Company Holiday</strong> on the HRIS Portal calendar.
              </p>
              <p style="margin:0;font-size:13px;line-height:1.6;color:#6B7280;">
                No leave application is needed — it is automatically treated as a paid holiday, and you will receive an evening-before reminder email.
              </p>
            </td>
          </tr>`,
        footerSubnote: "Warm wishes from HRIS Portal • Have a wonderful celebration! 🎊",
      })
    : buildBrandedEmailShell({
        headerSubtitle: "Calendar Schedule Update",
        badgeText: "HOLIDAY CANCELED",
        badgeBg: "#E11D48",
        accentBorderColor: "#E11D48",
        bodyHtml: `
          <tr>
            <td style="padding:28px;">
              <h2 style="margin:0 0 10px 0;font-size:20px;color:#121214;">Company Holiday Cancellation Notice</h2>
              <p style="margin:0 0 16px 0;font-size:14px;color:#374151;line-height:1.6;">
                Hello <strong>${safeName}</strong>, please note that the company holiday previously scheduled for <strong>${safeDate}</strong> has been <strong>canceled</strong> by ${safeAdmin}.
              </p>
              <div style="background-color:#FFF1F2;border:1px solid #FECDD3;border-left:4px solid #E11D48;border-radius:12px;padding:16px 18px;margin-bottom:16px;">
                <div style="font-size:12px;font-weight:700;color:#9F1239;text-transform:uppercase;">Updated Working Day</div>
                <div style="font-size:17px;font-weight:800;color:#121214;margin-top:4px;">📅 ${safeDate} — Regular Working Day</div>
                ${safeTitle ? `<div style="font-size:13px;color:#881337;margin-top:6px;">Note: ${safeTitle}</div>` : ""}
              </div>
              <p style="margin:0;font-size:13px;color:#6B7280;line-height:1.6;">
                Attendance will be recorded as a standard working day. Contact HR if you need any assistance.
              </p>
            </td>
          </tr>`,
      });

  const subject = isDeclared
    ? `🎉 HRIS Portal — Company Holiday Declared on ${params.formattedDate}!`
    : `HRIS Portal — Company Holiday Canceled for ${params.formattedDate}`;

  const text = isDeclared
    ? `Hello ${params.employeeName},\n\nGreat news! ${params.formattedDate} has been declared a Company Holiday${params.holidayTitle ? ` (${params.holidayTitle})` : ""}.\nEnjoy your day off!\n\n- HRIS Portal (Droxcare)`
    : `Hello ${params.employeeName},\n\nPlease note that the Company Holiday on ${params.formattedDate} has been canceled${params.holidayTitle ? ` (${params.holidayTitle})` : ""} and will be a regular working day.\n\n- HRIS Portal (Droxcare)`;

  return deliverBrandedMail({
    to: params.employeeEmail,
    subject,
    text,
    html,
    logLabel: `Company holiday (${params.action})`,
  });
}

/**
 * Send festive "Tomorrow is a Holiday!" reminder email to an employee.
 */
export async function sendCompanyHolidayReminderEmail(
  params: TomorrowHolidayReminderParams
): Promise<{ success: boolean; error?: string }> {
  const safeName = escapeEmailHtml(params.employeeName || "Team Member");
  const safeDate = escapeEmailHtml(params.formattedDate);
  const safeKind = escapeEmailHtml(params.holidayKind);
  const safeTitle = escapeEmailHtml(params.holidayTitle?.trim() || "");

  const html = buildBrandedEmailShell({
    headerSubtitle: "Holiday Reminder",
    badgeText: "🥳 TOMORROW OFF!",
    badgeBg: "#10B981",
    accentBorderColor: "#10B981",
    topStripGradient:
      "linear-gradient(90deg,#3B82F6 0%,#10B981 35%,#F59E0B 70%,#FF5800 100%)",
    extraHeadCss: `<style>
      @keyframes bellBounce {
        0%, 100% { transform: translateY(0px) scale(1); }
        50% { transform: translateY(-5px) scale(1.06); }
      }
      .holiday-bounce { display: inline-block; animation: bellBounce 2.2s ease-in-out infinite; }
    </style>`,
    heroSectionHtml: `
      <tr>
        <td style="background:linear-gradient(135deg,#EFF6FF 0%,#FFF7ED 55%,#ECFDF5 100%);padding:26px 28px;text-align:center;">
          <div class="holiday-bounce" style="font-size:38px;line-height:1;margin-bottom:10px;">🎉 🎊 ✨</div>
          <h1 style="margin:0 0 6px 0;font-size:23px;font-weight:900;color:#121214;">Reminder: Tomorrow is a Holiday!</h1>
          <p style="margin:0;font-size:14px;color:#4B5563;">Hi <strong>${safeName}</strong>, recharge and enjoy your upcoming holiday.</p>
        </td>
      </tr>`,
    bodyHtml: `
      <tr>
        <td style="padding:26px 28px;">
          <div style="background-color:#F8FAFC;border:2px solid #93C5FD;border-radius:16px;padding:20px;text-align:center;margin-bottom:18px;">
            <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:1.2px;color:#1D4ED8;">${safeKind}</div>
            <div style="font-size:22px;font-weight:900;color:#121214;margin-top:6px;">📅 ${safeDate}</div>
            ${
              safeTitle
                ? `<div style="display:inline-block;margin-top:10px;background-color:#FFFFFF;border:1px solid #BFDBFE;color:#1E40AF;font-size:13px;font-weight:700;padding:6px 14px;border-radius:999px;">🎈 ${safeTitle}</div>`
                : ""
            }
          </div>
          <p style="margin:0;font-size:13px;line-height:1.6;color:#4B5563;text-align:center;">
            Tomorrow is marked as a paid holiday on the HRIS Portal calendar. Have a relaxing &amp; joyful day!
          </p>
        </td>
      </tr>`,
    footerSubnote: "Wishing you a wonderful holiday! 🌟",
  });

  return deliverBrandedMail({
    to: params.employeeEmail,
    subject: `🎉 HRIS Portal — Reminder: Tomorrow (${params.formattedDate}) is a ${params.holidayKind}!`,
    text: `Hello ${params.employeeName},\n\nFriendly reminder: Tomorrow (${params.formattedDate}) is a ${params.holidayKind}${params.holidayTitle ? ` — ${params.holidayTitle}` : ""}.\nEnjoy your holiday!\n\n- HRIS Portal (Droxcare)`,
    html,
    logLabel: "Tomorrow holiday reminder",
  });
}

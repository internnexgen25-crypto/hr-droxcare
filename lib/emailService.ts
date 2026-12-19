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
  cc?: string;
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
      ...(params.cc ? { cc: params.cc } : {}),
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
 * Send security confirmation notice after a user changes their password in Profile Settings.
 */
export async function sendPasswordChangedNoticeEmail(
  userEmail: string,
  userName: string
): Promise<{ success: boolean; error?: string }> {
  const html = buildBrandedEmailShell({
    headerSubtitle: "Account Security",
    badgeText: "PASSWORD UPDATED",
    badgeBg: "#ECFDF5",
    badgeColor: "#047857",
    bodyHtml: `
      <tr>
        <td style="padding:28px;">
          <p style="margin:0 0 10px 0;font-size:15px;color:#121214;font-weight:700;">
            Hello ${escapeEmailHtml(userName)},
          </p>
          <p style="margin:0 0 16px 0;font-size:14px;color:#424242;line-height:1.6;">
            Your HRIS Portal account password was updated from Profile Settings. You can now use your new password on future sign-ins.
          </p>
          <div style="border:1px solid #E2E8F0;border-radius:12px;padding:12px 14px;background:#F8FAFC;font-size:12px;color:#475569;line-height:1.5;">
            If you did not make this change, please reset your password immediately or notify HR Administration.
          </div>
        </td>
      </tr>
    `,
    footerSubnote: `Account: ${escapeEmailHtml(userEmail)}`,
  });

  return deliverBrandedMail({
    to: userEmail,
    subject: "HRIS Portal — Account Password Updated",
    text: `Hello ${userName},\n\nYour HRIS Portal password was just updated from Profile Settings.\nIf you did not make this change, please contact HR Administration immediately.`,
    html,
    logLabel: "Password change notice",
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

export interface ResignationAdminEmailParams {
  employeeName: string;
  employeeEmail: string;
  employeeCode?: string;
  designation?: string;
  department?: string;
  subject?: string;
  reason: string;
  details?: string;
  requestedLastWorkingDate?: string;
  submittedOn: string;
  portalUrl?: string;
}

function formatResignationLetterHtml(params: {
  employeeName: string;
  designation?: string;
  department?: string;
  reason: string;
  details?: string;
  requestedLastWorkingDate?: string;
}): string {
  const customBody = (params.details || "").trim();
  if (customBody) {
    return escapeEmailHtml(customBody).replace(/\r?\n/g, "<br/>");
  }
  const roleDesc = [params.designation, params.department].filter(Boolean).join(", ");
  const lastDayClause = params.requestedLastWorkingDate
    ? `, with my requested last working date being <strong>${escapeEmailHtml(params.requestedLastWorkingDate)}</strong>`
    : "";
  return (
    `Dear HR &amp; Management Team,<br/><br/>` +
    `Please accept this letter as formal notification of my resignation from my position${roleDesc ? ` as <strong>${escapeEmailHtml(roleDesc)}</strong>` : ""} at Droxcare` +
    `${lastDayClause}.<br/><br/>` +
    `<strong>Reason:</strong> ${escapeEmailHtml(params.reason)}<br/><br/>` +
    `Thank you for the opportunities and support provided during my tenure. I am committed to ensuring a smooth and thorough handover of all responsibilities.<br/><br/>` +
    `Sincerely,<br/><strong>${escapeEmailHtml(params.employeeName)}</strong>`
  );
}

/**
 * Notify HR Admins with a formal, professional resignation email when an employee submits from the Portal.
 */
export async function sendResignationAdminRequestEmail(
  params: ResignationAdminEmailParams
): Promise<{ success: boolean; error?: string }> {
  const recipient = resolveAdminRecipients();
  const resignationSubject =
    (params.subject || "").trim() || `Formal Resignation — ${params.employeeName}`;
  const safeSubject = escapeEmailHtml(resignationSubject);
  const safeName = escapeEmailHtml(params.employeeName);
  const safeEmail = escapeEmailHtml(params.employeeEmail);
  const safeCode = escapeEmailHtml(params.employeeCode || "—");
  const safeRole = escapeEmailHtml(
    [params.designation, params.department].filter(Boolean).join(" • ") || "Employee"
  );
  const safeReason = escapeEmailHtml(params.reason);
  const safeLastDay = escapeEmailHtml(
    params.requestedLastWorkingDate || "Standard notice / Admin review"
  );
  const safeSubmitted = escapeEmailHtml(params.submittedOn);
  const letterHtml = formatResignationLetterHtml(params);
  const baseUrl =
    params.portalUrl ||
    process.env.NEXT_PUBLIC_BASE_URL ||
    "https://hrdroxcare.vercel.app";

  const html = buildBrandedEmailShell({
    headerSubtitle: "Formal Resignation Submission • Admin Review",
    badgeText: "RESIGNATION NOTICE",
    badgeBg: "#E11D48",
    accentBorderColor: "#E11D48",
    bodyHtml: `
      <tr>
        <td style="padding:28px;">
          <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.9px;color:#9F1239;margin-bottom:4px;">Subject</div>
          <h2 style="margin:0 0 16px 0;font-size:20px;color:#121214;line-height:1.3;">${safeSubject}</h2>

          <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#FFF8F5;border:1px solid #FED7AA;border-radius:14px;margin-bottom:18px;">
            <tr><td style="padding:16px 18px;">
              <table width="100%" cellpadding="0" cellspacing="0" style="font-size:13px;color:#374151;">
                <tr>
                  <td style="padding:4px 0;color:#6B7280;width:165px;">Employee</td>
                  <td style="padding:4px 0;font-weight:700;color:#121214;">${safeName} (${safeCode})</td>
                </tr>
                <tr>
                  <td style="padding:4px 0;color:#6B7280;">Role &amp; Email</td>
                  <td style="padding:4px 0;">${safeRole} &bull; ${safeEmail}</td>
                </tr>
                <tr>
                  <td style="padding:4px 0;color:#6B7280;">Submitted On</td>
                  <td style="padding:4px 0;font-weight:600;">${safeSubmitted}</td>
                </tr>
                <tr>
                  <td style="padding:4px 0;color:#6B7280;">Requested Last Day</td>
                  <td style="padding:4px 0;font-weight:600;">${safeLastDay}</td>
                </tr>
                <tr>
                  <td style="padding:4px 0;color:#6B7280;">Primary Reason</td>
                  <td style="padding:4px 0;font-weight:700;color:#9F1239;">${safeReason}</td>
                </tr>
              </table>
            </td></tr>
          </table>

          <div style="background-color:#FFFFFF;border:1px solid #E5E7EB;border-left:4px solid #121214;border-radius:12px;padding:18px 20px;margin-bottom:22px;">
            <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.8px;color:#6B7280;margin-bottom:8px;">Formal Resignation Letter</div>
            <div style="font-size:14px;line-height:1.7;color:#1F2937;">${letterHtml}</div>
          </div>

          <table cellpadding="0" cellspacing="0">
            <tr>
              <td style="background-color:#FF5800;border-radius:10px;">
                <a href="${escapeEmailHtml(baseUrl)}/admin" style="display:inline-block;padding:12px 22px;color:#FFFFFF;font-size:13px;font-weight:700;text-decoration:none;">
                  Review in Admin Portal →
                </a>
              </td>
            </tr>
          </table>
        </td>
      </tr>`,
    footerSubnote: "Review in HRIS Portal → Resignations to schedule a discussion/call, approve, or decline.",
  });

  const letterPlain =
    (params.details || "").trim() ||
    `Dear HR & Management Team,\n\nPlease accept this as formal notification of my resignation (${params.reason}).`;

  return deliverBrandedMail({
    to: recipient,
    replyTo: !isPlaceholderEmail(params.employeeEmail) ? params.employeeEmail : undefined,
    subject: `HRIS Portal — ${resignationSubject} (${params.employeeName})`,
    text: `Subject: ${resignationSubject}\nFrom: ${params.employeeName} (${params.employeeCode || "—"}) <${params.employeeEmail}>\nSubmitted On: ${params.submittedOn}\nRequested Last Day: ${params.requestedLastWorkingDate || "Standard review"}\nReason: ${params.reason}\n\n${letterPlain}\n\nReview in Admin Portal: ${baseUrl}/admin`,
    html,
    logLabel: "Resignation admin alert",
  });
}

export interface ResignationEmployeeStatusEmailParams {
  employeeName: string;
  employeeEmail: string;
  stage: "submitted" | "discussion" | "approved" | "rejected" | "withdrawn" | "auto_ex_employee";
  subject?: string;
  reason: string;
  details?: string;
  submittedOn?: string;
  requestedLastWorkingDate?: string;
  discussionCallAt?: string;
  discussionNote?: string;
  adminNote?: string;
  lastWorkingDate?: string;
  exEmployeeEffectiveDate?: string;
  actorName?: string;
}

/**
 * Send formal status update & confirmation copy emails to the employee for every resignation milestone.
 */
export async function sendResignationStatusEmail(
  params: ResignationEmployeeStatusEmailParams
): Promise<{ success: boolean; error?: string }> {
  const safeName = escapeEmailHtml(params.employeeName);
  const resignationSubject =
    (params.subject || "").trim() || `Formal Resignation — ${params.employeeName}`;
  const safeResSubject = escapeEmailHtml(resignationSubject);
  const safeReason = escapeEmailHtml(params.reason);
  const safeActor = escapeEmailHtml(params.actorName || "HR Admin");
  const safeAdminNote = escapeEmailHtml(params.adminNote?.trim() || "");
  const safeCallAt = escapeEmailHtml(params.discussionCallAt?.trim() || "");
  const safeDiscussionNote = escapeEmailHtml(params.discussionNote?.trim() || "");
  const safeLastWorking = escapeEmailHtml(params.lastWorkingDate || "—");
  const safeEffectiveEx = escapeEmailHtml(params.exEmployeeEffectiveDate || "—");
  const safeSubmittedOn = escapeEmailHtml(params.submittedOn || "Today");
  const safeRequestedLastDay = escapeEmailHtml(
    params.requestedLastWorkingDate || "Standard notice / Admin review"
  );

  let headerSubtitle = "Resignation Update";
  let badgeText = "UPDATE";
  let badgeBg = "#FF5800";
  let accentBorderColor = "#FF5800";
  let headline = "Resignation Status Updated";
  let intro = `Dear <strong>${safeName}</strong>, there is a formal update on your resignation submission.`;
  let detailsHtml = "";
  let extraBlockHtml = "";
  let subject = `HRIS Portal — Resignation Status Update`;
  let textSummary = "";

  if (params.stage === "submitted") {
    headerSubtitle = "Resignation Copy • Delivery Confirmation";
    badgeText = "SENT SUCCESSFULLY";
    badgeBg = "#10B981";
    accentBorderColor = "#10B981";
    headline = "Resignation Sent Successfully (Your Copy)";
    intro = `Dear <strong>${safeName}</strong>, your formal resignation has been <strong>sent successfully</strong> to HR Admin &amp; Management and recorded on the HRIS Portal. Please retain this email as a copy for your records.`;
    subject = `HRIS Portal — Resignation Copy (Sent Successfully): ${resignationSubject}`;
    textSummary = `Your resignation (${resignationSubject}) has been sent successfully to HR Admin and recorded in the HRIS Portal.\nStatus: Sent Successfully (Pending HR Review)\nReason: ${params.reason}`;
    detailsHtml = `
      <tr><td style="padding:5px 0;color:#6B7280;width:185px;">Delivery Status</td><td style="padding:5px 0;font-weight:700;color:#047857;">✓ Sent Successfully to HR Admin</td></tr>
      <tr><td style="padding:5px 0;color:#6B7280;">Request Status</td><td style="padding:5px 0;font-weight:700;color:#B45309;">Pending Admin Review</td></tr>
      <tr><td style="padding:5px 0;color:#6B7280;">Subject</td><td style="padding:5px 0;font-weight:700;color:#121214;">${safeResSubject}</td></tr>
      <tr><td style="padding:5px 0;color:#6B7280;">Primary Reason</td><td style="padding:5px 0;font-weight:600;">${safeReason}</td></tr>
      <tr><td style="padding:5px 0;color:#6B7280;">Submitted On</td><td style="padding:5px 0;">${safeSubmittedOn}</td></tr>
      <tr><td style="padding:5px 0;color:#6B7280;">Requested Last Day</td><td style="padding:5px 0;">${safeRequestedLastDay}</td></tr>`;
    const copyLetterHtml = formatResignationLetterHtml({
      employeeName: params.employeeName,
      reason: params.reason,
      details: params.details,
      requestedLastWorkingDate: params.requestedLastWorkingDate,
    });
    extraBlockHtml = `
      <div style="background-color:#FFFFFF;border:1px solid #E5E7EB;border-left:4px solid #121214;border-radius:12px;padding:16px 18px;margin-bottom:18px;">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.8px;color:#6B7280;margin-bottom:8px;">Copy of Your Resignation Letter</div>
        <div style="font-size:13px;line-height:1.65;color:#1F2937;">${copyLetterHtml}</div>
      </div>`;
  } else if (params.stage === "discussion") {
    headerSubtitle = "HR Retention & Exit Discussion";
    badgeText = "DISCUSSION / CALL";
    badgeBg = "#2563EB";
    accentBorderColor = "#2563EB";
    headline = "Discussion / Call Scheduled Regarding Your Resignation";
    intro = `Dear <strong>${safeName}</strong>, ${safeActor} has reviewed your resignation (<em>${safeResSubject}</em>) and requested a discussion / call.`;
    subject = `HRIS Portal — Resignation Discussion / Call Update: ${resignationSubject}`;
    textSummary = `${params.actorName || "HR Admin"} scheduled a Discussion/Call for "${resignationSubject}".${params.discussionCallAt ? ` Scheduled: ${params.discussionCallAt}.` : ""}${params.discussionNote ? ` Notes: ${params.discussionNote}` : ""}`;
    detailsHtml = `
      <tr><td style="padding:5px 0;color:#6B7280;width:170px;">Current Status</td><td style="padding:5px 0;font-weight:700;color:#1D4ED8;">Discussion / Call Scheduled</td></tr>
      <tr><td style="padding:5px 0;color:#6B7280;">Subject</td><td style="padding:5px 0;font-weight:600;">${safeResSubject}</td></tr>
      ${safeCallAt ? `<tr><td style="padding:5px 0;color:#6B7280;">Call / Meeting Time</td><td style="padding:5px 0;font-weight:700;color:#121214;">${safeCallAt}</td></tr>` : ""}
      ${safeDiscussionNote ? `<tr><td style="padding:5px 0;color:#6B7280;vertical-align:top;">Message from HR</td><td style="padding:5px 0;color:#111827;">${safeDiscussionNote}</td></tr>` : ""}
      <tr><td style="padding:5px 0;color:#6B7280;">Primary Reason</td><td style="padding:5px 0;">${safeReason}</td></tr>`;
  } else if (params.stage === "approved") {
    headerSubtitle = "Offboarding Schedule Confirmed";
    badgeText = "APPROVED";
    badgeBg = "#10B981";
    accentBorderColor = "#10B981";
    headline = "Resignation Approved";
    intro = `Dear <strong>${safeName}</strong>, your resignation request (<em>${safeResSubject}</em>) has been formally <strong>approved</strong> by ${safeActor}. Your account remains active through your notice timeline and will automatically transition to Ex-Employees on the date below.`;
    subject = `HRIS Portal — Resignation Approved (Last Day: ${params.lastWorkingDate || "Confirmed"})`;
    textSummary = `Your resignation (${resignationSubject}) was approved by ${params.actorName || "HR Admin"}. Last Working Date: ${params.lastWorkingDate || "—"}. Automatic move to Ex-Employees: ${params.exEmployeeEffectiveDate || "—"}.${params.adminNote ? ` Remarks: ${params.adminNote}` : ""}`;
    detailsHtml = `
      <tr><td style="padding:5px 0;color:#6B7280;width:185px;">Status</td><td style="padding:5px 0;font-weight:700;color:#047857;">Approved</td></tr>
      <tr><td style="padding:5px 0;color:#6B7280;">Subject</td><td style="padding:5px 0;font-weight:600;">${safeResSubject}</td></tr>
      <tr><td style="padding:5px 0;color:#6B7280;">Last Working Date</td><td style="padding:5px 0;font-weight:700;color:#121214;">${safeLastWorking}</td></tr>
      <tr><td style="padding:5px 0;color:#6B7280;">Auto Ex-Employee Date</td><td style="padding:5px 0;font-weight:700;color:#B45309;">${safeEffectiveEx}</td></tr>
      ${safeAdminNote ? `<tr><td style="padding:5px 0;color:#6B7280;vertical-align:top;">Admin Remarks</td><td style="padding:5px 0;">${safeAdminNote}</td></tr>` : ""}`;
  } else if (params.stage === "rejected") {
    headerSubtitle = "Resignation Decision Update";
    badgeText = "REJECTED / RETAINED";
    badgeBg = "#E11D48";
    accentBorderColor = "#E11D48";
    headline = "Resignation Request Declined";
    intro = `Dear <strong>${safeName}</strong>, ${safeActor} has declined / closed your resignation request (<em>${safeResSubject}</em>), and your active employment continues.`;
    subject = `HRIS Portal — Resignation Declined: ${resignationSubject}`;
    textSummary = `Your resignation request (${resignationSubject}) was declined by ${params.actorName || "HR Admin"}.${params.adminNote ? ` Remarks: ${params.adminNote}` : ""}`;
    detailsHtml = `
      <tr><td style="padding:5px 0;color:#6B7280;width:170px;">Status</td><td style="padding:5px 0;font-weight:700;color:#BE123C;">Rejected (Active Employment Continues)</td></tr>
      <tr><td style="padding:5px 0;color:#6B7280;">Subject</td><td style="padding:5px 0;font-weight:600;">${safeResSubject}</td></tr>
      ${safeAdminNote ? `<tr><td style="padding:5px 0;color:#6B7280;vertical-align:top;">Admin Remarks</td><td style="padding:5px 0;">${safeAdminNote}</td></tr>` : ""}`;
  } else if (params.stage === "withdrawn") {
    headerSubtitle = "Resignation Withdrawn";
    badgeText = "WITHDRAWN";
    badgeBg = "#64748B";
    accentBorderColor = "#64748B";
    headline = "Resignation Request Withdrawn";
    intro = `Dear <strong>${safeName}</strong>, your resignation request (<em>${safeResSubject}</em>) has been withdrawn cleanly and your active employment status continues.`;
    subject = `HRIS Portal — Resignation Withdrawn: ${resignationSubject}`;
    textSummary = `Your resignation request (${resignationSubject}) has been withdrawn.`;
    detailsHtml = `
      <tr><td style="padding:5px 0;color:#6B7280;width:170px;">Status</td><td style="padding:5px 0;font-weight:700;color:#475569;">Withdrawn</td></tr>
      <tr><td style="padding:5px 0;color:#6B7280;">Subject</td><td style="padding:5px 0;font-weight:600;">${safeResSubject}</td></tr>
      <tr><td style="padding:5px 0;color:#6B7280;">Original Reason</td><td style="padding:5px 0;">${safeReason}</td></tr>`;
  } else {
    headerSubtitle = "Offboarding Completed";
    badgeText = "EX-EMPLOYEE MOVED";
    badgeBg = "#334155";
    accentBorderColor = "#334155";
    headline = "Account Transitioned to Ex-Employees";
    intro = `Dear <strong>${safeName}</strong>, as scheduled upon approval of your resignation, your offboarding period is now complete and your profile has been moved to <strong>Ex-Employees</strong> effective <strong>${safeEffectiveEx}</strong>.`;
    subject = `HRIS Portal — Offboarding Completed (Effective ${params.exEmployeeEffectiveDate || ""})`;
    textSummary = `Your account has been moved to Ex-Employees effective ${params.exEmployeeEffectiveDate || ""}. Thank you for your contributions at Droxcare.`;
    detailsHtml = `
      <tr><td style="padding:5px 0;color:#6B7280;width:185px;">Status</td><td style="padding:5px 0;font-weight:700;color:#1E293B;">Ex-Employee</td></tr>
      <tr><td style="padding:5px 0;color:#6B7280;">Subject</td><td style="padding:5px 0;">${safeResSubject}</td></tr>
      <tr><td style="padding:5px 0;color:#6B7280;">Last Working Date</td><td style="padding:5px 0;">${safeLastWorking}</td></tr>
      <tr><td style="padding:5px 0;color:#6B7280;">Effective Ex-Employee</td><td style="padding:5px 0;font-weight:700;">${safeEffectiveEx}</td></tr>`;
  }

  const html = buildBrandedEmailShell({
    headerSubtitle,
    badgeText,
    badgeBg,
    accentBorderColor,
    bodyHtml: `
      <tr>
        <td style="padding:28px;">
          <h2 style="margin:0 0 10px 0;font-size:20px;color:#121214;">${headline}</h2>
          <p style="margin:0 0 18px 0;font-size:14px;line-height:1.6;color:#374151;">${intro}</p>
          <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F8FAFC;border:1px solid #E2E8F0;border-left:4px solid ${accentBorderColor};border-radius:12px;margin-bottom:18px;">
            <tr><td style="padding:16px 18px;">
              <table width="100%" cellpadding="0" cellspacing="0" style="font-size:13px;color:#374151;">
                ${detailsHtml}
              </table>
            </td></tr>
          </table>
          ${extraBlockHtml}
          <p style="margin:0;font-size:13px;color:#6B7280;line-height:1.6;">
            You can view full status updates and timeline details anytime in your HRIS Portal under <strong>Resignation</strong>.
          </p>
        </td>
      </tr>`,
    footerSubnote: "Thank you — HRIS Portal (Droxcare)",
  });

  return deliverBrandedMail({
    to: params.employeeEmail,
    subject,
    text: `Dear ${params.employeeName},\n\n${textSummary}\n\n- HRIS Portal (Droxcare)`,
    html,
    logLabel: `Resignation (${params.stage})`,
  });
}

/**
 * Send 6-digit verification OTP for Danger Zone resignation submission (employee)
 * or resignation acceptance (admin).
 */
export async function sendResignationOtpEmail(params: {
  recipientEmail: string;
  recipientName: string;
  otpCode: string;
  purpose: "employee_submit" | "admin_approve";
  employeeName: string;
  reason: string;
  lastWorkingDate?: string;
  exEmployeeEffectiveDate?: string;
}): Promise<{ success: boolean; sentTo: string; error?: string }> {
  const isAdminApprove = params.purpose === "admin_approve";
  const targetEmail = isAdminApprove
    ? resolveAdminRecipients(params.recipientEmail)
    : params.recipientEmail;

  const safeRecipient = escapeEmailHtml(params.recipientName || (isAdminApprove ? "Admin" : "Employee"));
  const safeEmployee = escapeEmailHtml(params.employeeName);
  const safeReason = escapeEmailHtml(params.reason);
  const safeOtp = escapeEmailHtml(params.otpCode);
  const safeLastDay = escapeEmailHtml(params.lastWorkingDate || "—");
  const safeEffDate = escapeEmailHtml(params.exEmployeeEffectiveDate || "—");

  const headline = isAdminApprove
    ? "Admin Approval Verification Code"
    : "Resignation Submission Verification Code";
  const intro = isAdminApprove
    ? `Hello <strong>${safeRecipient}</strong>, use the 6-digit verification code below to confirm <strong>accepting ${safeEmployee}&apos;s resignation</strong> and scheduling their automatic Ex-Employee offboarding.`
    : `Hello <strong>${safeRecipient}</strong>, use the 6-digit verification code below to confirm submitting your <strong>formal resignation request</strong> from the Employee Portal Danger Zone.`;

  const html = buildBrandedEmailShell({
    headerSubtitle: isAdminApprove ? "Danger Zone • Admin Resignation Approval" : "Danger Zone • Employee Resignation Verification",
    badgeText: "OTP VERIFICATION",
    badgeBg: "#E11D48",
    accentBorderColor: "#E11D48",
    bodyHtml: `
      <tr>
        <td style="padding:28px;">
          <h2 style="margin:0 0 10px 0;font-size:20px;color:#121214;">${headline}</h2>
          <p style="margin:0 0 18px 0;font-size:14px;line-height:1.6;color:#374151;">${intro}</p>
          <div style="background-color:#FFF1F2;border:2px dashed #FB7185;border-radius:16px;padding:20px;text-align:center;margin-bottom:20px;">
            <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:1.4px;color:#BE123C;">One-Time Security Code</div>
            <div style="font-size:32px;font-weight:900;letter-spacing:8px;color:#121214;margin-top:8px;font-family:monospace;">${safeOtp}</div>
            <div style="font-size:11px;color:#9F1239;margin-top:8px;">Valid for 15 minutes • Never share this code</div>
          </div>
          <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F8FAFC;border:1px solid #E2E8F0;border-radius:12px;font-size:13px;color:#374151;">
            <tr><td style="padding:14px 16px;">
              <div><strong>Employee:</strong> ${safeEmployee}</div>
              <div style="margin-top:4px;"><strong>Reason:</strong> ${safeReason}</div>
              ${
                isAdminApprove
                  ? `<div style="margin-top:4px;"><strong>Scheduled Last Day:</strong> ${safeLastDay} &bull; <strong>Auto Ex-Employee:</strong> ${safeEffDate}</div>`
                  : ""
              }
            </td></tr>
          </table>
        </td>
      </tr>`,
    footerSubnote: "High-risk offboarding action protected by HRIS Portal OTP verification.",
  });

  const subject = isAdminApprove
    ? `HRIS Portal — OTP (${params.otpCode}) to Approve ${params.employeeName}'s Resignation`
    : `HRIS Portal — Resignation Verification OTP (${params.otpCode})`;

  const text = isAdminApprove
    ? `Admin Approval Verification OTP: ${params.otpCode}\nEmployee: ${params.employeeName}\nReason: ${params.reason}\nLast Day: ${params.lastWorkingDate || "—"}\nAuto Ex-Employee: ${params.exEmployeeEffectiveDate || "—"}\n\nValid for 15 minutes.`
    : `Resignation Verification OTP: ${params.otpCode}\nEmployee: ${params.employeeName}\nReason: ${params.reason}\n\nValid for 15 minutes.`;

  const res = await deliverBrandedMail({
    to: targetEmail,
    subject,
    text,
    html,
    logLabel: isAdminApprove ? "Resignation admin approval OTP" : "Resignation submit OTP",
  });

  return { ...res, sentTo: targetEmail };
}

export type SalaryAdjustmentKind =
  | "increment"
  | "salary_revision"
  | "deduction"
  | "deduction_removed"
  | "reimbursement";

export interface SalaryAdjustmentEmailParams {
  kind: SalaryAdjustmentKind;
  employeeName: string;
  employeeEmail: string;
  employeeCode?: string;
  designation?: string;
  department?: string;
  monthLabel?: string;
  previousTotal?: number;
  newTotal?: number;
  delta?: number;
  previousComponents?: { basic: number; hra: number; other: number };
  newComponents?: { basic: number; hra: number; other: number };
  adjustmentItems?: { amount: number; reason: string }[];
  activeTotalDeductions?: number;
  reason?: string;
  actorName?: string;
  actorEmail?: string;
  effectiveDate?: string;
}

/**
 * Build subject, HTML, and plain-text payload for salary increment, deduction,
 * or reimbursement notifications triggered from the Admin Portal.
 */
export function buildSalaryAdjustmentEmailPayload(params: SalaryAdjustmentEmailParams): {
  subject: string;
  html: string;
  text: string;
} {
  const safeName = escapeEmailHtml(params.employeeName || "Employee");
  const safeCode = escapeEmailHtml(params.employeeCode || "—");
  const safeDesig = escapeEmailHtml(params.designation || "Employee");
  const safeDept = escapeEmailHtml(params.department || "General");
  const safeActor = escapeEmailHtml(params.actorName || "HR Administration");
  const safeMonth = escapeEmailHtml(params.monthLabel || "");
  const effectiveLabel = escapeEmailHtml(
    params.effectiveDate || new Date().toISOString().slice(0, 10)
  );
  const baseUrl = (process.env.NEXT_PUBLIC_BASE_URL || "https://hrdroxcare.vercel.app").replace(
    /\/$/,
    ""
  );

  const items = Array.isArray(params.adjustmentItems) ? params.adjustmentItems : [];
  const itemsTotal = items.reduce((s, x) => s + Math.round(Number(x.amount) || 0), 0);
  const prevTotal = Math.round(Number(params.previousTotal ?? 0));
  const nextTotal = Math.round(Number(params.newTotal ?? prevTotal));
  const delta = Math.round(Number(params.delta ?? nextTotal - prevTotal));
  const pctLabel =
    prevTotal > 0 ? `${delta >= 0 ? "+" : ""}${((delta / prevTotal) * 100).toFixed(2)}%` : "";

  let headerSubtitle = "Compensation & Payroll Update";
  let badgeText = "SALARY UPDATE";
  let badgeBg = "#FF5800";
  let accentBorderColor = "#FF5800";
  let headline = "Compensation Update Notification";
  let introHtml = "";
  let subject = `HRIS Portal — Payroll Update (${params.employeeName})`;
  let detailRowsHtml = "";
  let textSummary = "";

  if (params.kind === "increment") {
    headerSubtitle = "Compensation Increment Notice";
    badgeText = "INCREMENT APPROVED";
    badgeBg = "#10B981";
    accentBorderColor = "#10B981";
    headline = "Salary Package Increment Confirmation";
    introHtml = `Dear <strong>${safeName}</strong>, we are pleased to inform you that your monthly compensation package in the <strong>Droxcare HRIS Portal</strong> has been revised upward by <strong>+₹${Math.abs(delta).toLocaleString("en-IN")}${pctLabel ? ` (${pctLabel})` : ""}</strong>.`;
    subject = `HRIS Portal — Salary Increment Notice (+₹${Math.abs(delta).toLocaleString("en-IN")}/mo) | ${params.employeeName}`;
    textSummary = [
      `Salary Package Increment Confirmation — ${params.employeeName}`,
      `Previous Monthly CTC: ₹${prevTotal.toLocaleString("en-IN")}`,
      `Revised Monthly CTC: ₹${nextTotal.toLocaleString("en-IN")}`,
      `Increment: +₹${Math.abs(delta).toLocaleString("en-IN")} (${pctLabel || "Updated"})`,
      params.newComponents
        ? `Revised Breakdown: Basic ₹${params.newComponents.basic.toLocaleString("en-IN")} | HRA ₹${params.newComponents.hra.toLocaleString("en-IN")} | Other ₹${params.newComponents.other.toLocaleString("en-IN")}`
        : "",
      `Effective Date: ${params.effectiveDate || new Date().toISOString().slice(0, 10)}`,
      `Updated By: ${params.actorName || "HR Administration"}`,
    ]
      .filter(Boolean)
      .join("\n");

    detailRowsHtml = `
      <tr>
        <td style="padding:7px 0;color:#6B7280;width:190px;">Previous Monthly CTC</td>
        <td style="padding:7px 0;font-weight:600;color:#374151;">₹${prevTotal.toLocaleString("en-IN")}</td>
      </tr>
      <tr>
        <td style="padding:7px 0;color:#6B7280;">Increment Amount</td>
        <td style="padding:7px 0;font-weight:800;color:#047857;">+₹${Math.abs(delta).toLocaleString("en-IN")}${pctLabel ? ` (${escapeEmailHtml(pctLabel)})` : ""}</td>
      </tr>
      <tr>
        <td style="padding:7px 0;color:#6B7280;">Revised Monthly CTC</td>
        <td style="padding:7px 0;font-weight:900;font-size:16px;color:#121214;">₹${nextTotal.toLocaleString("en-IN")}</td>
      </tr>
      ${
        params.newComponents
          ? `<tr>
              <td style="padding:7px 0;color:#6B7280;vertical-align:top;">Revised Structure</td>
              <td style="padding:7px 0;font-size:12.5px;color:#1F2937;">
                Basic: <strong>₹${Math.round(params.newComponents.basic).toLocaleString("en-IN")}</strong> &bull;
                HRA: <strong>₹${Math.round(params.newComponents.hra).toLocaleString("en-IN")}</strong> &bull;
                Other: <strong>₹${Math.round(params.newComponents.other).toLocaleString("en-IN")}</strong>
              </td>
            </tr>`
          : ""
      }`;
  } else if (params.kind === "deduction") {
    const deductAmt = itemsTotal > 0 ? itemsTotal : Math.abs(delta);
    headerSubtitle = "Payroll Deduction Notice";
    badgeText = "DEDUCTION APPLIED";
    badgeBg = "#E11D48";
    accentBorderColor = "#E11D48";
    headline = "Salary Deduction Applied";
    introHtml = `Dear <strong>${safeName}</strong>, a payroll deduction of <strong>₹${deductAmt.toLocaleString("en-IN")}</strong> has been recorded on your compensation profile${safeMonth ? ` for <strong>${safeMonth}</strong>` : ""} by ${safeActor}.`;
    subject = `HRIS Portal — Payroll Deduction Notice (₹${deductAmt.toLocaleString("en-IN")})${params.monthLabel ? ` • ${params.monthLabel}` : ""}`;
    const itemsText = items
      .map((i) => `- ₹${Math.round(Number(i.amount) || 0).toLocaleString("en-IN")}: ${i.reason || "Adjustment"}`)
      .join("\n");
    textSummary = [
      `Payroll Deduction Applied — ${params.employeeName}`,
      params.monthLabel ? `Payslip Month: ${params.monthLabel}` : "",
      itemsText || `Deduction Amount: ₹${deductAmt.toLocaleString("en-IN")} (${params.reason || "Deduction"})`,
      params.activeTotalDeductions !== undefined
        ? `Total Active Monthly Deductions: ₹${Math.round(params.activeTotalDeductions).toLocaleString("en-IN")}`
        : "",
      `Updated By: ${params.actorName || "HR Administration"}`,
    ]
      .filter(Boolean)
      .join("\n");

    const itemRows =
      items.length > 0
        ? items
            .map(
              (i) =>
                `<div style="margin-bottom:4px;"><strong style="color:#BE123C;">-₹${Math.round(Number(i.amount) || 0).toLocaleString("en-IN")}</strong> &mdash; ${escapeEmailHtml(i.reason || "Deduction")}</div>`
            )
            .join("")
        : `<div><strong style="color:#BE123C;">-₹${deductAmt.toLocaleString("en-IN")}</strong> &mdash; ${escapeEmailHtml(params.reason || "Payroll Deduction")}</div>`;

    detailRowsHtml = `
      ${
        safeMonth
          ? `<tr><td style="padding:7px 0;color:#6B7280;width:190px;">Payslip Month</td><td style="padding:7px 0;font-weight:700;color:#121214;">${safeMonth}</td></tr>`
          : ""
      }
      <tr>
        <td style="padding:7px 0;color:#6B7280;width:190px;vertical-align:top;">Deduction Details</td>
        <td style="padding:7px 0;">${itemRows}</td>
      </tr>
      ${
        params.activeTotalDeductions !== undefined
          ? `<tr><td style="padding:7px 0;color:#6B7280;">Active Monthly Deductions</td><td style="padding:7px 0;font-weight:800;color:#BE123C;">₹${Math.round(params.activeTotalDeductions).toLocaleString("en-IN")}</td></tr>`
          : ""
      }`;
  } else if (params.kind === "deduction_removed") {
    const removedAmt = itemsTotal > 0 ? itemsTotal : Math.abs(delta);
    headerSubtitle = "Payroll Deduction Removed";
    badgeText = "DEDUCTION CLEARED";
    badgeBg = "#059669";
    accentBorderColor = "#059669";
    headline = "Payroll Deduction Removed";
    introHtml = `Dear <strong>${safeName}</strong>, a deduction entry of <strong>₹${removedAmt.toLocaleString("en-IN")}</strong> has been removed from your payroll profile by ${safeActor}.`;
    subject = `HRIS Portal — Deduction Removed (₹${removedAmt.toLocaleString("en-IN")}) | ${params.employeeName}`;
    textSummary = `Payroll Deduction Removed — ${params.employeeName}\nRemoved Amount: ₹${removedAmt.toLocaleString("en-IN")}\nRemaining Monthly Deductions: ₹${Math.round(params.activeTotalDeductions ?? 0).toLocaleString("en-IN")}`;
    detailRowsHtml = `
      <tr>
        <td style="padding:7px 0;color:#6B7280;width:190px;">Removed Entry</td>
        <td style="padding:7px 0;font-weight:700;color:#047857;">₹${removedAmt.toLocaleString("en-IN")} ${items[0]?.reason ? `(${escapeEmailHtml(items[0].reason)})` : ""}</td>
      </tr>
      <tr>
        <td style="padding:7px 0;color:#6B7280;">Remaining Deductions</td>
        <td style="padding:7px 0;font-weight:700;color:#121214;">₹${Math.round(params.activeTotalDeductions ?? 0).toLocaleString("en-IN")}</td>
      </tr>`;
  } else if (params.kind === "reimbursement") {
    const reimbAmt = itemsTotal > 0 ? itemsTotal : Math.abs(delta);
    headerSubtitle = "Reimbursement & Allowance Notice";
    badgeText = "REIMBURSEMENT ADDED";
    badgeBg = "#059669";
    accentBorderColor = "#059669";
    headline = "Reimbursement / Allowance Credited";
    introHtml = `Dear <strong>${safeName}</strong>, a reimbursement / addition of <strong>+₹${reimbAmt.toLocaleString("en-IN")}</strong> has been added to your payslip${safeMonth ? ` for <strong>${safeMonth}</strong>` : ""} by ${safeActor}.`;
    subject = `HRIS Portal — Reimbursement Added (+₹${reimbAmt.toLocaleString("en-IN")})${params.monthLabel ? ` • ${params.monthLabel}` : ""}`;
    textSummary = `Reimbursement Added — ${params.employeeName}\nMonth: ${params.monthLabel || "Current"}\nAmount: +₹${reimbAmt.toLocaleString("en-IN")}\nReason: ${items[0]?.reason || params.reason || "Allowance"}`;
    detailRowsHtml = `
      ${
        safeMonth
          ? `<tr><td style="padding:7px 0;color:#6B7280;width:190px;">Payslip Month</td><td style="padding:7px 0;font-weight:700;color:#121214;">${safeMonth}</td></tr>`
          : ""
      }
      <tr>
        <td style="padding:7px 0;color:#6B7280;width:190px;">Reimbursement Amount</td>
        <td style="padding:7px 0;font-weight:800;color:#047857;">+₹${reimbAmt.toLocaleString("en-IN")}</td>
      </tr>
      <tr>
        <td style="padding:7px 0;color:#6B7280;">Reason</td>
        <td style="padding:7px 0;font-weight:600;color:#1F2937;">${escapeEmailHtml(items[0]?.reason || params.reason || "Reimbursement / Incentive")}</td>
      </tr>`;
  } else {
    headerSubtitle = "Compensation Package Revised";
    badgeText = "PACKAGE REVISED";
    badgeBg = "#D97706";
    accentBorderColor = "#D97706";
    headline = "Monthly Salary Package Revised";
    introHtml = `Dear <strong>${safeName}</strong>, your monthly salary structure in the Droxcare HRIS Portal has been updated by ${safeActor}.`;
    subject = `HRIS Portal — Salary Structure Revised (₹${nextTotal.toLocaleString("en-IN")}/mo) | ${params.employeeName}`;
    textSummary = `Salary Structure Revised — ${params.employeeName}\nPrevious Total: ₹${prevTotal.toLocaleString("en-IN")}\nRevised Total: ₹${nextTotal.toLocaleString("en-IN")}\nChange: ₹${delta.toLocaleString("en-IN")}`;
    detailRowsHtml = `
      <tr><td style="padding:7px 0;color:#6B7280;width:190px;">Previous Monthly CTC</td><td style="padding:7px 0;font-weight:600;">₹${prevTotal.toLocaleString("en-IN")}</td></tr>
      <tr><td style="padding:7px 0;color:#6B7280;">Net Change</td><td style="padding:7px 0;font-weight:700;color:#B45309;">${delta >= 0 ? "+" : ""}₹${delta.toLocaleString("en-IN")}</td></tr>
      <tr><td style="padding:7px 0;color:#6B7280;">Revised Monthly CTC</td><td style="padding:7px 0;font-weight:900;color:#121214;">₹${nextTotal.toLocaleString("en-IN")}</td></tr>`;
  }

  const html = buildBrandedEmailShell({
    headerSubtitle,
    badgeText,
    badgeBg,
    accentBorderColor,
    bodyHtml: `
      <tr>
        <td style="padding:28px;">
          <h2 style="margin:0 0 10px 0;font-size:21px;color:#121214;">${headline}</h2>
          <p style="margin:0 0 18px 0;font-size:14px;line-height:1.65;color:#374151;">${introHtml}</p>
          <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F8FAFC;border:1px solid #E2E8F0;border-radius:14px;margin-bottom:20px;">
            <tr>
              <td style="padding:16px 20px;">
                <table width="100%" cellpadding="0" cellspacing="0" style="font-size:13px;color:#1F2937;">
                  <tr>
                    <td style="padding:5px 0;color:#6B7280;width:190px;">Employee</td>
                    <td style="padding:5px 0;font-weight:700;color:#121214;">${safeName} (${safeCode})</td>
                  </tr>
                  <tr>
                    <td style="padding:5px 0;color:#6B7280;">Designation / Dept</td>
                    <td style="padding:5px 0;">${safeDesig} &bull; ${safeDept}</td>
                  </tr>
                  ${detailRowsHtml}
                  <tr>
                    <td style="padding:7px 0;color:#6B7280;">Updated On</td>
                    <td style="padding:7px 0;">${effectiveLabel}</td>
                  </tr>
                  <tr>
                    <td style="padding:7px 0;color:#6B7280;">Processed By</td>
                    <td style="padding:7px 0;font-weight:600;">${safeActor}</td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
          <div style="text-align:center;margin-top:8px;">
            <a href="${baseUrl}/employee" style="display:inline-block;background-color:#121214;color:#FFFFFF;text-decoration:none;font-size:13px;font-weight:700;padding:12px 24px;border-radius:10px;">
              View in Employee HRIS Portal &rarr;
            </a>
          </div>
        </td>
      </tr>`,
    footerSubnote:
      "Confidential HR & Payroll communication from Droxcare HRIS Portal. Contact HR Administration for questions.",
  });

  return {
    subject,
    html,
    text: `${textSummary}\n\nOpen HRIS Portal: ${baseUrl}/employee`,
  };
}

/**
 * Send immediate HRIS email to the employee (and CC HR Admin) whenever an Admin
 * performs a salary increment, deduction, reimbursement, or salary revision.
 */
export async function sendSalaryAdjustmentEmail(
  params: SalaryAdjustmentEmailParams
): Promise<{ success: boolean; sentTo?: string; cc?: string; error?: string }> {
  const { subject, html, text } = buildSalaryAdjustmentEmailPayload(params);
  const rawEmpEmail = String(params.employeeEmail || "").trim().toLowerCase();
  const hasRealEmpEmail = Boolean(rawEmpEmail) && !isPlaceholderEmail(rawEmpEmail);
  const adminRecipients = resolveAdminRecipients(params.actorEmail)
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e && e !== rawEmpEmail);

  const to = hasRealEmpEmail ? rawEmpEmail : adminRecipients.join(", ");
  const cc = hasRealEmpEmail && adminRecipients.length > 0 ? adminRecipients.join(", ") : undefined;

  if (!to) {
    return { success: false, error: "No valid recipient email address found." };
  }

  const res = await deliverBrandedMail({
    to,
    ...(cc ? { cc } : {}),
    subject,
    text,
    html,
    logLabel: `Payroll ${params.kind} (${params.employeeName})`,
  });

  return { ...res, sentTo: to, ...(cc ? { cc } : {}) };
}

export async function sendOfferLetterEmail(params: {
  employeeName: string;
  employeeEmail: string;
  temporaryEmployeeId?: string;
  refNumber?: string;
  officeLocation?: string;
  expiresAt?: string;
  designation?: string;
  department?: string;
  dateOfJoining?: string;
  employmentType?: "employee" | "intern";
  grossSalary: number;
  annualCtc: number;
  verificationCode: string;
  signUrl: string;
  signupUrl?: string;
  verifyUrl: string;
  adminName?: string;
  adminEmail?: string;
  pdfBytes?: Uint8Array;
}): Promise<{ success: boolean; sentTo?: string; error?: string }> {
  const safeName = escapeEmailHtml(params.employeeName);
  const safeTempId = escapeEmailHtml(params.temporaryEmployeeId || "See attached Offer Letter");
  const safeRef = escapeEmailHtml(params.refNumber || params.verificationCode);
  const safeLocation = escapeEmailHtml(params.officeLocation || "Malad West, Mumbai");
  const safeDesig = escapeEmailHtml(params.designation || "Team Member");
  const safeDept = escapeEmailHtml(params.department || "General");
  const safeDoj = escapeEmailHtml(params.dateOfJoining || "As scheduled");
  const safeCode = escapeEmailHtml(params.verificationCode);
  const safeExpiry = params.expiresAt
    ? escapeEmailHtml(params.expiresAt.slice(0, 10))
    : "Within 5 working days";
  const isIntern = params.employmentType === "intern";
  const monthly = Math.round(Number(params.grossSalary) || 0);
  const annual = Math.round(Number(params.annualCtc) || monthly * 12);

  const html = buildBrandedEmailShell({
    headerSubtitle: "NEXGEN CONSUMER ELECTRONIC SERVICES PVT. LTD.",
    badgeText: isIntern ? "INTERNSHIP OFFER" : "OFFER OF EMPLOYMENT",
    badgeBg: "#FF5800",
    accentBorderColor: "#FF5800",
    bodyHtml: `
      <tr>
        <td style="padding:28px;">
          <h2 style="margin:0 0 10px 0;font-size:21px;color:#121214;">Welcome to NEXGEN, ${safeName}!</h2>
          <p style="margin:0 0 16px 0;font-size:14px;line-height:1.65;color:#374151;">
            We are pleased to extend your official <strong>${isIntern ? "Internship Offer Letter" : "Offer of Employment"}</strong> with <strong>NEXGEN CONSUMER ELECTRONIC SERVICES PVT. LTD.</strong> for the position of <strong>${safeDesig}</strong> at our <strong>${safeLocation}</strong> office.
          </p>
          <div style="background-color:#FFF4EE;border:1px solid #FFAC80;border-radius:12px;padding:14px 18px;margin-bottom:16px;">
            <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#B83D00;">Your Temporary Employee ID (Required for Onboarding)</div>
            <div style="font-size:20px;font-weight:900;font-family:monospace;color:#121214;margin-top:4px;">${safeTempId}</div>
            <div style="font-size:12px;color:#7C2D12;margin-top:4px;">
              Important: Please open the <strong>Onboarding Page</strong>, enter your Temporary Employee ID, review Page 1 (Offer Letter) &amp; Page 2 (Company Rules), and submit your signature within <strong>5 working days</strong> (valid until <strong>${safeExpiry}</strong>). Unsigned offers are automatically deleted.
            </div>
          </div>
          <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F8FAFC;border:1px solid #E2E8F0;border-radius:14px;margin-bottom:20px;">
            <tr>
              <td style="padding:16px 20px;">
                <table width="100%" cellpadding="0" cellspacing="0" style="font-size:13px;color:#1F2937;">
                  <tr><td style="padding:5px 0;color:#6B7280;width:185px;">Ref. No.</td><td style="padding:5px 0;font-family:monospace;font-weight:700;">${safeRef}</td></tr>
                  <tr><td style="padding:5px 0;color:#6B7280;">Position</td><td style="padding:5px 0;font-weight:700;color:#121214;">${safeDesig} (${safeDept})</td></tr>
                  <tr><td style="padding:5px 0;color:#6B7280;">Office Location</td><td style="padding:5px 0;font-weight:600;">${safeLocation}</td></tr>
                  <tr><td style="padding:5px 0;color:#6B7280;">Date of Joining</td><td style="padding:5px 0;font-weight:600;">${safeDoj}</td></tr>
                  <tr><td style="padding:5px 0;color:#6B7280;">${isIntern ? "Monthly Stipend" : "Annual CTC"}</td><td style="padding:5px 0;font-weight:800;color:#FF5800;">₹${(isIntern ? monthly : annual).toLocaleString("en-IN")} ${isIntern ? "/month" : "per annum"}</td></tr>
                  <tr><td style="padding:5px 0;color:#6B7280;">Probation Period</td><td style="padding:5px 0;font-weight:600;">Six (6) months from Date of Joining</td></tr>
                </table>
              </td>
            </tr>
          </table>
          <div style="text-align:center;margin:22px 0 14px 0;">
            <a href="${escapeEmailHtml(params.signupUrl || params.signUrl)}" style="display:inline-block;background-color:#FF5800;color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:800;padding:14px 28px;border-radius:12px;">
              Open Onboarding Page &amp; Sign Offer &rarr;
            </a>
          </div>
          <div style="text-align:center;font-size:12px;color:#4B5563;margin-bottom:8px;">
            Direct Sign Link: <a href="${escapeEmailHtml(params.signUrl)}" style="color:#FF5800;font-weight:700;">Open Direct Signing View</a>
          </div>
          <div style="text-align:center;font-size:12px;color:#6B7280;">
            Digital Signature Verification: <a href="${escapeEmailHtml(params.verifyUrl)}" style="color:#121214;font-weight:700;">${safeCode}</a>
          </div>
        </td>
      </tr>`,
    footerSubnote: `Issued by ${escapeEmailHtml(params.adminName || "HR Administration")} • NEXGEN CONSUMER ELECTRONIC SERVICES PVT. LTD.`,
  });

  const rawEmpEmail = String(params.employeeEmail || "").trim().toLowerCase();
  const hasRealEmpEmail = Boolean(rawEmpEmail) && !isPlaceholderEmail(rawEmpEmail);
  const adminCcList = resolveAdminRecipients(params.adminEmail)
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e && e !== rawEmpEmail);

  const to = hasRealEmpEmail ? rawEmpEmail : adminCcList.join(", ");
  const cc = hasRealEmpEmail && adminCcList.length > 0 ? adminCcList.join(", ") : undefined;
  if (!to) return { success: false, error: "No valid recipient email found." };

  const safeSlug = (params.employeeName || "Employee").replace(/[^a-z0-9_-]+/gi, "_");
  const extraAttachments: MailAttachment[] = params.pdfBytes
    ? [
        {
          filename: `Offer_Letter_${safeSlug}.pdf`,
          content: Buffer.from(params.pdfBytes),
          contentType: "application/pdf",
        },
      ]
    : [];

  const res = await deliverBrandedMail({
    to,
    ...(cc ? { cc } : {}),
    subject: `HRIS Portal — Official Offer Letter & Digital Sign-Off | ${params.employeeName}`,
    text: `Congratulations ${params.employeeName}!\n\nYour Offer Letter for ${params.designation || "Team Member"} (${params.department || "General"}) is attached.\nMonthly Gross: ₹${monthly.toLocaleString("en-IN")} | Annual CTC: ₹${annual.toLocaleString("en-IN")}\nVerification Code: ${params.verificationCode}\n\nApprove & Digitally Sign Online: ${params.signUrl}\nVerify Document Seal: ${params.verifyUrl}`,
    html,
    extraAttachments,
    logLabel: `Offer letter (${params.employeeName})`,
  });

  return { ...res, sentTo: to };
}

export interface AttendanceReportEmailFlaggedDay {
  date: string;
  formattedTime: string;
  flag: "late_yellow" | "late_red";
  lateMinutes: number;
}

export async function sendAttendanceReportEmail(params: {
  employeeName: string;
  employeeEmail: string;
  employeeCode?: string;
  designation?: string;
  department?: string;
  monthLabel: string;
  present: number;
  onTimeDays: number;
  lateYellowDays: number;
  lateRedDays: number;
  wfhDays?: number;
  leaves: number;
  absent: number;
  attendanceRate: number;
  punctualityRate: number;
  flaggedDays: AttendanceReportEmailFlaggedDay[];
  pdfBytes?: Uint8Array;
}): Promise<{ success: boolean; sentTo?: string; error?: string }> {
  const rawEmpEmail = String(params.employeeEmail || "").trim().toLowerCase();
  if (!rawEmpEmail || isPlaceholderEmail(rawEmpEmail)) {
    return { success: false, error: "No valid registered email address." };
  }

  const portalLoginUrl = "https://hrdroxcare.vercel.app/login";
  const safeName = escapeEmailHtml(params.employeeName);
  const safeCode = escapeEmailHtml(params.employeeCode || "-");
  const safeMonth = escapeEmailHtml(params.monthLabel);
  const safeRole = escapeEmailHtml(
    [params.designation, params.department].filter(Boolean).join(" • ") || "Staff Member"
  );

  const onTime = Math.max(0, Number(params.onTimeDays) || 0);
  const yellow = Math.max(0, Number(params.lateYellowDays) || 0);
  const red = Math.max(0, Number(params.lateRedDays) || 0);
  const wfh = Math.max(0, Number(params.wfhDays) || 0);
  const leaves = Math.max(0, Number(params.leaves) || 0);
  const absent = Math.max(0, Number(params.absent) || 0);
  const totalBar = onTime + yellow + red + wfh + leaves + absent;

  const pct = (val: number) => (totalBar > 0 ? Math.max(0, Math.round((val / totalBar) * 100)) : 0);

  const barSegments = [
    { val: onTime, color: "#10B981", label: "On Time" },
    { val: yellow, color: "#EAB308", label: ">10:30 AM" },
    { val: red, color: "#EF4444", label: ">11:00 AM" },
    { val: wfh, color: "#3B82F6", label: "WFH" },
    { val: leaves, color: "#8B5CF6", label: "Leave" },
    { val: absent, color: "#E11D48", label: "Absent" },
  ].filter((s) => s.val > 0);

  const barCellsHtml =
    barSegments.length > 0
      ? barSegments
          .map(
            (s) =>
              `<td style="width:${pct(s.val)}%;background-color:${s.color};height:16px;font-size:0;line-height:0;">&nbsp;</td>`
          )
          .join("")
      : `<td style="width:100%;background-color:#E2E8F0;height:16px;font-size:0;line-height:0;">&nbsp;</td>`;

  const legendHtml = [
    { val: onTime, color: "#10B981", label: "On Time" },
    { val: yellow, color: "#EAB308", label: "After 10:30" },
    { val: red, color: "#EF4444", label: "After 11:00" },
    { val: wfh, color: "#3B82F6", label: "WFH" },
    { val: leaves, color: "#8B5CF6", label: "Leave" },
    { val: absent, color: "#E11D48", label: "Absent" },
  ]
    .map(
      (s) =>
        `<span style="display:inline-block;margin:0 12px 6px 0;font-size:11px;color:#374151;white-space:nowrap;"><span style="display:inline-block;width:9px;height:9px;border-radius:3px;background-color:${s.color};margin-right:5px;vertical-align:middle;"></span><strong>${s.label}:</strong> ${s.val} (${pct(s.val)}%)</span>`
    )
    .join("");

  const flaggedRowsHtml =
    params.flaggedDays.length > 0
      ? params.flaggedDays
          .slice(0, 20)
          .map((d) => {
            const isRed = d.flag === "late_red";
            const rowBg = isRed ? "#FEF2F2" : "#FEFCE8";
            const badgeBg = isRed ? "#EF4444" : "#EAB308";
            const badgeTxt = isRed ? "#FFFFFF" : "#121214";
            const badgeLabel = isRed ? "RED • AFTER 11:00 AM" : "YELLOW • AFTER 10:30 AM";
            const delayTxt =
              d.lateMinutes >= 60
                ? `+${Math.floor(d.lateMinutes / 60)}h ${d.lateMinutes % 60}m`
                : `+${d.lateMinutes}m`;
            return `
              <tr style="background-color:${rowBg};">
                <td style="padding:8px 10px;border-bottom:1px solid #E5E7EB;font-weight:700;color:#111827;font-size:12px;">${escapeEmailHtml(d.date)}</td>
                <td style="padding:8px 10px;border-bottom:1px solid #E5E7EB;font-family:monospace;font-weight:700;color:${isRed ? "#991B1B" : "#854D0E"};font-size:12px;">${escapeEmailHtml(d.formattedTime)}</td>
                <td style="padding:8px 10px;border-bottom:1px solid #E5E7EB;font-size:11px;">
                  <span style="display:inline-block;padding:2px 8px;border-radius:999px;background-color:${badgeBg};color:${badgeTxt};font-weight:800;font-size:10px;">${badgeLabel}</span>
                </td>
                <td style="padding:8px 10px;border-bottom:1px solid #E5E7EB;text-align:right;font-weight:700;color:${isRed ? "#991B1B" : "#854D0E"};font-size:12px;">${delayTxt}</td>
              </tr>`;
          })
          .join("")
      : "";

  const flaggedSectionHtml =
    params.flaggedDays.length > 0
      ? `
        <div style="margin-top:20px;">
          <div style="font-size:12px;font-weight:800;text-transform:uppercase;letter-spacing:0.4px;color:#121214;margin-bottom:8px;">
            Late Arrival Flags (${params.flaggedDays.length} day${params.flaggedDays.length > 1 ? "s" : ""})
          </div>
          <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:10px;overflow:hidden;border-collapse:collapse;">
            <thead>
              <tr style="background-color:#121214;color:#FFFFFF;font-size:11px;text-transform:uppercase;">
                <th align="left" style="padding:8px 10px;">Date</th>
                <th align="left" style="padding:8px 10px;">Punch-In</th>
                <th align="left" style="padding:8px 10px;">Flag</th>
                <th align="right" style="padding:8px 10px;">Delay</th>
              </tr>
            </thead>
            <tbody>${flaggedRowsHtml}</tbody>
          </table>
          ${
            params.flaggedDays.length > 20
              ? `<div style="font-size:11px;color:#6B7280;margin-top:6px;">Showing first 20 late days — view the attached PDF for the full daily attendance log.</div>`
              : ""
          }
        </div>`
      : `
        <div style="margin-top:18px;background-color:#ECFDF5;border:1px solid #A7F3D0;border-radius:12px;padding:12px 16px;font-size:12.5px;color:#065F46;font-weight:600;">
          ✓ Great punctuality! No late arrivals after 10:30 AM recorded for ${safeMonth}.
        </div>`;

  const badgeText = red > 0 ? "LATE FLAG ALERT" : yellow > 0 ? "ATTENDANCE NOTICE" : "ATTENDANCE REPORT";
  const badgeBg = red > 0 ? "#EF4444" : yellow > 0 ? "#EAB308" : "#10B981";

  const html = buildBrandedEmailShell({
    headerSubtitle: `Monthly Attendance Report • ${safeMonth}`,
    badgeText,
    badgeBg,
    accentBorderColor: "#FF5800",
    bodyHtml: `
      <tr>
        <td style="padding:26px 28px;">
          <h2 style="margin:0 0 6px 0;font-size:20px;color:#121214;">Hello ${safeName},</h2>
          <p style="margin:0 0 16px 0;font-size:13.5px;line-height:1.6;color:#374151;">
            Your official attendance sheet for <strong>${safeMonth}</strong> has been uploaded and processed.
            ${safeRole} &bull; Emp Code: <strong style="font-family:monospace;">${safeCode}</strong>.
          </p>

          <!-- KPI Cards -->
          <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:18px;border-collapse:separate;border-spacing:6px 0;">
            <tr>
              <td width="16.6%" align="center" style="background:#ECFDF5;border:1px solid #A7F3D0;border-radius:10px;padding:10px 4px;">
                <div style="font-size:9px;font-weight:800;color:#065F46;text-transform:uppercase;">Present</div>
                <div style="font-size:18px;font-weight:900;color:#065F46;margin-top:2px;">${params.present}</div>
              </td>
              <td width="16.6%" align="center" style="background:#F0FDF4;border:1px solid #BBF7D0;border-radius:10px;padding:10px 4px;">
                <div style="font-size:9px;font-weight:800;color:#166534;text-transform:uppercase;">On Time</div>
                <div style="font-size:18px;font-weight:900;color:#166534;margin-top:2px;">${onTime}</div>
              </td>
              <td width="16.6%" align="center" style="background:#FEFCE8;border:1px solid #FDE047;border-radius:10px;padding:10px 4px;">
                <div style="font-size:9px;font-weight:800;color:#854D0E;text-transform:uppercase;">&gt;10:30</div>
                <div style="font-size:18px;font-weight:900;color:#854D0E;margin-top:2px;">${yellow}</div>
              </td>
              <td width="16.6%" align="center" style="background:#FEF2F2;border:1px solid #FECACA;border-radius:10px;padding:10px 4px;">
                <div style="font-size:9px;font-weight:800;color:#991B1B;text-transform:uppercase;">&gt;11:00</div>
                <div style="font-size:18px;font-weight:900;color:#991B1B;margin-top:2px;">${red}</div>
              </td>
              <td width="16.6%" align="center" style="background:#F5F3FF;border:1px solid #DDD6FE;border-radius:10px;padding:10px 4px;">
                <div style="font-size:9px;font-weight:800;color:#5B21B6;text-transform:uppercase;">Leaves</div>
                <div style="font-size:18px;font-weight:900;color:#5B21B6;margin-top:2px;">${leaves}</div>
              </td>
              <td width="16.6%" align="center" style="background:#FFF1F2;border:1px solid #FECDD3;border-radius:10px;padding:10px 4px;">
                <div style="font-size:9px;font-weight:800;color:#BE123C;text-transform:uppercase;">Absent</div>
                <div style="font-size:18px;font-weight:900;color:#BE123C;margin-top:2px;">${absent}</div>
              </td>
            </tr>
          </table>

          <!-- Color-Coded Visual Attendance Bar -->
          <div style="background:#F8FAFC;border:1px solid #E2E8F0;border-radius:12px;padding:14px 16px;">
            <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:8px;">
              <tr>
                <td style="font-size:11px;font-weight:800;text-transform:uppercase;color:#121214;">Attendance Distribution Bar</td>
                <td align="right" style="font-size:11px;font-weight:700;color:#FF5800;">Attendance: ${params.attendanceRate}% &bull; Punctuality: ${params.punctualityRate}%</td>
              </tr>
            </table>
            <table width="100%" cellpadding="0" cellspacing="0" style="border-radius:8px;overflow:hidden;border-collapse:collapse;">
              <tr>${barCellsHtml}</tr>
            </table>
            <div style="margin-top:10px;line-height:1.5;">${legendHtml}</div>
          </div>

          ${flaggedSectionHtml}

          <!-- Portal Login CTA -->
          <div style="text-align:center;margin-top:24px;">
            <a href="${portalLoginUrl}" style="display:inline-block;background-color:#FF5800;color:#FFFFFF;text-decoration:none;font-size:13.5px;font-weight:800;padding:13px 28px;border-radius:12px;">
              Open Droxcare — HR Management Portal &rarr;
            </a>
            <div style="font-size:11px;color:#6B7280;margin-top:8px;">
              Portal Link: <a href="${portalLoginUrl}" style="color:#FF5800;font-weight:600;text-decoration:none;">${portalLoginUrl}</a>
            </div>
          </div>
        </td>
      </tr>`,
    footerSubnote: `Detailed daily attendance report PDF attached • ${portalLoginUrl}`,
  });

  const safeSlug = (params.employeeName || "Employee").replace(/[^a-z0-9_-]+/gi, "_");
  const safeMonthSlug = (params.monthLabel || "Month").replace(/[^a-z0-9_-]+/gi, "_");
  const extraAttachments: MailAttachment[] = params.pdfBytes
    ? [
        {
          filename: `Attendance_Report_${safeSlug}_${safeMonthSlug}.pdf`,
          content: Buffer.from(params.pdfBytes),
          contentType: "application/pdf",
        },
      ]
    : [];

  const textSummary = [
    `Droxcare — HR Management Portal | Attendance Report (${params.monthLabel})`,
    `Employee: ${params.employeeName} (${params.employeeCode || "-"})`,
    `Present: ${params.present} | On Time: ${onTime} | Late (>10:30 Yellow): ${yellow} | Very Late (>11:00 Red): ${red} | Leaves: ${leaves} | Absent: ${absent}`,
    `Attendance: ${params.attendanceRate}% | Punctuality: ${params.punctualityRate}%`,
    params.flaggedDays.length > 0
      ? `\nFlagged Late Arrivals:\n${params.flaggedDays.map((d) => `- ${d.date}: ${d.formattedTime} (${d.flag === "late_red" ? "RED >11:00" : "YELLOW >10:30"}, +${d.lateMinutes}m)`).join("\n")}`
      : "\nNo late arrivals after 10:30 AM recorded.",
    `\nLogin to view full details: ${portalLoginUrl}`,
  ].join("\n");

  const res = await deliverBrandedMail({
    to: rawEmpEmail,
    subject: `HRIS Portal — Attendance Report (${params.monthLabel})${red > 0 ? ` [${red} Red Flag]` : yellow > 0 ? ` [${yellow} Late Flag]` : ""}`,
    text: textSummary,
    html,
    extraAttachments,
    logLabel: `Attendance report (${params.employeeName} - ${params.monthLabel})`,
  });

  return { ...res, sentTo: rawEmpEmail };
}

export interface AttendanceReportEmailFlaggedDay {
  date: string;
  formattedTime: string;
  flag: "late_yellow" | "late_red";
  lateMinutes: number;
}

export async function sendAttendanceReportEmail(params: {
  employeeName: string;
  employeeEmail: string;
  employeeCode?: string;
  designation?: string;
  department?: string;
  monthLabel: string;
  present: number;
  onTimeDays: number;
  lateYellowDays: number;
  lateRedDays: number;
  wfhDays?: number;
  leaves: number;
  absent: number;
  attendanceRate: number;
  punctualityRate: number;
  flaggedDays: AttendanceReportEmailFlaggedDay[];
  pdfBytes?: Uint8Array;
}): Promise<{ success: boolean; sentTo?: string; error?: string }> {
  const rawEmpEmail = String(params.employeeEmail || "").trim().toLowerCase();
  if (!rawEmpEmail || isPlaceholderEmail(rawEmpEmail)) {
    return { success: false, error: "No valid registered email address." };
  }

  const portalLoginUrl = "https://hrdroxcare.vercel.app/login";
  const safeName = escapeEmailHtml(params.employeeName);
  const safeCode = escapeEmailHtml(params.employeeCode || "-");
  const safeMonth = escapeEmailHtml(params.monthLabel);
  const safeRole = escapeEmailHtml(
    [params.designation, params.department].filter(Boolean).join(" • ") || "Staff Member"
  );

  const onTime = Math.max(0, Number(params.onTimeDays) || 0);
  const yellow = Math.max(0, Number(params.lateYellowDays) || 0);
  const red = Math.max(0, Number(params.lateRedDays) || 0);
  const wfh = Math.max(0, Number(params.wfhDays) || 0);
  const leaves = Math.max(0, Number(params.leaves) || 0);
  const absent = Math.max(0, Number(params.absent) || 0);
  const totalBar = onTime + yellow + red + wfh + leaves + absent;

  const pct = (val: number) => (totalBar > 0 ? Math.max(0, Math.round((val / totalBar) * 100)) : 0);

  const barSegments = [
    { val: onTime, color: "#10B981", label: "On Time" },
    { val: yellow, color: "#EAB308", label: ">10:30 AM" },
    { val: red, color: "#EF4444", label: ">11:00 AM" },
    { val: wfh, color: "#3B82F6", label: "WFH" },
    { val: leaves, color: "#8B5CF6", label: "Leave" },
    { val: absent, color: "#E11D48", label: "Absent" },
  ].filter((s) => s.val > 0);

  const barCellsHtml =
    barSegments.length > 0
      ? barSegments
          .map(
            (s) =>
              `<td style="width:${pct(s.val)}%;background-color:${s.color};height:16px;font-size:0;line-height:0;">&nbsp;</td>`
          )
          .join("")
      : `<td style="width:100%;background-color:#E2E8F0;height:16px;font-size:0;line-height:0;">&nbsp;</td>`;

  const legendHtml = [
    { val: onTime, color: "#10B981", label: "On Time" },
    { val: yellow, color: "#EAB308", label: "After 10:30" },
    { val: red, color: "#EF4444", label: "After 11:00" },
    { val: wfh, color: "#3B82F6", label: "WFH" },
    { val: leaves, color: "#8B5CF6", label: "Leave" },
    { val: absent, color: "#E11D48", label: "Absent" },
  ]
    .map(
      (s) =>
        `<span style="display:inline-block;margin:0 12px 6px 0;font-size:11px;color:#374151;white-space:nowrap;"><span style="display:inline-block;width:9px;height:9px;border-radius:3px;background-color:${s.color};margin-right:5px;vertical-align:middle;"></span><strong>${s.label}:</strong> ${s.val} (${pct(s.val)}%)</span>`
    )
    .join("");

  const flaggedRowsHtml =
    params.flaggedDays.length > 0
      ? params.flaggedDays
          .slice(0, 20)
          .map((d) => {
            const isRed = d.flag === "late_red";
            const rowBg = isRed ? "#FEF2F2" : "#FEFCE8";
            const badgeBg = isRed ? "#EF4444" : "#EAB308";
            const badgeTxt = isRed ? "#FFFFFF" : "#121214";
            const badgeLabel = isRed ? "RED • AFTER 11:00 AM" : "YELLOW • AFTER 10:30 AM";
            const delayTxt =
              d.lateMinutes >= 60
                ? `+${Math.floor(d.lateMinutes / 60)}h ${d.lateMinutes % 60}m`
                : `+${d.lateMinutes}m`;
            return `
              <tr style="background-color:${rowBg};">
                <td style="padding:8px 10px;border-bottom:1px solid #E5E7EB;font-weight:700;color:#111827;font-size:12px;">${escapeEmailHtml(d.date)}</td>
                <td style="padding:8px 10px;border-bottom:1px solid #E5E7EB;font-family:monospace;font-weight:700;color:${isRed ? "#991B1B" : "#854D0E"};font-size:12px;">${escapeEmailHtml(d.formattedTime)}</td>
                <td style="padding:8px 10px;border-bottom:1px solid #E5E7EB;font-size:11px;">
                  <span style="display:inline-block;padding:2px 8px;border-radius:999px;background-color:${badgeBg};color:${badgeTxt};font-weight:800;font-size:10px;">${badgeLabel}</span>
                </td>
                <td style="padding:8px 10px;border-bottom:1px solid #E5E7EB;text-align:right;font-weight:700;color:${isRed ? "#991B1B" : "#854D0E"};font-size:12px;">${delayTxt}</td>
              </tr>`;
          })
          .join("")
      : "";

  const flaggedSectionHtml =
    params.flaggedDays.length > 0
      ? `
        <div style="margin-top:20px;">
          <div style="font-size:12px;font-weight:800;text-transform:uppercase;letter-spacing:0.4px;color:#121214;margin-bottom:8px;">
            Late Arrival Flags (${params.flaggedDays.length} day${params.flaggedDays.length > 1 ? "s" : ""})
          </div>
          <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:10px;overflow:hidden;border-collapse:collapse;">
            <thead>
              <tr style="background-color:#121214;color:#FFFFFF;font-size:11px;text-transform:uppercase;">
                <th align="left" style="padding:8px 10px;">Date</th>
                <th align="left" style="padding:8px 10px;">Punch-In</th>
                <th align="left" style="padding:8px 10px;">Flag</th>
                <th align="right" style="padding:8px 10px;">Delay</th>
              </tr>
            </thead>
            <tbody>${flaggedRowsHtml}</tbody>
          </table>
          ${
            params.flaggedDays.length > 20
              ? `<div style="font-size:11px;color:#6B7280;margin-top:6px;">Showing first 20 late days — view the attached PDF for the full daily attendance log.</div>`
              : ""
          }
        </div>`
      : `
        <div style="margin-top:18px;background-color:#ECFDF5;border:1px solid #A7F3D0;border-radius:12px;padding:12px 16px;font-size:12.5px;color:#065F46;font-weight:600;">
          ✓ Great punctuality! No late arrivals after 10:30 AM recorded for ${safeMonth}.
        </div>`;

  const badgeText = red > 0 ? "LATE FLAG ALERT" : yellow > 0 ? "ATTENDANCE NOTICE" : "ATTENDANCE REPORT";
  const badgeBg = red > 0 ? "#EF4444" : yellow > 0 ? "#EAB308" : "#10B981";

  const html = buildBrandedEmailShell({
    headerSubtitle: `Monthly Attendance Report • ${safeMonth}`,
    badgeText,
    badgeBg,
    accentBorderColor: "#FF5800",
    bodyHtml: `
      <tr>
        <td style="padding:26px 28px;">
          <h2 style="margin:0 0 6px 0;font-size:20px;color:#121214;">Hello ${safeName},</h2>
          <p style="margin:0 0 16px 0;font-size:13.5px;line-height:1.6;color:#374151;">
            Your official attendance sheet for <strong>${safeMonth}</strong> has been uploaded and processed.
            ${safeRole} &bull; Emp Code: <strong style="font-family:monospace;">${safeCode}</strong>.
          </p>

          <!-- KPI Cards -->
          <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:18px;border-collapse:separate;border-spacing:6px 0;">
            <tr>
              <td width="16.6%" align="center" style="background:#ECFDF5;border:1px solid #A7F3D0;border-radius:10px;padding:10px 4px;">
                <div style="font-size:9px;font-weight:800;color:#065F46;text-transform:uppercase;">Present</div>
                <div style="font-size:18px;font-weight:900;color:#065F46;margin-top:2px;">${params.present}</div>
              </td>
              <td width="16.6%" align="center" style="background:#F0FDF4;border:1px solid #BBF7D0;border-radius:10px;padding:10px 4px;">
                <div style="font-size:9px;font-weight:800;color:#166534;text-transform:uppercase;">On Time</div>
                <div style="font-size:18px;font-weight:900;color:#166534;margin-top:2px;">${onTime}</div>
              </td>
              <td width="16.6%" align="center" style="background:#FEFCE8;border:1px solid #FDE047;border-radius:10px;padding:10px 4px;">
                <div style="font-size:9px;font-weight:800;color:#854D0E;text-transform:uppercase;">&gt;10:30</div>
                <div style="font-size:18px;font-weight:900;color:#854D0E;margin-top:2px;">${yellow}</div>
              </td>
              <td width="16.6%" align="center" style="background:#FEF2F2;border:1px solid #FECACA;border-radius:10px;padding:10px 4px;">
                <div style="font-size:9px;font-weight:800;color:#991B1B;text-transform:uppercase;">&gt;11:00</div>
                <div style="font-size:18px;font-weight:900;color:#991B1B;margin-top:2px;">${red}</div>
              </td>
              <td width="16.6%" align="center" style="background:#F5F3FF;border:1px solid #DDD6FE;border-radius:10px;padding:10px 4px;">
                <div style="font-size:9px;font-weight:800;color:#5B21B6;text-transform:uppercase;">Leaves</div>
                <div style="font-size:18px;font-weight:900;color:#5B21B6;margin-top:2px;">${leaves}</div>
              </td>
              <td width="16.6%" align="center" style="background:#FFF1F2;border:1px solid #FECDD3;border-radius:10px;padding:10px 4px;">
                <div style="font-size:9px;font-weight:800;color:#BE123C;text-transform:uppercase;">Absent</div>
                <div style="font-size:18px;font-weight:900;color:#BE123C;margin-top:2px;">${absent}</div>
              </td>
            </tr>
          </table>

          <!-- Color-Coded Visual Attendance Bar -->
          <div style="background:#F8FAFC;border:1px solid #E2E8F0;border-radius:12px;padding:14px 16px;">
            <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:8px;">
              <tr>
                <td style="font-size:11px;font-weight:800;text-transform:uppercase;color:#121214;">Attendance Distribution Bar</td>
                <td align="right" style="font-size:11px;font-weight:700;color:#FF5800;">Attendance: ${params.attendanceRate}% &bull; Punctuality: ${params.punctualityRate}%</td>
              </tr>
            </table>
            <table width="100%" cellpadding="0" cellspacing="0" style="border-radius:8px;overflow:hidden;border-collapse:collapse;">
              <tr>${barCellsHtml}</tr>
            </table>
            <div style="margin-top:10px;line-height:1.5;">${legendHtml}</div>
          </div>

          ${flaggedSectionHtml}

          <!-- Portal Login CTA -->
          <div style="text-align:center;margin-top:24px;">
            <a href="${portalLoginUrl}" style="display:inline-block;background-color:#FF5800;color:#FFFFFF;text-decoration:none;font-size:13.5px;font-weight:800;padding:13px 28px;border-radius:12px;">
              Open Droxcare — HR Management Portal &rarr;
            </a>
            <div style="font-size:11px;color:#6B7280;margin-top:8px;">
              Portal Link: <a href="${portalLoginUrl}" style="color:#FF5800;font-weight:600;text-decoration:none;">${portalLoginUrl}</a>
            </div>
          </div>
        </td>
      </tr>`,
    footerSubnote: `Detailed daily attendance report PDF attached • ${portalLoginUrl}`,
  });

  const safeSlug = (params.employeeName || "Employee").replace(/[^a-z0-9_-]+/gi, "_");
  const safeMonthSlug = (params.monthLabel || "Month").replace(/[^a-z0-9_-]+/gi, "_");
  const extraAttachments: MailAttachment[] = params.pdfBytes
    ? [
        {
          filename: `Attendance_Report_${safeSlug}_${safeMonthSlug}.pdf`,
          content: Buffer.from(params.pdfBytes),
          contentType: "application/pdf",
        },
      ]
    : [];

  const textSummary = [
    `Droxcare — HR Management Portal | Attendance Report (${params.monthLabel})`,
    `Employee: ${params.employeeName} (${params.employeeCode || "-"})`,
    `Present: ${params.present} | On Time: ${onTime} | Late (>10:30 Yellow): ${yellow} | Very Late (>11:00 Red): ${red} | Leaves: ${leaves} | Absent: ${absent}`,
    `Attendance: ${params.attendanceRate}% | Punctuality: ${params.punctualityRate}%`,
    params.flaggedDays.length > 0
      ? `\nFlagged Late Arrivals:\n${params.flaggedDays.map((d) => `- ${d.date}: ${d.formattedTime} (${d.flag === "late_red" ? "RED >11:00" : "YELLOW >10:30"}, +${d.lateMinutes}m)`).join("\n")}`
      : "\nNo late arrivals after 10:30 AM recorded.",
    `\nLogin to view full details: ${portalLoginUrl}`,
  ].join("\n");

  const res = await deliverBrandedMail({
    to: rawEmpEmail,
    subject: `HRIS Portal — Attendance Report (${params.monthLabel})${red > 0 ? ` [${red} Red Flag]` : yellow > 0 ? ` [${yellow} Late Flag]` : ""}`,
    text: textSummary,
    html,
    extraAttachments,
    logLabel: `Attendance report (${params.employeeName} - ${params.monthLabel})`,
  });

  return { ...res, sentTo: rawEmpEmail };
}

export async function sendSignedOfferConfirmationEmail(params: {
  employeeName: string;
  employeeEmail: string;
  designation?: string;
  signedAt: string;
  verificationCode: string;
  verifyUrl: string;
  adminEmail?: string;
  pdfBytes?: Uint8Array;
}): Promise<{ success: boolean; error?: string }> {
  const safeName = escapeEmailHtml(params.employeeName);
  const safeCode = escapeEmailHtml(params.verificationCode);
  const safeSigned = escapeEmailHtml(params.signedAt.slice(0, 19).replace("T", " "));

  const html = buildBrandedEmailShell({
    headerSubtitle: "Signed Offer Confirmation",
    badgeText: "OFFER SIGNED",
    badgeBg: "#10B981",
    accentBorderColor: "#10B981",
    bodyHtml: `
      <tr>
        <td style="padding:28px;">
          <h2 style="margin:0 0 10px 0;font-size:21px;color:#121214;">Offer Letter Approved &amp; Digitally Signed</h2>
          <p style="margin:0 0 16px 0;font-size:14px;line-height:1.65;color:#374151;">
            <strong>${safeName}</strong> has reviewed, approved, and digitally signed the Offer Letter for <strong>${escapeEmailHtml(params.designation || "Team Member")}</strong>. The dual-signed Offer Letter PDF is attached for your records.
          </p>
          <div style="background:#ECFDF5;border:1px solid #A7F3D0;border-radius:12px;padding:14px 18px;font-size:13px;color:#065F46;">
            <div><strong>Signed Timestamp:</strong> ${safeSigned}</div>
            <div style="margin-top:4px;"><strong>Verification Seal:</strong> <a href="${escapeEmailHtml(params.verifyUrl)}" style="color:#065F46;font-weight:700;">${safeCode}</a></div>
          </div>
        </td>
      </tr>`,
    footerSubnote: "Dual-signed digital employment record • Droxcare HRIS Portal",
  });

  const rawEmpEmail = String(params.employeeEmail || "").trim().toLowerCase();
  const hasRealEmpEmail = Boolean(rawEmpEmail) && !isPlaceholderEmail(rawEmpEmail);
  const adminCc = resolveAdminRecipients(params.adminEmail)
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e && e !== rawEmpEmail);

  const to = hasRealEmpEmail ? rawEmpEmail : adminCc.join(", ");
  const cc = hasRealEmpEmail && adminCc.length > 0 ? adminCc.join(", ") : undefined;
  if (!to) return { success: false, error: "No valid recipient email." };

  const safeSlug = (params.employeeName || "Employee").replace(/[^a-z0-9_-]+/gi, "_");
  const extraAttachments: MailAttachment[] = params.pdfBytes
    ? [
        {
          filename: `Signed_Offer_Letter_${safeSlug}.pdf`,
          content: Buffer.from(params.pdfBytes),
          contentType: "application/pdf",
        },
      ]
    : [];

  return deliverBrandedMail({
    to,
    ...(cc ? { cc } : {}),
    subject: `HRIS Portal — Signed Offer Letter Confirmed (${params.employeeName})`,
    text: `${params.employeeName} approved and digitally signed their Offer Letter.\nSigned At: ${params.signedAt}\nVerification Code: ${params.verificationCode}\nVerify: ${params.verifyUrl}`,
    html,
    extraAttachments,
    logLabel: `Signed offer confirmation (${params.employeeName})`,
  });
}

export async function sendOnboardingCredentialsEmail(params: {
  employeeName: string;
  employeeEmail: string;
  password: string;
  loginUrl: string;
  verificationCode: string;
  employmentType?: "employee" | "intern";
}): Promise<{ success: boolean; error?: string }> {
  const safeName = escapeEmailHtml(params.employeeName);
  const safeEmail = escapeEmailHtml(params.employeeEmail);
  const safePassword = escapeEmailHtml(params.password);
  const safeLoginUrl = escapeEmailHtml(params.loginUrl);
  const safeCode = escapeEmailHtml(params.verificationCode);
  const isIntern = params.employmentType === "intern";

  const to = String(params.employeeEmail || "").trim().toLowerCase();
  if (!to || isPlaceholderEmail(to)) {
    return { success: false, error: "Employee email is missing or placeholder." };
  }

  const html = buildBrandedEmailShell({
    headerSubtitle: isIntern ? "Internship Portal Login Credentials" : "Employee Portal Login Credentials",
    badgeText: "PORTAL ACTIVATED",
    badgeBg: "#121214",
    accentBorderColor: "#FF5800",
    bodyHtml: `
      <tr>
        <td style="padding:28px;">
          <h2 style="margin:0 0 10px 0;font-size:21px;color:#121214;">Welcome Aboard, ${safeName}!</h2>
          <p style="margin:0 0 18px 0;font-size:14px;line-height:1.65;color:#374151;">
            Thank you for signing your ${isIntern ? "Internship Offer Letter" : "Offer Letter"} (Seal: <strong>${safeCode}</strong>). Your Droxcare HRIS Portal account is now active. Use the credentials below to sign in:
          </p>
          <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#FFF4EE;border:1px solid #FFAC80;border-radius:14px;margin-bottom:20px;">
            <tr>
              <td style="padding:18px 20px;">
                <table width="100%" cellpadding="0" cellspacing="0" style="font-size:13px;color:#121214;">
                  <tr><td style="padding:5px 0;color:#6B7280;width:150px;">Portal Email ID</td><td style="padding:5px 0;font-family:monospace;font-weight:700;">${safeEmail}</td></tr>
                  <tr><td style="padding:5px 0;color:#6B7280;">Password</td><td style="padding:5px 0;font-family:monospace;font-weight:800;font-size:15px;color:#B83D00;">${safePassword}</td></tr>
                </table>
              </td>
            </tr>
          </table>
          <div style="text-align:center;margin:20px 0 12px 0;">
            <a href="${safeLoginUrl}" style="display:inline-block;background-color:#FF5800;color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:800;padding:13px 28px;border-radius:12px;">
              Sign In to HRIS Portal &rarr;
            </a>
          </div>
          <p style="margin:12px 0 0 0;font-size:12px;color:#6B7280;text-align:center;">
            For security, you can change this password anytime under <strong>Profile Settings</strong> after signing in.
          </p>
        </td>
      </tr>`,
    footerSubnote: "Confidential login credentials • Sent strictly to employee inbox",
  });

  return deliverBrandedMail({
    to,
    subject: `HRIS Portal — Your Login Email & Password | ${params.employeeName}`,
    text: `Welcome to Droxcare, ${params.employeeName}!\n\nYour Offer Letter (${params.verificationCode}) is signed and your account is active.\nLogin URL: ${params.loginUrl}\nEmail ID: ${params.employeeEmail}\nPassword: ${params.password}\n\nPlease change your password in Profile Settings after logging in.`,
    html,
    logLabel: `Onboarding login credentials (${params.employeeName})`,
  });
}

export async function sendWarningLetterEmail(params: {
  employeeName: string;
  employeeEmail: string;
  warningLevel: string;
  subject: string;
  incidentDate: string;
  reason: string;
  correctiveAction?: string;
  deadlineDate?: string;
  verificationCode: string;
  verifyUrl: string;
  issuedBy?: string;
  issuerEmail?: string;
  pdfBytes?: Uint8Array;
}): Promise<{ success: boolean; sentTo?: string; error?: string }> {
  const safeName = escapeEmailHtml(params.employeeName);
  const safeLevel = escapeEmailHtml(params.warningLevel);
  const safeSubj = escapeEmailHtml(params.subject);
  const safeReason = escapeEmailHtml(params.reason).replace(/\n/g, "<br/>");
  const safeAction = escapeEmailHtml(params.correctiveAction || "").replace(/\n/g, "<br/>");
  const safeCode = escapeEmailHtml(params.verificationCode);
  const baseUrl = (process.env.NEXT_PUBLIC_BASE_URL || "https://hrdroxcare.vercel.app").replace(
    /\/$/,
    ""
  );

  const html = buildBrandedEmailShell({
    headerSubtitle: "Formal Disciplinary Notice",
    badgeText: params.warningLevel.toUpperCase(),
    badgeBg: "#E11D48",
    accentBorderColor: "#E11D48",
    bodyHtml: `
      <tr>
        <td style="padding:28px;">
          <h2 style="margin:0 0 10px 0;font-size:20px;color:#121214;">${safeLevel}: ${safeSubj}</h2>
          <p style="margin:0 0 16px 0;font-size:14px;line-height:1.6;color:#374151;">
            Dear <strong>${safeName}</strong>, please find attached an official <strong>${safeLevel}</strong> issued in the Droxcare HRIS Portal by <strong>${escapeEmailHtml(params.issuedBy || "HR Administration")}</strong>.
          </p>
          <table width="100%" cellpadding="0" cellspacing="0" style="background:#FFF1F2;border:1px solid #FECDD3;border-radius:14px;margin-bottom:18px;">
            <tr>
              <td style="padding:16px 20px;font-size:13px;color:#1F2937;">
                <div><strong>Incident Date:</strong> ${escapeEmailHtml(params.incidentDate)}</div>
                <div style="margin-top:8px;"><strong>Details:</strong><br/>${safeReason}</div>
                ${safeAction ? `<div style="margin-top:8px;"><strong>Required Corrective Action:</strong><br/>${safeAction}</div>` : ""}
                ${params.deadlineDate ? `<div style="margin-top:8px;"><strong>Review Deadline:</strong> ${escapeEmailHtml(params.deadlineDate)}</div>` : ""}
                <div style="margin-top:8px;"><strong>Digital Verification Code:</strong> <a href="${escapeEmailHtml(params.verifyUrl)}" style="color:#BE123C;font-weight:700;">${safeCode}</a></div>
              </td>
            </tr>
          </table>
          <div style="text-align:center;">
            <a href="${baseUrl}/employee" style="display:inline-block;background-color:#121214;color:#FFFFFF;text-decoration:none;font-size:13px;font-weight:700;padding:12px 24px;border-radius:10px;">
              View &amp; Acknowledge in Employee Portal &rarr;
            </a>
          </div>
        </td>
      </tr>`,
    footerSubnote: "Maintained in your official HR record • Droxcare HRIS Portal",
  });

  const rawEmpEmail = String(params.employeeEmail || "").trim().toLowerCase();
  const hasRealEmpEmail = Boolean(rawEmpEmail) && !isPlaceholderEmail(rawEmpEmail);
  const adminCc = resolveAdminRecipients(params.issuerEmail)
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e && e !== rawEmpEmail);

  const to = hasRealEmpEmail ? rawEmpEmail : adminCc.join(", ");
  const cc = hasRealEmpEmail && adminCc.length > 0 ? adminCc.join(", ") : undefined;
  if (!to) return { success: false, error: "No valid recipient email." };

  const safeSlug = (params.employeeName || "Employee").replace(/[^a-z0-9_-]+/gi, "_");
  const extraAttachments: MailAttachment[] = params.pdfBytes
    ? [
        {
          filename: `Warning_Letter_${safeSlug}.pdf`,
          content: Buffer.from(params.pdfBytes),
          contentType: "application/pdf",
        },
      ]
    : [];

  const res = await deliverBrandedMail({
    to,
    ...(cc ? { cc } : {}),
    subject: `HRIS Portal — ${params.warningLevel}: ${params.subject} (${params.employeeName})`,
    text: `Official ${params.warningLevel} — ${params.employeeName}\nSubject: ${params.subject}\nIncident Date: ${params.incidentDate}\n\n${params.reason}\n${params.correctiveAction ? `\nCorrective Action: ${params.correctiveAction}` : ""}\nVerification Code: ${params.verificationCode}\nVerify: ${params.verifyUrl}`,
    html,
    extraAttachments,
    logLabel: `Warning letter (${params.employeeName})`,
  });

  return { ...res, sentTo: to };
}

export interface AttendanceReportEmailFlaggedDay {
  date: string;
  formattedTime: string;
  flag: "late_yellow" | "late_red";
  lateMinutes: number;
}

export async function sendAttendanceReportEmail(params: {
  employeeName: string;
  employeeEmail: string;
  employeeCode?: string;
  designation?: string;
  department?: string;
  monthLabel: string;
  present: number;
  onTimeDays: number;
  lateYellowDays: number;
  lateRedDays: number;
  wfhDays?: number;
  leaves: number;
  absent: number;
  attendanceRate: number;
  punctualityRate: number;
  flaggedDays: AttendanceReportEmailFlaggedDay[];
  pdfBytes?: Uint8Array;
}): Promise<{ success: boolean; sentTo?: string; error?: string }> {
  const rawEmpEmail = String(params.employeeEmail || "").trim().toLowerCase();
  if (!rawEmpEmail || isPlaceholderEmail(rawEmpEmail)) {
    return { success: false, error: "No valid registered email address." };
  }

  const portalLoginUrl = "https://hrdroxcare.vercel.app/login";
  const safeName = escapeEmailHtml(params.employeeName);
  const safeCode = escapeEmailHtml(params.employeeCode || "-");
  const safeMonth = escapeEmailHtml(params.monthLabel);
  const safeRole = escapeEmailHtml(
    [params.designation, params.department].filter(Boolean).join(" • ") || "Staff Member"
  );

  const onTime = Math.max(0, Number(params.onTimeDays) || 0);
  const yellow = Math.max(0, Number(params.lateYellowDays) || 0);
  const red = Math.max(0, Number(params.lateRedDays) || 0);
  const wfh = Math.max(0, Number(params.wfhDays) || 0);
  const leaves = Math.max(0, Number(params.leaves) || 0);
  const absent = Math.max(0, Number(params.absent) || 0);
  const totalBar = onTime + yellow + red + wfh + leaves + absent;

  const pct = (val: number) => (totalBar > 0 ? Math.max(0, Math.round((val / totalBar) * 100)) : 0);

  const barSegments = [
    { val: onTime, color: "#10B981", label: "On Time" },
    { val: yellow, color: "#EAB308", label: ">10:30 AM" },
    { val: red, color: "#EF4444", label: ">11:00 AM" },
    { val: wfh, color: "#3B82F6", label: "WFH" },
    { val: leaves, color: "#8B5CF6", label: "Leave" },
    { val: absent, color: "#E11D48", label: "Absent" },
  ].filter((s) => s.val > 0);

  const barCellsHtml =
    barSegments.length > 0
      ? barSegments
          .map(
            (s) =>
              `<td style="width:${pct(s.val)}%;background-color:${s.color};height:16px;font-size:0;line-height:0;">&nbsp;</td>`
          )
          .join("")
      : `<td style="width:100%;background-color:#E2E8F0;height:16px;font-size:0;line-height:0;">&nbsp;</td>`;

  const legendHtml = [
    { val: onTime, color: "#10B981", label: "On Time" },
    { val: yellow, color: "#EAB308", label: "After 10:30" },
    { val: red, color: "#EF4444", label: "After 11:00" },
    { val: wfh, color: "#3B82F6", label: "WFH" },
    { val: leaves, color: "#8B5CF6", label: "Leave" },
    { val: absent, color: "#E11D48", label: "Absent" },
  ]
    .map(
      (s) =>
        `<span style="display:inline-block;margin:0 12px 6px 0;font-size:11px;color:#374151;white-space:nowrap;"><span style="display:inline-block;width:9px;height:9px;border-radius:3px;background-color:${s.color};margin-right:5px;vertical-align:middle;"></span><strong>${s.label}:</strong> ${s.val} (${pct(s.val)}%)</span>`
    )
    .join("");

  const flaggedRowsHtml =
    params.flaggedDays.length > 0
      ? params.flaggedDays
          .slice(0, 20)
          .map((d) => {
            const isRed = d.flag === "late_red";
            const rowBg = isRed ? "#FEF2F2" : "#FEFCE8";
            const badgeBg = isRed ? "#EF4444" : "#EAB308";
            const badgeTxt = isRed ? "#FFFFFF" : "#121214";
            const badgeLabel = isRed ? "RED • AFTER 11:00 AM" : "YELLOW • AFTER 10:30 AM";
            const delayTxt =
              d.lateMinutes >= 60
                ? `+${Math.floor(d.lateMinutes / 60)}h ${d.lateMinutes % 60}m`
                : `+${d.lateMinutes}m`;
            return `
              <tr style="background-color:${rowBg};">
                <td style="padding:8px 10px;border-bottom:1px solid #E5E7EB;font-weight:700;color:#111827;font-size:12px;">${escapeEmailHtml(d.date)}</td>
                <td style="padding:8px 10px;border-bottom:1px solid #E5E7EB;font-family:monospace;font-weight:700;color:${isRed ? "#991B1B" : "#854D0E"};font-size:12px;">${escapeEmailHtml(d.formattedTime)}</td>
                <td style="padding:8px 10px;border-bottom:1px solid #E5E7EB;font-size:11px;">
                  <span style="display:inline-block;padding:2px 8px;border-radius:999px;background-color:${badgeBg};color:${badgeTxt};font-weight:800;font-size:10px;">${badgeLabel}</span>
                </td>
                <td style="padding:8px 10px;border-bottom:1px solid #E5E7EB;text-align:right;font-weight:700;color:${isRed ? "#991B1B" : "#854D0E"};font-size:12px;">${delayTxt}</td>
              </tr>`;
          })
          .join("")
      : "";

  const flaggedSectionHtml =
    params.flaggedDays.length > 0
      ? `
        <div style="margin-top:20px;">
          <div style="font-size:12px;font-weight:800;text-transform:uppercase;letter-spacing:0.4px;color:#121214;margin-bottom:8px;">
            Late Arrival Flags (${params.flaggedDays.length} day${params.flaggedDays.length > 1 ? "s" : ""})
          </div>
          <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:10px;overflow:hidden;border-collapse:collapse;">
            <thead>
              <tr style="background-color:#121214;color:#FFFFFF;font-size:11px;text-transform:uppercase;">
                <th align="left" style="padding:8px 10px;">Date</th>
                <th align="left" style="padding:8px 10px;">Punch-In</th>
                <th align="left" style="padding:8px 10px;">Flag</th>
                <th align="right" style="padding:8px 10px;">Delay</th>
              </tr>
            </thead>
            <tbody>${flaggedRowsHtml}</tbody>
          </table>
          ${
            params.flaggedDays.length > 20
              ? `<div style="font-size:11px;color:#6B7280;margin-top:6px;">Showing first 20 late days — view the attached PDF for the full daily attendance log.</div>`
              : ""
          }
        </div>`
      : `
        <div style="margin-top:18px;background-color:#ECFDF5;border:1px solid #A7F3D0;border-radius:12px;padding:12px 16px;font-size:12.5px;color:#065F46;font-weight:600;">
          ✓ Great punctuality! No late arrivals after 10:30 AM recorded for ${safeMonth}.
        </div>`;

  const badgeText = red > 0 ? "LATE FLAG ALERT" : yellow > 0 ? "ATTENDANCE NOTICE" : "ATTENDANCE REPORT";
  const badgeBg = red > 0 ? "#EF4444" : yellow > 0 ? "#EAB308" : "#10B981";

  const html = buildBrandedEmailShell({
    headerSubtitle: `Monthly Attendance Report • ${safeMonth}`,
    badgeText,
    badgeBg,
    accentBorderColor: "#FF5800",
    bodyHtml: `
      <tr>
        <td style="padding:26px 28px;">
          <h2 style="margin:0 0 6px 0;font-size:20px;color:#121214;">Hello ${safeName},</h2>
          <p style="margin:0 0 16px 0;font-size:13.5px;line-height:1.6;color:#374151;">
            Your official attendance sheet for <strong>${safeMonth}</strong> has been uploaded and processed.
            ${safeRole} &bull; Emp Code: <strong style="font-family:monospace;">${safeCode}</strong>.
          </p>

          <!-- KPI Cards -->
          <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:18px;border-collapse:separate;border-spacing:6px 0;">
            <tr>
              <td width="16.6%" align="center" style="background:#ECFDF5;border:1px solid #A7F3D0;border-radius:10px;padding:10px 4px;">
                <div style="font-size:9px;font-weight:800;color:#065F46;text-transform:uppercase;">Present</div>
                <div style="font-size:18px;font-weight:900;color:#065F46;margin-top:2px;">${params.present}</div>
              </td>
              <td width="16.6%" align="center" style="background:#F0FDF4;border:1px solid #BBF7D0;border-radius:10px;padding:10px 4px;">
                <div style="font-size:9px;font-weight:800;color:#166534;text-transform:uppercase;">On Time</div>
                <div style="font-size:18px;font-weight:900;color:#166534;margin-top:2px;">${onTime}</div>
              </td>
              <td width="16.6%" align="center" style="background:#FEFCE8;border:1px solid #FDE047;border-radius:10px;padding:10px 4px;">
                <div style="font-size:9px;font-weight:800;color:#854D0E;text-transform:uppercase;">&gt;10:30</div>
                <div style="font-size:18px;font-weight:900;color:#854D0E;margin-top:2px;">${yellow}</div>
              </td>
              <td width="16.6%" align="center" style="background:#FEF2F2;border:1px solid #FECACA;border-radius:10px;padding:10px 4px;">
                <div style="font-size:9px;font-weight:800;color:#991B1B;text-transform:uppercase;">&gt;11:00</div>
                <div style="font-size:18px;font-weight:900;color:#991B1B;margin-top:2px;">${red}</div>
              </td>
              <td width="16.6%" align="center" style="background:#F5F3FF;border:1px solid #DDD6FE;border-radius:10px;padding:10px 4px;">
                <div style="font-size:9px;font-weight:800;color:#5B21B6;text-transform:uppercase;">Leaves</div>
                <div style="font-size:18px;font-weight:900;color:#5B21B6;margin-top:2px;">${leaves}</div>
              </td>
              <td width="16.6%" align="center" style="background:#FFF1F2;border:1px solid #FECDD3;border-radius:10px;padding:10px 4px;">
                <div style="font-size:9px;font-weight:800;color:#BE123C;text-transform:uppercase;">Absent</div>
                <div style="font-size:18px;font-weight:900;color:#BE123C;margin-top:2px;">${absent}</div>
              </td>
            </tr>
          </table>

          <!-- Color-Coded Visual Attendance Bar -->
          <div style="background:#F8FAFC;border:1px solid #E2E8F0;border-radius:12px;padding:14px 16px;">
            <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:8px;">
              <tr>
                <td style="font-size:11px;font-weight:800;text-transform:uppercase;color:#121214;">Attendance Distribution Bar</td>
                <td align="right" style="font-size:11px;font-weight:700;color:#FF5800;">Attendance: ${params.attendanceRate}% &bull; Punctuality: ${params.punctualityRate}%</td>
              </tr>
            </table>
            <table width="100%" cellpadding="0" cellspacing="0" style="border-radius:8px;overflow:hidden;border-collapse:collapse;">
              <tr>${barCellsHtml}</tr>
            </table>
            <div style="margin-top:10px;line-height:1.5;">${legendHtml}</div>
          </div>

          ${flaggedSectionHtml}

          <!-- Portal Login CTA -->
          <div style="text-align:center;margin-top:24px;">
            <a href="${portalLoginUrl}" style="display:inline-block;background-color:#FF5800;color:#FFFFFF;text-decoration:none;font-size:13.5px;font-weight:800;padding:13px 28px;border-radius:12px;">
              Open Droxcare — HR Management Portal &rarr;
            </a>
            <div style="font-size:11px;color:#6B7280;margin-top:8px;">
              Portal Link: <a href="${portalLoginUrl}" style="color:#FF5800;font-weight:600;text-decoration:none;">${portalLoginUrl}</a>
            </div>
          </div>
        </td>
      </tr>`,
    footerSubnote: `Detailed daily attendance report PDF attached • ${portalLoginUrl}`,
  });

  const safeSlug = (params.employeeName || "Employee").replace(/[^a-z0-9_-]+/gi, "_");
  const safeMonthSlug = (params.monthLabel || "Month").replace(/[^a-z0-9_-]+/gi, "_");
  const extraAttachments: MailAttachment[] = params.pdfBytes
    ? [
        {
          filename: `Attendance_Report_${safeSlug}_${safeMonthSlug}.pdf`,
          content: Buffer.from(params.pdfBytes),
          contentType: "application/pdf",
        },
      ]
    : [];

  const textSummary = [
    `Droxcare — HR Management Portal | Attendance Report (${params.monthLabel})`,
    `Employee: ${params.employeeName} (${params.employeeCode || "-"})`,
    `Present: ${params.present} | On Time: ${onTime} | Late (>10:30 Yellow): ${yellow} | Very Late (>11:00 Red): ${red} | Leaves: ${leaves} | Absent: ${absent}`,
    `Attendance: ${params.attendanceRate}% | Punctuality: ${params.punctualityRate}%`,
    params.flaggedDays.length > 0
      ? `\nFlagged Late Arrivals:\n${params.flaggedDays.map((d) => `- ${d.date}: ${d.formattedTime} (${d.flag === "late_red" ? "RED >11:00" : "YELLOW >10:30"}, +${d.lateMinutes}m)`).join("\n")}`
      : "\nNo late arrivals after 10:30 AM recorded.",
    `\nLogin to view full details: ${portalLoginUrl}`,
  ].join("\n");

  const res = await deliverBrandedMail({
    to: rawEmpEmail,
    subject: `HRIS Portal — Attendance Report (${params.monthLabel})${red > 0 ? ` [${red} Red Flag]` : yellow > 0 ? ` [${yellow} Late Flag]` : ""}`,
    text: textSummary,
    html,
    extraAttachments,
    logLabel: `Attendance report (${params.employeeName} - ${params.monthLabel})`,
  });

  return { ...res, sentTo: rawEmpEmail };
}

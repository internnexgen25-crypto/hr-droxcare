import { NextRequest, NextResponse } from "next/server";
import { processLeaveAction, processWfhAction } from "@/lib/leaveService";

export const dynamic = "force-dynamic";

function escapeHtml(value: string): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * GET /api/leave/action?token=XXX&action=approve|reject
 * 
 * Process leave approval/rejection from email token
 * Returns HTML page with result
 */
export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const token = searchParams.get("token");
    const action = searchParams.get("action");

    // Validate parameters
    if (!token) {
      return NextResponse.json(
        { error: "Token is required" },
        { status: 400 }
      );
    }

    if (!action || !["approve", "reject"].includes(action)) {
      return NextResponse.json(
        { error: "Valid action (approve/reject) is required" },
        { status: 400 }
      );
    }

    // Process the action based on type
    const type = searchParams.get("type") || "leave";
    let result;

    if (type === "wfh") {
      result = await processWfhAction(
        token,
        action as "approve" | "reject",
        "HR System"
      );
    } else {
      result = await processLeaveAction(
        token,
        action as "approve" | "reject",
        "HR System"
      );
    }

    if (!result.success) {
      // Token was invalid, expired, or already used
      return new NextResponse(
        `
        <!DOCTYPE html>
        <html>
        <head>
          <title>${type === "wfh" ? "WFH" : "Leave"} Request - Error</title>
          <meta charset="UTF-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <style>
            body {
              font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, sans-serif;
              background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
              min-height: 100vh;
              display: flex;
              align-items: center;
              justify-content: center;
              margin: 0;
            }
            .container {
              background: white;
              padding: 40px;
              border-radius: 8px;
              box-shadow: 0 10px 40px rgba(0, 0, 0, 0.1);
              max-width: 400px;
              text-align: center;
            }
            .error-icon {
              font-size: 48px;
              margin-bottom: 20px;
            }
            h1 {
              color: #dc3545;
              margin: 0 0 10px 0;
              font-size: 24px;
            }
            p {
              color: #666;
              margin: 10px 0;
              line-height: 1.6;
            }
            .details {
              background: #f8f9fa;
              padding: 15px;
              border-radius: 4px;
              margin: 20px 0;
              font-size: 14px;
              color: #555;
            }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="error-icon">⚠️</div>
            <h1>Action Failed</h1>
            <p>The approval link is either invalid, expired, or has already been used.</p>
            <div class="details">
              <strong>Possible reasons:</strong>
              <ul style="text-align: left; margin: 10px 0;">
                <li>The token has expired (valid for 7 days)</li>
                <li>The link has already been used</li>
                <li>The link is invalid</li>
              </ul>
            </div>
            <p style="font-size: 12px; color: #999;">
              Please request a new approval email from HR if needed.
            </p>
          </div>
        </body>
        </html>
        `,
        { status: 200, headers: { "Content-Type": "text/html" } }
      );
    }

    // Success - show confirmation page
    const statusEmoji = action === "approve" ? "✓" : "✗";
    const statusText = action === "approve" ? "APPROVED" : "REJECTED";
    const bgColor = action === "approve" ? "#d4edda" : "#f8d7da";
    const borderColor = action === "approve" ? "#28a745" : "#dc3545";

    return new NextResponse(
      `
      <!DOCTYPE html>
      <html>
      <head>
        <title>${type === "wfh" ? "WFH" : "Leave"} Request ${statusText}</title>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <style>
          body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, sans-serif;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            margin: 0;
          }
          .container {
            background: white;
            padding: 40px;
            border-radius: 8px;
            box-shadow: 0 10px 40px rgba(0, 0, 0, 0.1);
            max-width: 450px;
            text-align: center;
          }
          .status-box {
            background: ${bgColor};
            border-left: 4px solid ${borderColor};
            padding: 20px;
            border-radius: 4px;
            margin-bottom: 20px;
          }
          .status-icon {
            font-size: 48px;
            margin-bottom: 10px;
          }
          h1 {
            color: ${borderColor};
            margin: 0 0 10px 0;
            font-size: 24px;
          }
          .details {
            background: #f9f9f9;
            padding: 15px;
            border-radius: 4px;
            margin: 20px 0;
            text-align: left;
          }
          .detail-row {
            display: flex;
            justify-content: space-between;
            padding: 8px 0;
            border-bottom: 1px solid #eee;
          }
          .detail-row:last-child {
            border-bottom: none;
          }
          .detail-label {
            color: #666;
            font-weight: 500;
          }
          .detail-value {
            color: #333;
            font-weight: 600;
          }
          p {
            color: #666;
            margin: 10px 0;
            line-height: 1.6;
          }
          .footer {
            font-size: 12px;
            color: #999;
            margin-top: 20px;
            padding-top: 15px;
            border-top: 1px solid #eee;
          }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="status-box">
            <div class="status-icon">${statusEmoji}</div>
            <h1>${type === "wfh" ? "WFH" : "Leave"} Request ${statusText}</h1>
          </div>

          <div class="details">
            <div class="detail-row">
              <span class="detail-label">Status:</span>
              <span class="detail-value">${statusText}</span>
            </div>
            ${
              result.fromDate && result.toDate
                ? `
            <div class="detail-row">
              <span class="detail-label">Period:</span>
              <span class="detail-value">${escapeHtml(result.fromDate)} to ${escapeHtml(result.toDate)}</span>
            </div>
            `
                : ""
            }
            ${
              result.reason
                ? `
            <div class="detail-row">
              <span class="detail-label">Reason:</span>
              <span class="detail-value">${escapeHtml(result.reason)}</span>
            </div>
            `
                : ""
            }
          </div>

          <p>An email notification has been sent to the employee confirming this ${action === "approve" ? "approval" : "rejection"}.</p>
          
          <div class="footer">
            <p>This is an automated system message. No further action is required.</p>
          </div>
        </div>
      </body>
      </html>
      `,
      { status: 200, headers: { "Content-Type": "text/html" } }
    );
  } catch (error) {
    console.error("Error processing leave action:", error);
    return new NextResponse(
      `
      <!DOCTYPE html>
      <html>
      <head>
        <title>Error</title>
        <style>
          body {
            font-family: Arial, sans-serif;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            margin: 0;
          }
          .container {
            background: white;
            padding: 40px;
            border-radius: 8px;
            box-shadow: 0 10px 40px rgba(0, 0, 0, 0.1);
            max-width: 400px;
            text-align: center;
          }
          h1 { color: #dc3545; }
          p { color: #666; }
          .debug { font-size: 10px; color: #ccc; margin-top: 20px; word-break: break-all; }
        </style>
      </head>
      <body>
        <div class="container">
          <h1>Error</h1>
          <p>An error occurred while processing your request. Please try again later.</p>
        </div>
      </body>
      </html>
      `,
      { status: 500, headers: { "Content-Type": "text/html" } }
    );
  }
}

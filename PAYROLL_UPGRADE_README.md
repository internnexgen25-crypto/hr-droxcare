# HR Payroll System - Upgrade Documentation

## Overview

This document describes the upgraded HR payroll system with automated payroll generation, email-driven leave approvals, and autonomous salary calculations based on attendance.

## ✨ New Features

### 1. **Autonomous Payroll Generation**
- Automatic monthly payroll generation based on:
  - Base salary from employee records
  - Attendance data
  - Approved leaves
  - Absent days
- Scheduled to run on the last day of each month
- Prevents duplicate payroll generation

### 2. **Email-Based Leave Approvals**
- Admin receives email notifications when employees apply for leaves
- Email includes secure approval/rejection links
- One-click approval without logging into the system
- Employee receives confirmation email

### 3. **Token-Based Approval System**
- Secure 32-character random tokens
- 7-day expiration on approval links
- Tokens can only be used once
- Prevents double-approval attacks

### 4. **Integration with Existing Systems**
- Uses existing attendance records
- Works with existing leave request system
- Maintains backward compatibility with Excel uploads
- No breaking changes to existing APIs

## 🔧 Configuration

### Environment Variables

Add these to your `.env.local` or deployment environment:

```bash
# Email Configuration (required for email features)
SMTP_HOST=smtp.gmail.com              # Your SMTP server
SMTP_PORT=587                         # Usually 587 (TLS) or 465 (SSL)
SMTP_USER=your-email@gmail.com       # SMTP username
SMTP_PASS=your-app-password          # SMTP password (use app-specific password)
SMTP_FROM=noreply@company.com        # From email address

# Base URL (required for email approval links)
NEXT_PUBLIC_BASE_URL=https://hr-app.company.com  # Your app's public URL

# Payroll Scheduler Configuration (optional)
PAYROLL_SCHEDULER_ENABLED=true       # Enable/disable scheduler (default: true)
PAYROLL_CRON_EXPRESSION=0 23 31 * *  # Custom cron expression (optional)
PAYROLL_RUN_LAST_DAY=true           # Run on last day of month (default: true)
PAYROLL_TIME_HOUR=23                # Hour to run (0-23, default: 23)
PAYROLL_TIME_MINUTE=59              # Minute to run (0-59, default: 59)

# Optional: System Initialization Secret
INIT_SECRET_KEY=your-secret-key     # Protect /api/system/init endpoint
```

### Gmail SMTP Setup

If using Gmail:

1. Enable 2-Factor Authentication
2. Generate App-specific password
3. Use that password as `SMTP_PASS`
4. Set `SMTP_HOST=smtp.gmail.com` and `SMTP_PORT=587`

### Deployment Environment Variables

For **Vercel** deployment:
```bash
# In Vercel project settings → Environment Variables
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=your-email@gmail.com
SMTP_PASS=your-app-password
SMTP_FROM=noreply@company.com
NEXT_PUBLIC_BASE_URL=https://your-project.vercel.app
PAYROLL_SCHEDULER_ENABLED=true
```

## 📋 New Files Added

### Core Services
- `lib/emailService.ts` - Email sending service (NodeMailer)
- `lib/payrollService.ts` - Autonomous payroll generation logic
- `lib/leaveService.ts` - Enhanced leave management with email
- `lib/tokenManager.ts` - Secure token generation and validation
- `lib/payrollScheduler.ts` - Cron-based payroll scheduler
- `lib/initializeApp.ts` - App initialization service

### API Routes
- `app/api/leave/action/route.ts` - Handle email approval clicks
- `app/api/payroll/generate/route.ts` - Manual/scheduled payroll generation
- `app/api/system/init/route.ts` - System initialization endpoint

### Updated Files
- `package.json` - Added `node-cron` and `nodemailer`
- `lib/types.ts` - New types: `PayrollRecord`, `EmailApprovalToken`
- `app/api/leaves/route.ts` - Integrated email notifications

## 🚀 Getting Started

### 1. Install Dependencies

```bash
npm install
```

The dependencies will include:
- `node-cron`: ^3.0.3 (Scheduled task runner)
- `nodemailer`: ^6.9.7 (Email service)

### 2. Configure Environment Variables

Create or update `.env.local`:

```bash
# Email setup
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=your-email@gmail.com
SMTP_PASS=your-app-password
SMTP_FROM=noreply@company.com
NEXT_PUBLIC_BASE_URL=http://localhost:3000
```

### 3. Test Email Service (Optional)

Test your email configuration by checking email service logs:
- Deploy to staging
- Submit a leave request
- Check if admin receives email notification

### 4. Initialize Services

The system initializes automatically, but you can manually trigger initialization:

```bash
# In development
curl http://localhost:3000/api/system/init

# In production (with secret)
curl -H "x-init-key: your-secret-key" https://your-app.com/api/system/init
```

## 📊 APIs

### Manual Payroll Generation

**Endpoint:** `POST /api/payroll/generate`

```bash
curl -X POST http://localhost:3000/api/payroll/generate \
  -H "Content-Type: application/json" \
  -d '{
    "year": 2026,
    "month": 1
  }'
```

**Response:**
```json
{
  "success": true,
  "monthLabel": "Jan 2026",
  "generatedCount": 15,
  "skippedCount": 2,
  "errors": []
}
```

### Get Payroll History

**Endpoint:** `GET /api/payroll/generate?userId=XXX`

```bash
curl http://localhost:3000/api/payroll/generate?userId=user123
```

**Response:**
```json
{
  "success": true,
  "userId": "user123",
  "payrollHistory": [
    {
      "id": "...",
      "monthLabel": "Jan 2026",
      "baseSalary": 50000,
      "netSalary": 48500,
      "deductions": 1500,
      "generatedAt": "2026-01-31T23:59:00Z"
    }
  ]
}
```

### Leave Approval Action

**Endpoint:** `GET /api/leave/action?token=XXX&action=approve|reject`

Automatically called when user clicks email link. Returns HTML page with confirmation.

## 🔄 Workflow Examples

### Example 1: Employee Applies for Leave

```
1. Employee submits leave request via UI
2. System validates:
   - Dates don't overlap existing requests
   - Leave balance available
   - Not all holidays
3. Leave request created with status="pending"
4. System sends email to admin with approval link
5. Admin clicks approve/reject link
6. Token-based action validates and updates status
7. Employee receives status confirmation email
```

### Example 2: Monthly Payroll Generation

```
1. Scheduler runs on last day of month at 23:59
2. System fetches all employees
3. For each employee:
   - Gets base salary from user record
   - Counts approved leaves for the month
   - Counts absent days (working days - present - leaves)
   - Calculates: deductions = (baseSalary / workingDays) * absentDays
   - Creates PayrollRecord with netSalary = baseSalary - deductions
4. Payroll records stored in database
5. Admin can view/download payslips
```

## 🛡️ Security Features

- **Token-based approvals**: Prevents unauthorized actions
- **Email verification**: Links only valid from admin email
- **One-time tokens**: Can't be reused
- **Token expiration**: Links expire in 7 days
- **Secure token generation**: Uses cryptographic randomness

## 📱 Backward Compatibility

All changes are backward compatible:

- ✅ Existing leave submission still works
- ✅ Excel payslip uploads still supported
- ✅ Manual approval process still available
- ✅ All existing APIs unchanged
- ✅ Email notifications are optional

## ⚙️ Advanced Configuration

### Custom Payroll Schedule

To run payroll on a specific day/time instead of last day:

```env
PAYROLL_CRON_EXPRESSION=0 10 15 * *  # Runs on 15th of each month at 10:00 AM
```

Or disable automatic scheduling and call manually:

```env
PAYROLL_SCHEDULER_ENABLED=false
```

Then call via API or cronjob:

```bash
# Using curl
curl -X POST https://your-app.com/api/payroll/generate \
  -H "Content-Type: application/json" \
  -d '{"year": 2026, "month": 1}'
```

### Disable Email Notifications

If email service not configured, email features gracefully disable with warnings in logs.

## 🐛 Troubleshooting

### Email Not Sending

1. Check environment variables are set
2. Verify SMTP credentials are correct
3. Check app logs for error messages
4. For Gmail: Ensure app-specific password is used (not your regular password)
5. For Gmail: Enable "Less secure app access" if needed

### Payroll Not Generating

1. Check scheduler is enabled: `PAYROLL_SCHEDULER_ENABLED=true`
2. Check cron expression is valid
3. Verify employees have salary configured
4. Check app logs for errors
5. Manually trigger: `POST /api/payroll/generate`

### Approval Links Not Working

1. Verify `NEXT_PUBLIC_BASE_URL` matches your app's URL
2. Check token exists in database
3. Verify token hasn't expired (7 day limit)
4. Check admin email in database

## 📈 Monitoring

### Check System Status

```bash
curl http://localhost:3000/api/system/init
```

### View Logs

The system logs important events:

```
[Payroll Scheduler] Starting monthly payroll generation...
[App Init] Payroll scheduler started
[Payroll Scheduler] Payroll generation completed: 15 generated, 2 skipped
```

## 🚀 Production Deployment

### On Vercel

1. Add environment variables in Vercel settings
2. Deploy normally
3. The scheduler will start automatically
4. Monitor logs in Vercel dashboard

### On Self-Hosted

1. Set environment variables
2. Rebuild application
3. Restart server
4. Scheduler will initialize on startup

### Serverless Deployment

For serverless deployments without persistent processes:

1. Disable scheduler: `PAYROLL_SCHEDULER_ENABLED=false`
2. Use external cron service to call `/api/payroll/generate`
3. Example with EasyCron or AWS EventBridge

## 📝 Database Schema

### New Collections

#### `payrollRecords`
```typescript
{
  id: string;
  userId: string;
  userName: string;
  userEmail: string;
  monthLabel: string;        // e.g., "Jan 2026"
  baseSalary: number;
  presentDays: number;
  leaveDays: number;         // approved leaves
  absentDays: number;
  workingDays: number;
  perDaySalary: number;
  deductions: number;
  netSalary: number;
  generatedAt: string;       // ISO date
  generatedBy: "system" | "manual";
  notes?: string;
}
```

#### `emailApprovalTokens`
```typescript
{
  id: string;
  token: string;              // 64-char hex
  leaveRequestId: string;
  userId: string;
  userEmail: string;
  createdAt: string;
  expiresAt: string;          // 7 days from creation
  isUsed: boolean;
  usedAt?: string;
  action?: "approve" | "reject";
}
```

## 📚 References

- [Node-Cron Documentation](https://www.npmjs.com/package/node-cron)
- [NodeMailer Documentation](https://nodemailer.com/)
- [Next.js API Routes](https://nextjs.org/docs/app/building-your-application/routing/route-handlers)
- [Cron Expression Generator](https://crontab.guru/)

## 🤝 Support

For issues or questions:

1. Check logs for error messages
2. Verify environment configuration
3. Test individual components
4. Review this documentation

---

**Version:** 1.0  
**Last Updated:** 2026-04-23  
**Compatibility:** Next.js 14+, Node.js 18+

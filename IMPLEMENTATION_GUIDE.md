# Implementation Guide - HR Payroll System Upgrade

## Quick Start Checklist

- [ ] Install dependencies: `npm install`
- [ ] Configure `.env.local` with SMTP settings
- [ ] Test email service (optional but recommended)
- [ ] Deploy to production
- [ ] Verify payroll scheduler is running
- [ ] Test leave approval workflow

## Step-by-Step Integration

### Step 1: Install Dependencies

```bash
npm install
```

This installs:
- `node-cron@3.0.3` - Background job scheduler
- `nodemailer@6.9.7` - Email service

### Step 2: Configure Environment Variables

Create `.env.local` in your project root:

```bash
# === SMTP Email Configuration ===
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=your-email@gmail.com
SMTP_PASS=your-app-password
SMTP_FROM=noreply@company.com

# === Application URLs ===
NEXT_PUBLIC_BASE_URL=http://localhost:3000

# === Payroll Scheduler ===
PAYROLL_SCHEDULER_ENABLED=true
PAYROLL_TIME_HOUR=23
PAYROLL_TIME_MINUTE=59

# === (Optional) Security ===
INIT_SECRET_KEY=change-this-to-random-key
```

### Step 3: Test SMTP Configuration

You can verify SMTP connection works:

```bash
# In your local environment, check logs when testing
npm run dev

# Trigger a test payroll job
curl http://localhost:3000/api/system/init
```

Check console logs for:
- `[Payroll Scheduler] Scheduler started successfully`
- `[App Init] Application initialization completed`

### Step 4: Deploy

#### For Vercel

```bash
# Push to Git
git add .
git commit -m "feat: payroll system upgrade"
git push origin main

# In Vercel dashboard:
# 1. Settings → Environment Variables
# 2. Add SMTP_HOST, SMTP_USER, SMTP_PASS, etc.
# 3. Redeploy
```

#### For Self-Hosted

```bash
# 1. Set environment variables on your server
export SMTP_HOST=smtp.gmail.com
export SMTP_USER=your-email@gmail.com
export SMTP_PASS=your-app-password
export NEXT_PUBLIC_BASE_URL=https://your-domain.com

# 2. Build and run
npm run build
npm start
```

### Step 5: Verify Setup

Test the initialization endpoint:

```bash
# With curl
curl http://localhost:3000/api/system/init

# Expected response
{
  "success": true,
  "message": "App services initialized",
  "status": {
    "initialized": true,
    "schedulerRunning": true
  }
}
```

## Feature Testing

### Test 1: Leave Approval Email

1. Open the app in a browser
2. Log in as an employee
3. Submit a leave request
4. Check admin email inbox
5. Click approval link
6. Verify page shows confirmation

### Test 2: Manual Payroll Generation

```bash
# Generate payroll for Jan 2026
curl -X POST http://localhost:3000/api/payroll/generate \
  -H "Content-Type: application/json" \
  -d '{"year": 2026, "month": 1}'

# Check response
{
  "success": true,
  "monthLabel": "Jan 2026",
  "generatedCount": 10,
  "skippedCount": 0,
  "errors": [],
  "message": "Successfully generated payroll for 10 employees"
}
```

### Test 3: Get Payroll History

```bash
# Get payroll history for user
curl "http://localhost:3000/api/payroll/generate?userId=user123"

# Returns list of payroll records
```

## Integration with Existing Features

### Leave System

The upgrade **integrates with** existing leave system:

- ✅ Uses existing `leaveRequests` collection
- ✅ Uses existing leave approval logic
- ✅ Adds email notifications only
- ✅ No changes to leave approval workflow

### Attendance System

The upgrade **reads from** existing attendance:

- ✅ Uses existing `monthlyAttendance` collection
- ✅ Counts present/leave/absent days
- ✅ Calculates deductions automatically
- ✅ No changes to attendance tracking

### Payslip System

The upgrade **complements** Excel-based payslips:

- ✅ Creates `payrollRecords` collection (new)
- ✅ Doesn't remove Excel upload functionality
- ✅ Excel uploads still work as fallback
- ✅ Can use either or both methods

## Database Preparation

### Create New Collections

In Firestore, create these collections:

1. **`payrollRecords`** - Stores generated payroll
2. **`emailApprovalTokens`** - Stores approval tokens

The system will create documents automatically on first use.

### Optional: Backfill Historic Payroll

To generate payroll for past months:

```bash
# Generate for entire previous year
for month in {1..12}; do
  curl -X POST http://localhost:3000/api/payroll/generate \
    -H "Content-Type: application/json" \
    -d "{\"year\": 2025, \"month\": $month}"
  sleep 2  # Rate limit
done
```

## Security Considerations

### 1. Email Configuration

**NEVER** commit SMTP password to Git:

```bash
# .gitignore (already has this)
.env.local
```

Use environment variable management:
- Vercel: Project Settings → Environment Variables
- Self-hosted: Use `.env` file (not in Git)

### 2. Payroll Generation Access

The `/api/payroll/generate` endpoint currently has minimal auth. In production, add:

```typescript
// In app/api/payroll/generate/route.ts
const session = await getServerSession(); // or your auth
if (!session?.user?.isAdmin) {
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}
```

### 3. Token Security

Tokens are:
- 32 bytes (256 bits) of random data
- Expire in 7 days
- Single-use only
- Not replayable

## Monitoring & Maintenance

### Check Scheduler Status

```bash
# Verify scheduler is running
curl http://localhost:3000/api/system/init

# Check logs for scheduled events
# Look for: "[Payroll Scheduler] Cron job triggered..."
```

### Monitor Email Failures

Check logs for:
- `Failed to send leave approval email`
- `SMTP connection refused`
- `Invalid SMTP credentials`

### Database Maintenance

Monitor collection sizes:

```javascript
// In Firebase Console
// Collections → payrollRecords → Size
// Collections → emailApprovalTokens → Size
```

Optional: Delete expired tokens periodically

```typescript
// Call this via scheduled task
import { cleanupExpiredTokens } from "@/lib/tokenManager";
await cleanupExpiredTokens();
```

## Troubleshooting

### Issue: Emails not sending

**Solution:**

1. Verify SMTP credentials
   ```bash
   echo $SMTP_USER
   echo $SMTP_HOST
   ```

2. Test Gmail app password:
   - Go to myaccount.google.com/security
   - Enable 2FA
   - Generate app password
   - Use that in SMTP_PASS

3. Check firewall/proxy blocks port 587

### Issue: Payroll not generating

**Solution:**

1. Verify scheduler enabled
   ```bash
   echo $PAYROLL_SCHEDULER_ENABLED
   ```

2. Check cron time settings
   ```bash
   echo $PAYROLL_TIME_HOUR:$PAYROLL_TIME_MINUTE
   ```

3. Manually trigger to test
   ```bash
   curl -X POST http://localhost:3000/api/payroll/generate \
     -H "Content-Type: application/json" \
     -d '{"year": 2026, "month": 1}'
   ```

### Issue: Approval link doesn't work

**Solution:**

1. Verify BASE_URL matches
   ```bash
   echo $NEXT_PUBLIC_BASE_URL
   ```

2. Check token in database:
   ```javascript
   // Firebase Console → emailApprovalTokens
   // Should have matching token
   ```

3. Verify token not expired (created date + 7 days)

## Performance Notes

### Payroll Generation

- Handles up to 1000 employees per run
- Takes ~30 seconds for 100 employees
- Runs asynchronously (non-blocking)

### Email Sending

- Async (doesn't block leave submission)
- Retries with exponential backoff
- Failures logged but don't affect system

### Database

- Creates indexes automatically for queryCollection
- Consider manual indexes for large datasets
- Monitor Firestore read/write costs

## Next Steps

### Optional Enhancements

1. **PDF Payslips**
   - Use existing `lib/payslipGenerator.ts`
   - Attach to payslip emails
   - Archive in storage

2. **Payroll Dashboard**
   - Create admin dashboard
   - Show payroll generation status
   - Display employee payroll history

3. **Advanced Scheduling**
   - Deploy scheduler to separate service
   - Use AWS Lambda + EventBridge
   - Use Google Cloud Tasks

4. **Multi-currency**
   - Add currency support
   - Handle exchange rates
   - Support multiple pay frequency

### Integration Examples

**Send payslips via email after generation:**

```typescript
// In lib/payrollService.ts
await sendPayslipEmail({
  employeeName: user.name,
  employeeEmail: user.email,
  monthLabel,
  baseSalary,
  netSalary,
  deductions,
});
```

**Auto-approve leaves from trusted approvers:**

```typescript
// In app/api/leave/action/route.ts
const trustedApprovers = ["hr@company.com"];
if (trustedApprovers.includes(adminEmail)) {
  // Skip verification
}
```

## Support Resources

- Node-Cron: https://www.npmjs.com/package/node-cron
- NodeMailer: https://nodemailer.com/
- Cron Syntax: https://crontab.guru/
- Firebase Firestore: https://firebase.google.com/docs/firestore

---

**Need Help?**

1. Check PAYROLL_UPGRADE_README.md for detailed docs
2. Look at code comments for implementation details
3. Review new files in `lib/` directory
4. Check API routes in `app/api/`


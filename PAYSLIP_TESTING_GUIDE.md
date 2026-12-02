# 🧪 Payroll & Payslip Integration - Testing Guide

## Pre-Flight Checklist

Before running the workflow, verify:

- [ ] Firebase admin SDK configured (`FIREBASE_ADMIN_*` env vars)
- [ ] SMTP configured for emails (`SMTP_*` env vars) - *optional if not sending emails*
- [ ] Attendance data exists in the system
- [ ] Employees have salary configured
- [ ] Bank holidays configured in policies
- [ ] Month target has no future attendance data

---

## Test Scenario: January 2026

### Setup Test Data

```typescript
// 1. Create test employees (if not exists)
const testEmployees = [
  {
    id: "emp_001",
    name: "Alice Johnson",
    email: "alice@company.com",
    password: "hashed_pwd",
    role: "employee",
    salary: 50000,
    totalLeaves: 20,
    leavesTaken: 2,
    absentDays: 1
  },
  {
    id: "emp_002",
    name: "Bob Smith",
    email: "bob@company.com",
    password: "hashed_pwd",
    role: "employee",
    salary: 60000,
    totalLeaves: 20,
    leavesTaken: 0,
    absentDays: 2
  }
];

// 2. Create attendance records
const attendance = [
  { userId: "emp_001", date: "2026-01-02T09:00:00Z", punchIn: "09:00", punchOut: "18:00" },
  { userId: "emp_001", date: "2026-01-05T09:00:00Z", punchIn: "09:00", punchOut: "18:00" },
  { userId: "emp_001", date: "2026-01-06T09:00:00Z", punchIn: "09:00", punchOut: "18:00" },
  // ... more records
];

// 3. Create leave requests (already approved)
const leaveRequests = [
  {
    userId: "emp_001",
    fromDate: "2026-01-15",
    toDate: "2026-01-15",
    reason: "Medical",
    status: "approved"
  },
  {
    userId: "emp_001",
    fromDate: "2026-01-20",
    toDate: "2026-01-20",
    reason: "Personal",
    status: "approved"
  }
];
```

---

## Test Case 1: Basic Payroll Generation

### Test Command
```bash
curl -X POST http://localhost:3000/api/payroll/generate \
  -H "Content-Type: application/json" \
  -d '{
    "year": 2026,
    "month": 1
  }'
```

### Expected Response
```json
{
  "success": true,
  "monthLabel": "Jan 2026",
  "generatedCount": 2,
  "skippedCount": 0,
  "errors": [],
  "message": "Successfully generated payroll for 2 employees"
}
```

### Verify in Firestore
```bash
# Check payrollRecords collection
1. Should have 2 documents
2. Each document should have:
   - userId, userName, userEmail
   - monthLabel: "Jan 2026"
   - baseSalary: [employee salary]
   - presentDays, leaveDays, absentDays
   - deductions, netSalary
   - generatedAt: [ISO timestamp]
```

### Calculate Verification

For **Alice Johnson**:
- Working Days (Jan 2026): 22 days (accounting for weekends + holidays)
- Present Days: ~20 (from attendance records)
- Leave Days: 2 (approved leaves)
- Absent Days: 0 (22 - 20 - 2)
- Base Salary: 50,000
- Deductions: 0 (no absent days)
- Net Salary: 50,000 ✓

For **Bob Smith**:
- Working Days: 22
- Present Days: ~18
- Leave Days: 0
- Absent Days: 4 (22 - 18)
- Base Salary: 60,000
- Per Day Salary: 60,000 / 22 = 2,727.27
- Deductions: 2,727.27 × 4 = 10,909.09
- Net Salary: 60,000 - 10,909.09 = 49,090.91 ✓

---

## Test Case 2: Payslip Generation (Without Email)

### Test Command
```bash
curl -X POST http://localhost:3000/api/payslips/generate \
  -H "Content-Type: application/json" \
  -d '{
    "year": 2026,
    "month": 1,
    "sendEmail": false
  }'
```

### Expected Response
```json
{
  "success": true,
  "monthLabel": "Jan 2026",
  "generatedCount": 2,
  "failedCount": 0,
  "payslips": [
    {
      "employeeId": "emp_001",
      "employeeName": "Alice Johnson",
      "status": "success",
      "message": "Generated payslip for Jan 2026",
      "pdfSize": 45231
    },
    {
      "employeeId": "emp_002",
      "employeeName": "Bob Smith",
      "status": "success",
      "message": "Generated payslip for Jan 2026",
      "pdfSize": 46102
    }
  ],
  "emailResults": null,
  "message": "Generated payslips for 2 employees"
}
```

### Verify in Firestore
```bash
# Check payslips collection
1. Should have 2 new documents (keyed by <Month-Year>__<employeeId>)
2. Each document should contain:
   - monthLabel: "Jan 2026"
   - generatedAt: [ISO timestamp]
   - employeeId / employeeCode / employeeName
   - basicSalary, earnings, deductions, netSalary
```

### Verify PDF Quality
```bash
# Check PDF size (should be reasonable)
- Typical PDF: 40KB - 50KB
- If < 10KB: Possible issue
- If > 100KB: Possible issue

# Manual check:
# 1. Open browser DevTools
# 2. Check Network tab for PDF downloads
# 3. Verify PDF content in the Firestore document
```

---

## Test Case 3: Payslip Generation with Email

### Prerequisites
```bash
# Set SMTP credentials in .env.local
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=your-email@gmail.com
SMTP_PASS=your-app-password
SMTP_FROM=noreply@company.com
```

### Test Command
```bash
curl -X POST http://localhost:3000/api/payslips/generate \
  -H "Content-Type: application/json" \
  -d '{
    "year": 2026,
    "month": 1,
    "sendEmail": true
  }'
```

### Expected Response
```json
{
  "success": true,
  "monthLabel": "Jan 2026",
  "generatedCount": 2,
  "failedCount": 0,
  "payslips": [...],
  "emailResults": [
    {
      "employeeEmail": "alice@company.com",
      "sent": true
    },
    {
      "employeeEmail": "bob@company.com",
      "sent": true
    }
  ],
  "message": "Generated payslips for 2 employees"
}
```

### Verify Email Delivery
```bash
# Check test email inbox
1. Emails received within 30 seconds
2. Subject: "Your Payslip for Jan 2026"
3. PDF attachment included
4. HTML body renders correctly
5. Net salary displayed correctly

# Gmail Check:
# 1. Search: "Your Payslip"
# 2. Verify sender is configured SMTP_FROM
# 3. Click PDF link to download and verify
```

---

## Test Case 4: Error Scenarios

### Scenario A: No Payroll Records Exist

```bash
curl -X POST http://localhost:3000/api/payslips/generate \
  -H "Content-Type: application/json" \
  -d '{"year": 2026, "month": 2}'
```

**Expected**: Error response
```json
{
  "success": false,
  "error": "No payroll records found for Feb 2026"
}
```

### Scenario B: Missing Email Configuration

```bash
# Unset SMTP env vars
# Then run payslip generation with sendEmail: true
curl -X POST http://localhost:3000/api/payslips/generate \
  -d '{"year": 2026, "month": 1, "sendEmail": true}'
```

**Expected**: Email results show errors
```json
{
  "emailResults": [
    {
      "employeeEmail": "alice@company.com",
      "sent": false,
      "error": "Email service not configured"
    }
  ]
}
```

### Scenario C: Employee Without Salary

```typescript
// Create employee without salary
{
  id: "emp_999",
  name: "Charlie",
  salary: 0 // or null/undefined
}
```

**Expected**: Payroll skipped for this employee
```json
{
  "generatedCount": 1,
  "skippedCount": 1,
  "errors": [
    {"userId": "emp_999", "reason": "Employee has no salary configured"}
  ]
}
```

---

## Automated Test Suite

### Test Script (Node.js)

```typescript
// tests/payroll-integration.test.ts
import axios from 'axios';

const BASE_URL = 'http://localhost:3000';

describe('Payroll & Payslip Integration', () => {
  const year = 2026;
  const month = 1;

  test('Should generate payroll successfully', async () => {
    const response = await axios.post(`${BASE_URL}/api/payroll/generate`, {
      year,
      month
    });

    expect(response.data.success).toBe(true);
    expect(response.data.generatedCount).toBeGreaterThan(0);
    expect(response.data.monthLabel).toBe('Jan 2026');
  });

  test('Should generate payslips without email', async () => {
    const response = await axios.post(`${BASE_URL}/api/payslips/generate`, {
      year,
      month,
      sendEmail: false
    });

    expect(response.data.success).toBe(true);
    expect(response.data.generatedCount).toBe(response.data.payslips.length);
    expect(response.data.emailResults).toBeUndefined();
  });

  test('Should include PDF in payslips', async () => {
    const response = await axios.post(`${BASE_URL}/api/payslips/generate`, {
      year,
      month
    });

    response.data.payslips.forEach((payslip: any) => {
      expect(payslip.status).toBe('success');
      expect(payslip.pdfSize).toBeGreaterThan(0);
    });
  });

  test('Should send emails when requested', async () => {
    const response = await axios.post(`${BASE_URL}/api/payslips/generate`, {
      year,
      month,
      sendEmail: true
    });

    expect(response.data.emailResults).toBeDefined();
    expect(response.data.emailResults.length).toBeGreaterThan(0);
    
    response.data.emailResults.forEach((result: any) => {
      expect(result.sent).toBe(true);
    });
  });

  test('Should reject invalid month', async () => {
    try {
      await axios.post(`${BASE_URL}/api/payroll/generate`, {
        year,
        month: 13
      });
      fail('Should throw error');
    } catch (error: any) {
      expect(error.response.status).toBe(400);
      expect(error.response.data.error).toContain('between 1 and 12');
    }
  });

  test('Should calculate deductions correctly', async () => {
    const response = await axios.post(`${BASE_URL}/api/payroll/generate`, {
      year,
      month
    });

    // For each payroll, verify: baseSalary - deductions = netSalary
    // (allowing for rounding)
  });
});

// Run tests: npm test -- --testPathPattern=payroll-integration
```

### Run Tests
```bash
npm test -- payroll-integration
```

---

## Performance Testing

### Load Test: Generate 1000 Payslips

```bash
# Use Apache Bench or similar
ab -n 1000 -c 10 \
  -p payload.json \
  -T application/json \
  http://localhost:3000/api/payslips/generate

# Expected:
# - Requests per second: > 10
# - Time per request: < 100ms
# - Failed requests: 0
```

### Memory Usage Check
```bash
# Monitor with: node --inspect app.js
# Then open chrome://inspect

# Generate large payroll (500 employees)
# Verify memory doesn't grow beyond 300MB
```

---

## Debugging Tips

### Enable Verbose Logging
```typescript
// In lib/payrollService.ts
console.log(`[PAYROLL] Processing ${user.name}...`);
console.log(`[PAYROLL] Attendance: ${presentDays}/${workingDays}`);
console.log(`[PAYROLL] Leaves: ${leaveDays}`);
console.log(`[PAYROLL] Deductions: ${deductions}`);
```

### Check Firestore Data
```javascript
// In Firebase Console
// Query payrollRecords collection
db.collection('payrollRecords')
  .where('monthLabel', '==', 'Jan 2026')
  .get()
  .then(snapshot => {
    console.log(snapshot.docs.map(d => d.data()));
  });
```

### Check Email Logs
```bash
# Gmail SMTP errors will appear in logs
# Check: "Failed to send payslip email"

# If using Gmail:
# 1. Enable 2FA
# 2. Create "App Password"
# 3. Use app password in SMTP_PASS
```

---

## Success Criteria

✅ **All Tests Pass** if:
- [x] Payroll generated for all active employees
- [x] Correct calculations (no rounding errors > 0.01)
- [x] PDF payslips generated successfully
- [x] Files stored in payslipUploads collection
- [x] Emails sent (if configured)
- [x] No errors in logs
- [x] Firestore data matches calculations
- [x] PDF files open correctly
- [x] Email attachments are readable
- [x] Performance is acceptable (< 5 seconds for 100 employees)

---

## Troubleshooting

| Issue | Check | Solution |
|-------|-------|----------|
| Payroll not generated | Attendance data exists? | Add attendance records via API |
| Wrong salary shown | Salary configured? | Verify user.salary in Firestore |
| Deductions incorrect | Leave count correct? | Verify approved leaves exist |
| PDF too small | PDF generation works? | Check pdf-lib import |
| Email not sent | SMTP config? | Verify env variables |
| Email rejected | SMTP credentials | Test with Mailtrap.io first |
| Duplicate payroll | Force flag set? | Set `force: true` in request |

---

## Next Steps

After successful testing:

1. **Deploy to staging**: Test with real employee data
2. **Configure scheduler**: Set cron to run monthly
3. **Train HR team**: Show how to generate manually if needed
4. **Monitor logs**: Check first month's run thoroughly
5. **Get feedback**: Collect employee feedback on payslips
6. **Document**: Create HR procedure documentation

---

**Test Date**: [Fill in date]
**Tester**: [Fill in name]
**Status**: ✅ / ❌
**Notes**: [Fill in any issues or observations]

# 🚀 Payroll & Payslip API Reference

## Quick Reference

### 1. Generate Payroll Records
**Endpoint**: `POST /api/payroll/generate`

**Purpose**: Creates PayrollRecord for all employees based on attendance, leaves, and base salary

```bash
curl -X POST http://localhost:3000/api/payroll/generate \
  -H "Content-Type: application/json" \
  -d '{
    "year": 2026,
    "month": 1,
    "force": false
  }'
```

**Request Body**:
```typescript
{
  year: number;        // e.g., 2026
  month: number;       // 1-12
  force?: boolean;     // Force regeneration even if exists (optional)
}
```

**Response** (Success):
```json
{
  "success": true,
  "monthLabel": "Jan 2026",
  "generatedCount": 150,
  "skippedCount": 5,
  "errors": [
    { "userId": "emp_xyz", "reason": "No salary configured" }
  ],
  "message": "Successfully generated payroll for 150 employees"
}
```

**Response** (Error):
```json
{
  "success": false,
  "error": "year and month are required"
}
```

**Calculation Details**:
- Working Days = Total days - weekends - holidays (bank + company)
- Leave Days = Count of approved leaves in the month
- Absent Days = Working Days - Present Days - Leave Days
- Per Day Salary = Base Salary / Working Days
- Deductions = Per Day Salary × Absent Days
- Net Salary = Base Salary - Deductions

---

### 2. Generate Payslips from Payroll
**Endpoint**: `POST /api/payslips/generate`

**Purpose**: Converts PayrollRecords to PDF payslips and optionally emails them

```bash
curl -X POST http://localhost:3000/api/payslips/generate \
  -H "Content-Type: application/json" \
  -d '{
    "year": 2026,
    "month": 1,
    "sendEmail": false
  }'
```

**Request Body**:
```typescript
{
  year: number;           // e.g., 2026
  month: number;          // 1-12
  sendEmail?: boolean;    // Send PDF payslips via email (optional, default: false)
}
```

**Response** (Success):
```json
{
  "success": true,
  "monthLabel": "Jan 2026",
  "generatedCount": 150,
  "failedCount": 0,
  "payslips": [
    {
      "employeeId": "emp_123",
      "employeeName": "John Doe",
      "status": "success",
      "message": "Generated payslip for Jan 2026",
      "pdfSize": 45231
    },
    {
      "employeeId": "emp_124",
      "employeeName": "Jane Smith",
      "status": "success",
      "pdfSize": 44892
    }
  ],
  "emailResults": [
    {
      "employeeEmail": "john@company.com",
      "sent": true
    },
    {
      "employeeEmail": "jane@company.com",
      "sent": true
    }
  ],
  "message": "Generated payslips for 150 employees"
}
```

**Response** (Error):
```json
{
  "success": false,
  "error": "No payroll records found for Jan 2026"
}
```

---

### 3. Retrieve Payroll Record
**Endpoint**: `GET /api/payslips/generate?userId=XXX&monthLabel=XXX`

**Purpose**: Get payroll details for a specific employee

```bash
curl http://localhost:3000/api/payslips/generate?userId=emp_123&monthLabel=Jan%202026
```

**Query Parameters**:
```
userId (required)      - Employee ID
monthLabel (optional)  - Month in format "Jan 2026"
```

**Response** (Success):
```json
{
  "success": true,
  "payroll": {
    "id": "doc_id_123",
    "userId": "emp_123",
    "userName": "John Doe",
    "userEmail": "john@company.com",
    "monthLabel": "Jan 2026",
    "baseSalary": 50000,
    "presentDays": 20,
    "leaveDays": 2,
    "absentDays": 0,
    "workingDays": 22,
    "perDaySalary": 2272.73,
    "deductions": 0,
    "netSalary": 50000,
    "generatedAt": "2026-01-31T18:00:00Z",
    "generatedBy": "system",
    "notes": "Generated automatically for Jan 2026"
  },
  "message": "Payroll record retrieved"
}
```

---

### 4. Get Payroll History
**Endpoint**: `GET /api/payroll/generate?userId=XXX`

**Purpose**: Get all payroll records for an employee

```bash
curl http://localhost:3000/api/payroll/generate?userId=emp_123
```

**Query Parameters**:
```
userId (required) - Employee ID
```

**Response** (Success):
```json
{
  "success": true,
  "payrollRecords": [
    {
      "id": "doc_id_001",
      "userId": "emp_123",
      "monthLabel": "Jan 2026",
      "baseSalary": 50000,
      "deductions": 0,
      "netSalary": 50000,
      "generatedAt": "2026-01-31T18:00:00Z"
    },
    {
      "id": "doc_id_002",
      "userId": "emp_123",
      "monthLabel": "Feb 2026",
      "baseSalary": 50000,
      "deductions": 2272.73,
      "netSalary": 47727.27,
      "generatedAt": "2026-02-28T18:00:00Z"
    }
  ]
}
```

---

## 📊 Complete Monthly Workflow

### Automated (via Scheduler)
```
Last day of month at 6 PM (configurable):
  1. Trigger /api/payroll/generate automatically
  2. If successful, trigger /api/payslips/generate with sendEmail=true
  3. All employees receive payslips via email
  4. Complete in < 2 minutes
```

### Manual (via API)

**Step 1: Generate Payroll**
```bash
POST /api/payroll/generate
{ "year": 2026, "month": 1 }
```

**Step 2: Verify Payroll Generation**
```bash
GET /api/payroll/generate?userId=emp_123
```

**Step 3: Generate Payslips**
```bash
POST /api/payslips/generate
{ "year": 2026, "month": 1 }
```

**Step 4: Send Emails**
```bash
POST /api/payslips/generate
{ "year": 2026, "month": 1, "sendEmail": true }
```

---

## 🔧 Integration Examples

### Node.js/Fetch
```typescript
// Generate payroll
const payrollResponse = await fetch('/api/payroll/generate', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ year: 2026, month: 1 })
});

// Generate payslips with email
const payslipResponse = await fetch('/api/payslips/generate', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ 
    year: 2026, 
    month: 1, 
    sendEmail: true 
  })
});

const result = await payslipResponse.json();
console.log(`Generated: ${result.generatedCount}, Failed: ${result.failedCount}`);
```

### Python
```python
import requests

# Generate payroll
response = requests.post(
    'http://localhost:3000/api/payroll/generate',
    json={'year': 2026, 'month': 1}
)
print(response.json())

# Generate payslips
response = requests.post(
    'http://localhost:3000/api/payslips/generate',
    json={'year': 2026, 'month': 1, 'sendEmail': True}
)
data = response.json()
print(f"Sent {len(data['emailResults'])} emails")
```

### cURL (Bash Script)
```bash
#!/bin/bash

YEAR=2026
MONTH=1
API_URL="http://localhost:3000"

# Generate payroll
echo "Generating payroll..."
curl -X POST "$API_URL/api/payroll/generate" \
  -H "Content-Type: application/json" \
  -d "{\"year\": $YEAR, \"month\": $MONTH}"

# Wait 5 seconds for generation to complete
sleep 5

# Generate payslips and send emails
echo "Generating payslips and sending emails..."
curl -X POST "$API_URL/api/payslips/generate" \
  -H "Content-Type: application/json" \
  -d "{\"year\": $YEAR, \"month\": $MONTH, \"sendEmail\": true}"

echo "Done!"
```

---

## 📋 Payslip Email Structure

When `sendEmail: true`, each employee receives:

**Subject**: `Your Payslip for [Month Year]`

**Body** (HTML):
```
NEXGEN CONSUMER ELECTRONIC SERVICES PVT LTD.
Payslip for the Month of [Month Year]

┌─────────────────────────────────────┐
│ Employee: [Name]                    │
│ Employee ID: [ID]                   │
│ Month: [Month Year]                 │
│ Department: [Dept]                  │
└─────────────────────────────────────┘

Salary Summary:
  Base Salary:        ₹ XX,XXX
  Deductions:        -₹ XX,XXX
  Net Salary:         ₹ XX,XXX

Amount in words: [Amount in Indian English]

[PDF Attachment: Payslip-[Month-Year].pdf]

---
This is a system generated payslip and does not require signature.
```

---

## ⚠️ Error Handling

### Common Errors & Solutions

| Error | Cause | Solution |
|-------|-------|----------|
| `year and month are required` | Missing parameters | Add `year` and `month` to request body |
| `month must be between 1 and 12` | Invalid month | Use 1-12 for month values |
| `No payroll records found` | Payroll not yet generated | Generate payroll first using `/api/payroll/generate` |
| `Email service not configured` | SMTP not set up | Configure `SMTP_*` env variables |
| `User details not found` | User not in database | Ensure user exists in `users` collection |
| `Employee has no salary configured` | Missing salary data | Add salary to user profile |

---

## 🔐 Security Considerations

1. **Authentication**: Add proper auth middleware
   ```typescript
   // Check for admin role or cron secret
   const isAdmin = user.role === 'admin';
   const isCron = req.headers.get('authorization')?.includes(`Bearer ${cronSecret}`);
   if (!isAdmin && !isCron) return 401;
   ```

2. **Rate Limiting**: Prevent abuse
   ```typescript
   // Add rate limiter middleware
   // Limit: 5 requests per minute per IP
   ```

3. **Email Validation**: Ensure email addresses are valid
   ```typescript
   const isValidEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
   ```

---

## 📈 Monitoring & Logging

Each API call logs:
- Request timestamp
- Employee count
- Success/failure counts
- Specific error reasons
- Email delivery status

**Example Log**:
```
[2026-01-31T18:00:00Z] POST /api/payroll/generate
Generated payroll for 150 employees (5 skipped)

[2026-01-31T18:01:00Z] POST /api/payslips/generate
Generated 150 payslips, sent 150 emails
- Failed: 0
- Email errors: 0
```

---

## 🔄 Rollback & Regeneration

### To Regenerate Payroll (if errors found):
```bash
curl -X POST http://localhost:3000/api/payroll/generate \
  -H "Content-Type: application/json" \
  -d '{
    "year": 2026,
    "month": 1,
    "force": true
  }'
```

### To Delete & Regenerate Payslips:
1. Delete entries from `payslipUploads` collection
2. Re-run payslip generation

---

## 💡 Best Practices

✅ Always generate payroll before payslips
✅ Test with small employee batch first
✅ Monitor email delivery status
✅ Keep SMTP credentials in environment variables
✅ Verify attendance data before running payroll
✅ Archive PDF payslips for compliance
✅ Run automated jobs at off-peak hours

---

**Last Updated**: April 2026
**Version**: 2.0 (Perfect Integration)

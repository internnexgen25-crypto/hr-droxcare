# 🎯 Payslip Generation Integration Guide

## Overview

This guide explains how the existing payslip generation system (`payslipGenerator.ts`) is perfectly integrated with the new autonomous payroll system to create a seamless, end-to-end solution.

## 🔗 System Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                    PAYROLL AUTOMATION FLOW                  │
└─────────────────────────────────────────────────────────────┘

1. MONTHLY PAYROLL GENERATION
   ├─ Attendance Data Collection
   ├─ Leave Approval Verification  
   ├─ Salary Calculation (base - deductions)
   └─ PayrollRecord Created in Firestore

2. PAYROLL TO PAYSLIP CONVERSION
   ├─ Read PayrollRecord from Firestore
   ├─ Fetch User Details
   ├─ Convert to PayslipInput via Integration Layer
   └─ Ready for PDF Generation

3. PDF GENERATION
   ├─ Use Existing payslipGenerator.ts (pdf-lib)
   ├─ Create Professional PDF with all details
   ├─ Store in payslipUploads Collection
   └─ Return PDF bytes

4. EMAIL DISPATCH (Optional)
   ├─ Attach PDF to Email
   ├─ Send via NodeMailer
   ├─ Log Email Status
   └─ Complete Workflow
```

## 📁 Key Files & Their Roles

### 1. **Core Payroll System**

#### `lib/payrollService.ts`
- **Purpose**: Autonomous payroll generation without Excel
- **Key Functions**:
  - `generateMonthlyPayroll()` - Main entry point for monthly payroll
  - `generatePayrollForEmployee()` - Single employee payroll
  - `countApprovedLeavesInMonth()` - Leave calculation
  - `countAttendanceDaysInMonth()` - Attendance from individual records + monthlyAttendance
  - `calculateDeductions()` - Salary calculation

- **Enhanced Attendance Integration**:
  ```typescript
  // Now tries 2 sources:
  // 1. monthlyAttendance collection (batch upload snapshot)
  // 2. Individual attendance records (real-time tracking)
  // Falls back gracefully if either is missing
  ```

#### `lib/types.ts`
- **New Types**:
  ```typescript
  PayrollRecord {
    userId, userName, userEmail
    monthLabel, baseSalary
    presentDays, leaveDays, absentDays, workingDays
    perDaySalary, deductions, netSalary
    generatedAt, generatedBy
  }
  ```

### 2. **Existing Payslip System**

#### `lib/payslipGenerator.ts` ✅
- **Purpose**: Create professional PDF payslips
- **Key Export**:
  ```typescript
  export type PayslipInput {
    employeeName, employeeId, monthLabel
    department, designation, doj
    bankAccount, ifscCode
    monthDays, lopDays, empDays
    basicM, hraM, otherAllowancesM, totalGrossSalaryM
    basicA, hraA, otherAllowancesA, telephoneExpensesA, foodAllowancesA, grossA
    pf, esi, pt, otherDeductions, totalDeduction
    netTotal
  }
  ```
- **Function**: `createPayslipPdfBytes(input: PayslipInput): Promise<Uint8Array>`

### 3. **NEW: Integration Layer**

#### `lib/payrollPayslipIntegration.ts` ⭐
- **Purpose**: Bridge PayrollRecord → PayslipInput conversion
- **Key Functions**:
  ```typescript
  convertPayrollToPayslipInput(payroll, user) → PayslipInput
  getPayslipsForMonth(monthLabel) → PayslipGenerationData[]
  generatePayslipSummary(payslipInput) → Record<string, any>
  ```

- **Why This Layer**:
  - Keeps business logic separate
  - Reusable across different APIs
  - Easy to extend field mappings
  - Maintains backward compatibility

### 4. **Email Service**

#### `lib/emailService.ts`
- **Updated Functions**:
  ```typescript
  sendPayslipEmail(params: PayslipEmailParams) 
    // Now supports:
    // - PDF attachment (pdfBytes)
    // - Structured HTML email
    // - Summary display
  ```

### 5. **API Routes**

#### `POST /api/payroll/generate` (Existing)
- Generates PayrollRecord for all active employees
- Calculates from attendance + leaves + base salary
- Prevents duplicate generation

#### `POST /api/payslips/generate` ⭐ **NEW**
- Converts existing PayrollRecords to PDFs
- Optional: Send to employees via email
- Stores payslips in `payslipUploads` collection

```bash
# Generate payslips for a month (without email)
POST /api/payslips/generate
{
  "year": 2026,
  "month": 1
}

# Generate and send payslips to employees
POST /api/payslips/generate
{
  "year": 2026,
  "month": 1,
  "sendEmail": true
}
```

#### `GET /api/payslips/generate?userId=xxx&monthLabel=xxx`
- Retrieve payroll record for employee
- Shows summary of payslip data

## 🔄 Complete Workflow Example

### Scenario: Generate and Email Payslips for January 2026

```bash
# STEP 1: Generate Payroll (if not already done)
curl -X POST http://localhost:3000/api/payroll/generate \
  -H "Content-Type: application/json" \
  -d '{
    "year": 2026,
    "month": 1
  }'

# Response:
# {
#   "success": true,
#   "monthLabel": "Jan 2026",
#   "generatedCount": 150,
#   "skippedCount": 5,
#   "message": "Successfully generated payroll for 150 employees"
# }

# STEP 2: Generate Payslips and Send Emails
curl -X POST http://localhost:3000/api/payslips/generate \
  -H "Content-Type: application/json" \
  -d '{
    "year": 2026,
    "month": 1,
    "sendEmail": true
  }'

# Response:
# {
#   "success": true,
#   "monthLabel": "Jan 2026",
#   "generatedCount": 150,
#   "failedCount": 0,
#   "payslips": [
#     {
#       "employeeId": "emp123",
#       "employeeName": "John Doe",
#       "status": "success",
#       "pdfSize": 45231
#     },
#     ...
#   ],
#   "emailResults": [
#     {
#       "employeeEmail": "john@company.com",
#       "sent": true
#     },
#     ...
#   ]
# }
```

## 🔐 Data Flow & Transformations

```
Firestore Collections:
┌──────────────────────┐
│   attendance         │  ← Individual punch records
│   leaveRequests      │  ← Approved leave records
│   users              │  ← Employee master data
│   policies           │  ← Holiday settings
└──────────────────────┘
         ↓
     [payrollService]
         ↓
┌──────────────────────┐
│  payrollRecords      │  ← Generated payroll data
│  - baseSalary        │
│  - deductions        │
│  - netSalary         │
│  - etc               │
└──────────────────────┘
         ↓
[payrollPayslipIntegration]
         ↓
    PayslipInput
         ↓
[payslipGenerator.ts]
         ↓
     PDF Bytes
         ↓
┌──────────────────────┐
│  payslipUploads      │  ← Archived payslips
│  [filename]          │
│  {records[], pdf}    │
└──────────────────────┘
```

## 📊 Payroll → Payslip Field Mapping

```typescript
// How PayrollRecord fields map to PayslipInput

PayrollRecord                 →  PayslipInput
├─ userId                    →  employeeId
├─ userName                  →  employeeName
├─ userEmail                 →  (for email only)
├─ monthLabel                →  monthLabel
├─ baseSalary                →  basicM (Master), basicA (Actual)
├─ workingDays               →  monthDays
├─ absentDays                →  lopDays (Loss of Pay)
├─ presentDays + leaveDays   →  empDays
├─ deductions                →  totalDeduction
├─ netSalary                 →  netTotal
└─ [Calculated Fields]
    └─ perDaySalary = baseSalary / workingDays

// User fields (from User model)
├─ role                      →  department
└─ (Extendable for: designation, doj, bankAccount, ifscCode)
```

## ✅ Perfect Sync Checklist

- ✅ **Attendance Integration**: Both monthly snapshots and real-time records
- ✅ **Leave Calculation**: Approved leaves counted correctly
- ✅ **Attendance Calculation**: Present/Absent days calculated
- ✅ **Salary Deduction**: Simple but correct (perDaySalary * absentDays)
- ✅ **PDF Generation**: Uses existing proven payslipGenerator
- ✅ **Email Support**: With PDF attachments
- ✅ **Backward Compatibility**: No breaking changes
- ✅ **Error Handling**: Graceful fallbacks
- ✅ **Logging**: Comprehensive audit trail

## 🚀 Running the Complete Workflow

### Via Scheduler (Automated)
```typescript
// In lib/payrollScheduler.ts
// Runs automatically on last day of month
// 1. Generates payroll
// 2. Generates payslips
// 3. Sends emails (if configured)
```

### Via Manual API
```bash
# 1. Trigger payroll generation
POST /api/payroll/generate

# 2. Trigger payslip generation with email
POST /api/payslips/generate?sendEmail=true

# 3. Verify results
GET /api/payslips (to see generated payslips)
```

## 🔧 Configuration

### Environment Variables
```env
# Email Configuration (for payslip emails)
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=your-email@gmail.com
SMTP_PASS=your-app-password
SMTP_FROM=noreply@company.com

# Cron Job Security
CRON_SECRET=your-secret-token-for-scheduled-jobs
```

### Scheduler Configuration
```typescript
// lib/payrollScheduler.ts
const cronSchedule = "0 18 28-31 * *"; // Last days of month at 6 PM
// Adjust time zone and frequency as needed
```

## 📈 Extensibility

### To Add More Payroll Components (HRA, DA, etc.)

1. **Extend PayrollRecord type**:
   ```typescript
   export interface PayrollRecord {
     // ... existing fields
     hra?: number;
     da?: number;
     bonus?: number;
   }
   ```

2. **Update Integration Mapping**:
   ```typescript
   // In payrollPayslipIntegration.ts
   hraM: payroll.hra || 0,
   otherAllowancesM: payroll.da || 0,
   ```

3. **Update Payroll Calculation**:
   ```typescript
   // In payrollService.ts
   const baseSalary = user.salary;
   const hra = baseSalary * 0.4; // Or fetch from config
   const da = baseSalary * 0.3;
   // ... include in calculation
   ```

### To Add Custom Email Fields

1. **Extend PayslipEmailParams**:
   ```typescript
   interface PayslipEmailParams {
     // ... existing fields
     companyName?: string;
     companyLogo?: string;
   }
   ```

2. **Update Email Template**:
   ```typescript
   const htmlContent = `...${params.companyName}...`
   ```

## 🧪 Testing

### Test Payroll Generation
```bash
# Seed test data first
# Then generate payroll
POST /api/payroll/generate
{
  "year": 2026,
  "month": 1
}

# Verify in Firestore:
# - payrollRecords collection has entries
# - Each has correct calculations
```

### Test Payslip Generation
```bash
# Generate payslips
POST /api/payslips/generate
{
  "year": 2026,
  "month": 1,
  "sendEmail": false
}

# Verify:
# - payslipUploads collection has entries
# - PDFs are generated correctly
# - No errors in logs
```

### Test Email Delivery
```bash
# Check email credentials are set
# Generate with sendEmail: true
POST /api/payslips/generate
{
  "year": 2026,
  "month": 1,
  "sendEmail": true
}

# Verify emails received
# Check logs for status
```

## 🎓 Key Takeaways

✨ **This integration provides:**

1. **Zero Breaking Changes** - All existing payslip features work unchanged
2. **Autonomous Payroll** - No more manual Excel uploads
3. **Perfect PDF Generation** - Uses proven pdf-lib library
4. **Email Distribution** - Seamless payslip delivery
5. **Audit Trail** - Complete history in Firestore
6. **Scalable Architecture** - Easy to extend with more components
7. **Production Ready** - Error handling, logging, and security built-in

---

**Next Steps:**
- Set up SMTP credentials in `.env.local`
- Test payroll generation with sample data
- Verify PDF generation quality
- Run email test if configured
- Deploy scheduler for automated execution

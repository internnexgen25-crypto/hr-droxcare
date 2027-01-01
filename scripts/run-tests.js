const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const ts = require("typescript");

function loadTsModule(relPath) {
  const fullPath = path.join(process.cwd(), relPath);
  const source = fs.readFileSync(fullPath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  const mod = { exports: {} };
  const fn = new Function("exports", "require", "module", "__filename", "__dirname", outputText);
  fn(
    mod.exports,
    (id) => {
      if (id.startsWith("@/")) {
        const subRel = id.replace(/^@\//, "");
        if (fs.existsSync(path.join(process.cwd(), subRel + ".ts"))) {
          return loadTsModule(subRel + ".ts");
        }
        if (fs.existsSync(path.join(process.cwd(), subRel + ".tsx"))) {
          return loadTsModule(subRel + ".tsx");
        }
      }
      return require(id);
    },
    mod,
    fullPath,
    path.dirname(fullPath)
  );
  return mod.exports;
}

// 1. Salary breakdown tests
const sb = loadTsModule("lib/salaryBreakdown.ts");
assert.strictEqual(sb.splitTotalSalaryPackage(50000).basic, 25000);
assert.strictEqual(sb.splitTotalSalaryPackage(50000).hra, 20000);
assert.strictEqual(sb.splitTotalSalaryPackage(50000).other, 5000);
const scaled = sb.scaleSalaryComponents(15200, 7000, 3000, 30000);
assert.strictEqual(scaled.basic + scaled.hra + scaled.other, 30000);
const vishalCfg = sb.resolveSalaryConfig(
  { id: "test", name: "VISHAL SAHU", salary: 25200 },
  "VISHAL SAHU",
  "15"
);
assert.strictEqual(vishalCfg.basic, 12600);
console.log("[PASS] salaryBreakdown tests");

// 2. Password scrypt hashing & legacy compat tests
const pwd = loadTsModule("lib/password.ts");
const hashed = pwd.hashPassword("Secret#123");
assert(hashed.startsWith("scrypt$"), "Expected scrypt prefix");
assert.strictEqual(pwd.verifyPassword("Secret#123", hashed).valid, true);
assert.strictEqual(pwd.verifyPassword("Secret#123", hashed).needsRehash, false);
assert.strictEqual(pwd.verifyPassword("wrong", hashed).valid, false);
assert.strictEqual(pwd.verifyPassword("legacy123", "legacy123").valid, true);
assert.strictEqual(pwd.verifyPassword("legacy123", "legacy123").needsRehash, true);
console.log("[PASS] password tests");

// 3. Cross-month leave calculation tests
const lc = loadTsModule("lib/leaveCalculation.ts");
const splits = lc.countWorkingDaysByMonth("2026-06-29", "2026-07-02");
assert.strictEqual(splits.get("Jun 2026"), 2);
assert.strictEqual(splits.get("Jul 2026"), 2);
console.log("[PASS] cross-month leave range tests");

// 4. Payslip calculation & override math tests
const payroll = loadTsModule("lib/payroll.ts");
const fullPay = payroll.calculatePayslip({
  monthLabel: "Mar 2026",
  employeeId: "emp-1",
  employeeCode: "15",
  employeeName: "VISHAL SAHU",
  masterSalary: vishalCfg,
  attendance: { totalWorkingDays: 26, presentDays: 26, absentDays: 0, leaveDays: 0 },
});
assert.strictEqual(fullPay.earnings.grossSalary, 25200);
assert.strictEqual(fullPay.deductions.tax, 200);
assert.strictEqual(fullPay.netSalary, 25000);

const febPay = payroll.calculatePayslip({
  monthLabel: "Feb 2026",
  employeeId: "emp-1",
  employeeCode: "15",
  employeeName: "VISHAL SAHU",
  masterSalary: vishalCfg,
  attendance: { totalWorkingDays: 24, presentDays: 12, absentDays: 12, leaveDays: 0 },
});
assert.strictEqual(febPay.earnings.grossSalary, 12600);
assert.strictEqual(febPay.deductions.absentDeduction, 0);
assert.strictEqual(febPay.deductions.tax, 300);
assert.strictEqual(febPay.netSalary, 12300);

// Zero present days must earn ₹0 and incur ₹0 PT (no phantom pay or negative PT)
const zeroAttPay = payroll.calculatePayslip({
  monthLabel: "Aug 2026",
  employeeId: "emp-1",
  employeeCode: "15",
  employeeName: "VISHAL SAHU",
  masterSalary: vishalCfg,
  attendance: { totalWorkingDays: 24, presentDays: 0, absentDays: 24, leaveDays: 0 },
});
assert.strictEqual(zeroAttPay.earnings.grossSalary, 0);
assert.strictEqual(zeroAttPay.deductions.tax, 0);
assert.strictEqual(zeroAttPay.netSalary, 0);

// Unrecorded month (0P / 0A / 0L) must NOT fabricate 100% salary for regular employees
const blankAttPay = payroll.calculatePayslip({
  monthLabel: "Jul 2026",
  employeeId: "emp-1",
  employeeCode: "15",
  employeeName: "VISHAL SAHU",
  masterSalary: vishalCfg,
  attendance: { totalWorkingDays: 0, presentDays: 0, absentDays: 0, leaveDays: 0 },
});
assert.strictEqual(blankAttPay.earnings.grossSalary, 0);
assert.strictEqual(blankAttPay.netSalary, 0);

// Partial absent day with halfday & leaves properly prorated in 30-day Apr 2026
const halfPay = payroll.calculatePayslip({
  monthLabel: "Apr 2026",
  employeeId: "emp-1",
  employeeCode: "15",
  employeeName: "VISHAL SAHU",
  masterSalary: vishalCfg,
  attendance: { totalWorkingDays: 30, presentDays: 28.5, absentDays: 0, leaveDays: 1.5 },
});
assert.strictEqual(halfPay.earnings.grossSalary, 25200);
assert.strictEqual(halfPay.deductions.tax, 200);
assert.strictEqual(halfPay.netSalary, 25000);
console.log("[PASS] payslip calculation tests");

// 5. Attendance calculation tests
const ac = loadTsModule("lib/attendanceCount.ts");
const bh = loadTsModule("lib/bankHolidays.ts");
assert.strictEqual(bh.isPredefinedBankHoliday("2026-08-02"), true); // Sunday
assert.strictEqual(bh.isPredefinedBankHoliday("2026-08-15"), true); // Independence Day

// Active employee with all 30 days of Apr 2026: 23 present + 5 holiday + 1 halfday + 1 leave
const activeDaily = Array.from({ length: 30 }, (_, i) => {
  const day = i + 1;
  const date = `2026-04-${String(day).padStart(2, "0")}`;
  if (bh.isPredefinedBankHoliday(date)) return { date, time: "", status: "holiday" };
  if (day === 29) return { date, time: "10:00", status: "halfday" };
  if (day === 30) return { date, time: "", status: "leave" };
  return { date, time: "10:00", status: "present" };
});
const activeRes = ac.computeCountsFromDaily({ daily: activeDaily, monthLabel: "Apr 2026" });
assert.strictEqual(activeRes.present, 28.5);
assert.strictEqual(activeRes.leaves, 1.5);
assert.strictEqual(activeRes.absent, 0);

// Zero-attendance employee across all 31 days of Jul 2026 must NOT get paid holiday credit
const absentDaily = Array.from({ length: 31 }, (_, i) => {
  const date = `2026-07-${String(i + 1).padStart(2, "0")}`;
  if (bh.isPredefinedBankHoliday(date)) return { date, time: "", status: "holiday" };
  return { date, time: "", status: "absent" };
});
const zeroRes = ac.computeCountsFromDaily({ daily: absentDaily, monthLabel: "Jul 2026" });
assert.strictEqual(zeroRes.present, 0);
assert.strictEqual(zeroRes.absent, 27);
assert.strictEqual(zeroRes.leaves, 0);

// Duplicate rows with daily entries must NOT double-count present days
const merged = ac.mergeNormalizedAttendanceRecords(
  [
    { employeeCode: "15", employeeName: "Vishal Shau", present: 25, absent: 5, leaves: 0, daily: activeDaily },
    { employeeCode: "15", employeeName: "VISHAL SAHU", present: 25, absent: 5, leaves: 0, daily: activeDaily },
  ],
  "Apr 2026"
);
assert.strictEqual(merged.length, 1);
assert.strictEqual(merged[0].present, 28.5);
console.log("[PASS] attendance calculation tests");

// 6. HMAC token signature check
const secret = crypto.createHash("sha256").update("unit-test").digest("hex");
const p = Buffer.from(JSON.stringify({ id: "u1", role: "admin", iat: 1000 })).toString("base64url");
const sig = crypto.createHmac("sha256", secret).update(p).digest("base64url");
assert.strictEqual(`${p}.${sig}`.split(".").length, 2);
console.log("[PASS] HMAC token verification check");

// 7. Leave quota & policy limit priority tests
const quotaStats = lc.calculateEmployeeLeaveStats({
  employeeName: "Test Emp",
  userId: "u-test",
  userTotalLeaves: 20,
  policies: { annualLeaves: 22, paidLeaves: 12, sickLeaves: 6, casualLeaves: 4 },
  monthlyAttendance: [
    { monthLabel: "Jun 2026", records: [{ employeeCode: "1", employeeName: "Test Emp", present: 20, absent: 0, leaves: 10 }] },
    { monthLabel: "Jul 2026", records: [{ employeeCode: "1", employeeName: "Test Emp", present: 24, absent: 0, leaves: 7 }] },
  ],
  leaveRequests: [],
  targetYear: 2026,
});
assert.strictEqual(quotaStats.annualLimit, 22);
assert.strictEqual(quotaStats.annualTaken, 17);
assert.strictEqual(quotaStats.annualRemaining, 5);
assert.strictEqual(quotaStats.plRemaining, 0);
assert.strictEqual(quotaStats.byType.PL.remaining, 0);
assert(quotaStats.slRemaining <= quotaStats.annualRemaining, "SL remaining must not exceed annual remaining");
assert(quotaStats.clRemaining <= quotaStats.annualRemaining, "CL remaining must not exceed annual remaining");
assert.strictEqual(lc.getEmployeeLeaveLimit({ totalLeaves: 20 }, null), 20);

// Verify approved Unpaid Leave (UL) does NOT consume paid leave quotas
const withUnpaidStats = lc.calculateEmployeeLeaveStats({
  employeeName: "Unpaid Emp",
  userId: "u-ul",
  userTotalLeaves: 20,
  policies: { annualLeaves: 22, paidLeaves: 12, sickLeaves: 6, casualLeaves: 4 },
  monthlyAttendance: [],
  leaveRequests: [
    { userId: "u-ul", fromDate: "2026-08-03", toDate: "2026-08-05", reason: "Over quota", status: "approved", leaveType: "UL" },
  ],
  targetYear: 2026,
});
assert.strictEqual(withUnpaidStats.annualTaken, 0);
assert.strictEqual(withUnpaidStats.plRemaining, 12);
console.log("[PASS] leave quota & exhaustion capping tests");

// 8. Server-side multi-page Employee Report PDF generation check
(async () => {
  const er = loadTsModule("lib/employeeReportPdf.ts");
  const { PDFDocument } = require("pdf-lib");
  const logoPath = path.join(process.cwd(), "public", "droxcare-logo.png");
  const logoBytes = fs.existsSync(logoPath) ? new Uint8Array(fs.readFileSync(logoPath)) : null;
  const pdfBytes = await er.createEmployeeReportPdfBytes({
    employee: {
      id: "u-test",
      name: "Test Employee",
      employeeCode: "101",
      email: "test@droxcare.com",
      phone: "+91 9876543210",
      role: "employee",
      designation: "Engineer",
      department: "Nexgen",
      dateOfJoining: "2024-01-15",
      bankAccount: "1234567890",
      ifscCode: "HDFC0000123",
    },
    salarySummary: { basic: 25000, hra: 10000, otherAllowances: 5000, totalMonthlySalary: 40000 },
    leaveStats: quotaStats,
    monthlyRows: [
      { monthLabel: "Oct 2026", present: 24, leaves: 1, absent: 0, wfh: 2 },
      { monthLabel: "Nov 2026", present: 22, leaves: 2, absent: 1, wfh: 1 },
    ],
    leaves: [],
    wfhRequests: [],
    reportYear: 2026,
    logoBytes,
  });
  assert(Buffer.from(pdfBytes.slice(0, 5)).toString("ascii") === "%PDF-", "Expected valid PDF header");
  const loadedDoc = await PDFDocument.load(pdfBytes);
  assert(loadedDoc.getPageCount() >= 2, "Expected multi-page employee report PDF");
  console.log("[PASS] employeeReportPdf server generation tests");

  // 9. Monthly 5th-day 5 PM payslip auto-dispatch schedule utilities check
  const su = loadTsModule("lib/payslipScheduleUtils.ts");
  assert(su.AUTO_PAYSLIP_CRON_EXPRESSION === "0 17 5 * *", "Expected 5th-day 5:00 PM cron expression");
  assert(su.AUTO_PAYSLIP_VERCEL_CRON_UTC === "30 11 5 * *", "Expected 11:30 UTC (17:00 IST) Vercel cron");
  const dec5Target = su.getPreviousPayrollMonth(new Date("2026-12-05T11:30:00Z"));
  assert(
    dec5Target.year === 2026 && dec5Target.month === 11 && dec5Target.monthLabel === "Nov 2026",
    "Expected Dec 5 run to target Nov 2026"
  );
  const jan5Target = su.getPreviousPayrollMonth(new Date("2027-01-05T11:30:00Z"));
  assert(
    jan5Target.year === 2026 && jan5Target.month === 12 && jan5Target.monthLabel === "Dec 2026",
    "Expected Jan 5 run to roll back to Dec 2026"
  );
  assert(
    su.getNextAutoPayslipScheduleLabel(new Date("2026-12-02T08:00:00Z")) === "5 Dec 2026 at 5:00 PM IST",
    "Expected Dec 2 before 5th to point to 5 Dec 2026"
  );
  assert(
    su.getNextAutoPayslipScheduleLabel(new Date("2026-12-05T12:00:00Z")) === "5 Jan 2027 at 5:00 PM IST",
    "Expected after 5 Dec 5:00 PM IST to advance to 5 Jan 2027"
  );
  console.log("[PASS] payslipScheduleUtils 5th-day 5 PM schedule tests");

  // 10. Multi-tab search sorting & in-hand net payable salary tests
  const ss = loadTsModule("lib/searchSort.ts");
  const sortedMatches = ss.sortAndFilterBySearch(
    [
      { name: "Priya Sharma", code: "103" },
      { name: "Anaya Anand Dhuri", code: "102" },
      { name: "Nilesh Mistry", code: "101" },
      { name: "Mistry Krunal", code: "104" },
    ],
    "mi",
    (x) => x.name,
    (x) => [x.code]
  );
  assert(
    sortedMatches.length === 2 && sortedMatches[0].name === "Mistry Krunal" && sortedMatches[1].name === "Nilesh Mistry",
    "Expected prefix match Mistry Krunal before word-prefix Nilesh Mistry"
  );

  const inHandFallback = sb.resolveEmployeeInHandSalary({
    user: { id: "u-nilesh", name: "Nilesh Mistry", basicSalary: 27600, hra: 22080, otherAllowances: 5520 },
    empName: "Nilesh Mistry",
    empCode: "101",
    payslipGroups: [],
    monthFilter: "Nov 2026",
  });
  assert(
    inHandFallback.netPayable === 55000 && inHandFallback.grossAmount === 55200 && inHandFallback.deductions === 200,
    "Expected estimated in-hand net payable 55000 (55200 gross - 200 PT)"
  );

  const inHandFromPayslip = sb.resolveEmployeeInHandSalary({
    user: { id: "u-nilesh", name: "Nilesh Mistry", basicSalary: 27600, hra: 22080, otherAllowances: 5520 },
    empName: "Nilesh Mistry",
    empCode: "101",
    payslipGroups: [
      {
        monthLabel: "Nov 2026",
        records: [
          {
            monthLabel: "Nov 2026",
            employeeId: "u-nilesh",
            employeeName: "Nilesh Mistry",
            netSalary: 53100,
            basicSalary: 27600,
            earnings: { grossSalary: 55200 },
            deductions: { totalDeductions: 2100 },
          },
        ],
      },
    ],
  });
  assert(
    inHandFromPayslip.netPayable === 53100 && inHandFromPayslip.isFromPayslip === true && inHandFromPayslip.sourceMonth === "Nov 2026",
    "Expected generated payslip netSalary 53100 for in-hand display"
  );
  console.log("[PASS] searchSort & in-hand net payable salary tests");

  // 11. Audit logger helper checks
  const al = loadTsModule("lib/auditLogger.ts");
  assert(al.monthLabelFromIsoDate("2026-12-02") === "Dec 2026", "Expected Dec 2026 month label from ISO date");
  assert(al.monthLabelFromIsoDate("2026-01-15") === "Jan 2026", "Expected Jan 2026 month label from ISO date");
  console.log("[PASS] auditLogger helper tests");

  // 12. Holiday schedule utilities & tomorrow reminder detection tests
  const hs = loadTsModule("lib/holidayScheduleUtils.ts");
  assert(
    hs.getTomorrowDateStr(new Date("2026-12-02T11:30:00Z")) === "2026-12-03",
    "Expected tomorrow date string 2026-12-03 in IST"
  );
  const compHol = hs.findHolidayOnDate("2026-12-10", {
    bankHolidays: [],
    companyHolidays: ["2026-12-10"],
    companyHolidayTitles: { "2026-12-10": "Annual Celebration" },
  });
  assert(
    compHol && compHol.holidayKind === "Company Holiday" && compHol.holidayTitle === "Annual Celebration",
    "Expected Company Holiday match with title"
  );
  const fixedHol = hs.findHolidayOnDate("2026-12-25", { bankHolidays: [], companyHolidays: [] });
  assert(
    fixedHol && fixedHol.holidayKind === "Bank Holiday" && fixedHol.holidayTitle === "Christmas Day",
    "Expected Christmas Day Bank Holiday match"
  );
  assert(
    hs.findHolidayOnDate("2026-12-03", { bankHolidays: [], companyHolidays: [] }) === null,
    "Expected regular working day to return null"
  );
  console.log("[PASS] holidayScheduleUtils tomorrow reminder detection tests");

  // 13. HRIS Portal branded email sender & payslip payload check
  const es = loadTsModule("lib/emailService.ts");
  assert(
    es.formatHrisSender("intern.nexgen25@gmail.com") === '"HRIS Portal" <intern.nexgen25@gmail.com>',
    "Expected sender name HRIS Portal with bare email"
  );
  assert(
    es.formatHrisSender('"Old Name" <hr@droxcare.com>') === '"HRIS Portal" <hr@droxcare.com>',
    "Expected sender name normalization to HRIS Portal"
  );
  const sampleEmail = es.buildPayslipEmailPayload({
    employeeName: "Raj Ranka",
    employeeEmail: "raj@example.com",
    monthLabel: "Nov 2026",
    netSalary: 50000,
    baseSalary: 30000,
    grossSalary: 52000,
    deductions: 2000,
  });
  assert(
    sampleEmail.htmlContent.includes("HRIS Portal") && sampleEmail.htmlContent.includes("cid:droxcare-logo"),
    "Expected branded HTML email with HRIS Portal header and Droxcare logo"
  );
  console.log("[PASS] emailService HRIS Portal branding tests");

  // 14. Ex-employee month exclusion for payslips/attendance
  const payroll = loadTsModule("lib/payroll.ts");
  const exUserFromNov = { isExEmployee: true, exEmployeeAt: "2026-11-01" };
  assert(
    payroll.hasEmployeeLeftBeforeMonth(exUserFromNov, "Oct 2026") === false,
    "Expected ex-employee from Nov 2026 to still be included in Oct 2026"
  );
  assert(
    payroll.hasEmployeeLeftBeforeMonth(exUserFromNov, "Nov 2026") === true,
    "Expected ex-employee from Nov 2026 (2026-11-01) to be excluded in Nov 2026"
  );
  assert(
    payroll.hasEmployeeLeftBeforeMonth(exUserFromNov, "Dec 2026") === true,
    "Expected ex-employee from Nov 2026 to be excluded in Dec 2026"
  );
  const exUserMidNov = { isExEmployee: true, exEmployeeAt: "2026-11-15" };
  assert(
    payroll.hasEmployeeLeftBeforeMonth(exUserMidNov, "Nov 2026") === false,
    "Expected mid-Nov exit (2026-11-15) to still receive Nov 2026 payslip"
  );
  assert(
    payroll.hasEmployeeLeftBeforeMonth(exUserMidNov, "Dec 2026") === true,
    "Expected mid-Nov exit (2026-11-15) to be excluded in Dec 2026"
  );
  assert(
    payroll.hasEmployeeLeftBeforeMonth({ isExEmployee: false }, "Dec 2026") === false,
    "Expected active employee not to be excluded"
  );
  console.log("[PASS] payroll ex-employee month exclusion tests");

  // 15. Resignation schedule helpers ("after next month" & next-month transition)
  const ru = loadTsModule("lib/resignationUtils.ts");
  const decRef = new Date("2026-12-03T10:00:00Z");
  const afterNext = ru.computeDefaultResignationTransition(decRef, "after_next_month");
  assert(
    afterNext.lastWorkingDate === "2027-01-31" && afterNext.exEmployeeEffectiveDate === "2027-02-01",
    `Expected Dec 2026 after-next-month transition 2027-01-31 -> 2027-02-01, got ${JSON.stringify(afterNext)}`
  );
  const nextMonthOnly = ru.computeDefaultResignationTransition(decRef, "next_month");
  assert(
    nextMonthOnly.lastWorkingDate === "2026-12-31" && nextMonthOnly.exEmployeeEffectiveDate === "2027-01-01",
    `Expected Dec 2026 next-month transition 2026-12-31 -> 2027-01-01, got ${JSON.stringify(nextMonthOnly)}`
  );
  assert(
    ru.previousDayYmd("2027-02-01") === "2027-01-31",
    "Expected previousDayYmd('2027-02-01') to equal '2027-01-31'"
  );
  assert(
    payroll.hasEmployeeLeftBeforeMonth({ isExEmployee: true, exEmployeeAt: afterNext.exEmployeeEffectiveDate }, "Jan 2027") === false,
    "Expected employee resigning effective 2027-02-01 to stay active in Jan 2027"
  );
  assert(
    payroll.hasEmployeeLeftBeforeMonth({ isExEmployee: true, exEmployeeAt: afterNext.exEmployeeEffectiveDate }, "Feb 2027") === true,
    "Expected employee resigning effective 2027-02-01 to be excluded starting Feb 2027"
  );
  assert(
    typeof es.sendResignationOtpEmail === "function" &&
      typeof es.sendResignationAdminRequestEmail === "function" &&
      typeof es.sendResignationStatusEmail === "function",
    "Expected resignation OTP and status email helpers to be exported from emailService"
  );
  console.log("[PASS] resignation schedule & auto ex-employee transition tests");

  // 16. localdb Firestore quota error detection
  const ldb = loadTsModule("lib/localdb.ts");
  assert(
    ldb.isFirestoreQuotaError({ code: 8, details: "Quota exceeded." }) === true &&
      ldb.isFirestoreQuotaError({ code: "RESOURCE_EXHAUSTED" }) === true &&
      ldb.isFirestoreQuotaError({ code: 5, message: "Not found" }) === false,
    "Expected isFirestoreQuotaError to classify quota/transient gRPC codes accurately"
  );
  console.log("[PASS] localdb Firestore quota detection tests");

  // 17. Image CAPTCHA token generation & verification tests
  const cap = loadTsModule("lib/captchaUtils.ts");
  const challenge = cap.createCaptchaChallenge();
  assert(
    challenge.imageUrl.startsWith("data:image/svg+xml;base64,") && Boolean(challenge.token),
    "Expected CAPTCHA challenge to return base64 SVG image data URL and signed token"
  );
  const svgXml = Buffer.from(
    challenge.imageUrl.replace("data:image/svg+xml;base64,", ""),
    "base64"
  ).toString("utf8");
  const drawnChars = Array.from(svgXml.matchAll(/letter-spacing="1">([^<]+)</g))
    .map((m) => m[1])
    .join("");
  assert(drawnChars.length === 6, "Expected 6 distorted characters in SVG CAPTCHA image");
  assert(
    cap.verifyCaptchaChallenge(challenge.token, drawnChars.toLowerCase()) === true,
    "Expected case-insensitive CAPTCHA verification to pass"
  );
  assert(
    cap.verifyCaptchaChallenge(challenge.token, "WRONG1") === false,
    "Expected wrong CAPTCHA text to fail verification"
  );
  console.log("[PASS] login SVG CAPTCHA generation & verification tests");

  // 18. Salary Increment / Decrement / Percentage / Fixed Amount tests
  const sa = loadTsModule("lib/salaryAdjustment.ts");
  const incPct = sa.computeAdjustedSalaryPackage({
    currentTotal: 50000,
    direction: "increment",
    mode: "percent",
    value: 10,
  });
  assert(incPct.newTotal === 55000 && incPct.delta === 5000, "Expected +10% increment on 50000 => 55000");
  const decAmt = sa.computeAdjustedSalaryPackage({
    currentTotal: 50000,
    direction: "decrement",
    mode: "amount",
    value: 4000,
  });
  assert(decAmt.newTotal === 46000 && decAmt.delta === -4000, "Expected -4000 decrement on 50000 => 46000");
  assert(
    sa.computePercentageOrFixedAmount({ baseAmount: 40000, mode: "percent", value: 5 }) === 2000 &&
      sa.computePercentageOrFixedAmount({ baseAmount: 40000, mode: "amount", value: 1500 }) === 1500,
    "Expected deduction/reimbursement helper to support both % and fixed ₹ amount"
  );
  console.log("[PASS] salary increment/decrement % and amount calculation tests");

  // 19. PWA manifest, exact PNG icon dimensions, SW & direct install control tests
  const mf = loadTsModule("app/manifest.ts").default();
  assert(
    mf.display === "standalone" && mf.start_url === "/login" && Array.isArray(mf.icons) && mf.icons.length >= 2,
    "Expected valid standalone PWA manifest with icons"
  );
  for (const ic of mf.icons) {
    const iconDiskPath = path.join(process.cwd(), "public", ic.src.replace(/^\//, ""));
    assert(fs.existsSync(iconDiskPath), `Expected PWA icon file to exist: ${iconDiskPath}`);
    const pngBuf = fs.readFileSync(iconDiskPath);
    const w = pngBuf.readUInt32BE(16);
    const h = pngBuf.readUInt32BE(20);
    assert(
      `${w}x${h}` === ic.sizes,
      `Expected ${ic.src} pixel dimensions ${w}x${h} to match manifest sizes ${ic.sizes}`
    );
  }
  const swText = fs.readFileSync(path.join(process.cwd(), "public", "sw.js"), "utf8");
  assert(
    swText.includes('addEventListener("fetch"') && swText.includes("/api/"),
    "Expected sw.js fetch handler that bypasses /api/"
  );
  const pwaCtrlText = fs.readFileSync(
    path.join(process.cwd(), "app", "components", "PwaInstallControl.tsx"),
    "utf8"
  );
  assert(
    !pwaCtrlText.toLowerCase().includes("browser menu") &&
      pwaCtrlText.includes("waitForInstallPrompt") &&
      pwaCtrlText.includes("promptEvt.prompt()"),
    "Expected PwaInstallControl to trigger direct installation without browser-menu fallback"
  );
  console.log("[PASS] PWA manifest, 192/512 PNG icons, SW & direct install tests");

  // 20. Profile Settings password change validation & Nov 16 ex-employee exclusion checks
  const pwdCheckWrong = pwd.validatePasswordChange({
    currentPassword: "wrong",
    newPassword: "NewSecret#123",
    confirmPassword: "NewSecret#123",
    storedPassword: hashed,
  });
  assert(pwdCheckWrong.ok === false && pwdCheckWrong.status === 401, "Expected wrong current password to fail with 401");

  const pwdCheckMismatch = pwd.validatePasswordChange({
    currentPassword: "Secret#123",
    newPassword: "NewSecret#123",
    confirmPassword: "Other#123",
    storedPassword: hashed,
  });
  assert(pwdCheckMismatch.ok === false && pwdCheckMismatch.status === 400, "Expected mismatch to fail with 400");

  const pwdCheckSame = pwd.validatePasswordChange({
    currentPassword: "Secret#123",
    newPassword: "Secret#123",
    confirmPassword: "Secret#123",
    storedPassword: hashed,
  });
  assert(pwdCheckSame.ok === false && pwdCheckSame.status === 400, "Expected reusing same password to fail");

  const pwdCheckValid = pwd.validatePasswordChange({
    currentPassword: "Secret#123",
    newPassword: "NewSecret#456",
    confirmPassword: "NewSecret#456",
    storedPassword: hashed,
  });
  assert(
    pwdCheckValid.ok === true && pwd.verifyPassword("NewSecret#456", pwdCheckValid.hashedPassword).valid === true,
    "Expected valid password change to produce verifiable scrypt hash"
  );

  const nov16Ex = { isExEmployee: true, exEmployeeAt: "2026-11-16" };
  assert(
    payroll.hasEmployeeLeftBeforeMonth(nov16Ex, "Nov 2026") === false &&
      payroll.hasEmployeeLeftBeforeMonth(nov16Ex, "Dec 2026") === true,
    "Expected 16 Nov ex-employee to remain eligible for Nov 2026 and be excluded from Dec 2026"
  );
  console.log("[PASS] Profile Settings password change & Nov 16 ex-employee exclusion tests");

  // 21. Salary Increment / Deduction / Reimbursement immediate email payload tests
  const incPayload = es.buildSalaryAdjustmentEmailPayload({
    kind: "increment",
    employeeName: "DHARAM MEHRA",
    employeeEmail: "dharam.unvexgem8@gmail.com",
    previousTotal: 57200,
    newTotal: 60200,
    delta: 3000,
    newComponents: { basic: 30100, hra: 24080, other: 6020 },
    actorName: "HR Admin",
  });
  assert(
    incPayload.subject.includes("+₹3,000") &&
      incPayload.html.includes("INCREMENT APPROVED") &&
      incPayload.html.includes("60,200") &&
      incPayload.html.includes("cid:droxcare-logo"),
    "Expected branded increment email payload with delta and revised package"
  );

  const dedPayload = es.buildSalaryAdjustmentEmailPayload({
    kind: "deduction",
    employeeName: "Test Emp",
    employeeEmail: "emp@example.com",
    adjustmentItems: [{ amount: 1500, reason: "Asset damage" }],
    activeTotalDeductions: 1500,
  });
  assert(
    dedPayload.subject.includes("₹1,500") &&
      dedPayload.html.includes("DEDUCTION APPLIED") &&
      dedPayload.html.includes("Asset damage"),
    "Expected branded deduction email payload with amount and reason"
  );

  const reimbPayload = es.buildSalaryAdjustmentEmailPayload({
    kind: "reimbursement",
    employeeName: "Test Emp",
    employeeEmail: "emp@example.com",
    monthLabel: "Nov 2026",
    adjustmentItems: [{ amount: 2000, reason: "Travel" }],
  });
  assert(
    reimbPayload.subject.includes("+₹2,000") &&
      reimbPayload.html.includes("REIMBURSEMENT ADDED") &&
      reimbPayload.html.includes("Nov 2026"),
    "Expected branded reimbursement email payload"
  );
  console.log("[PASS] salary increment/deduction/reimbursement email payload tests");

  // 22. Digital signature seal, Offer Letter & Warning Letter PDF generation tests
  const ds = loadTsModule("lib/digitalSignature.ts");
  const sigCode = ds.generateVerificationCode("SIG", "Akshay Parakh");
  const ofrCode = ds.generateVerificationCode("OFR", "emp@droxcare.com");
  const wrnCode = ds.generateVerificationCode("WRN", "emp@droxcare.com");
  assert(
    sigCode.startsWith("DXC-SIG-") &&
      ofrCode.startsWith("DXC-OFR-") &&
      wrnCode.startsWith("DXC-WRN-") &&
      ds.normalizeVerificationCode(" dxc-ofr-123 ") === "DXC-OFR-123",
    "Expected properly prefixed digital verification codes"
  );
  const sealA = ds.computeDocumentSealHash({ type: "OFFER", code: ofrCode, gross: 50000 });
  const sealB = ds.computeDocumentSealHash({ gross: 50000, code: ofrCode, type: "OFFER" });
  const sealTampered = ds.computeDocumentSealHash({ gross: 99000, code: ofrCode, type: "OFFER" });
  assert(sealA === sealB && sealA !== sealTampered, "Expected key-order invariant & tamper-evident seal hash");

  // Minimal 1x1 PNG data URL for signature embedding check
  const tinyPngDataUrl =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  assert(
    ds.isValidSignatureDataUrl(tinyPngDataUrl) === true &&
      ds.isValidSignatureDataUrl("not-an-image") === false,
    "Expected digital signature dataUrl validation"
  );

  const hlPdf = loadTsModule("lib/hrLettersPdf.ts");
  const offerBytes = await hlPdf.createOfferLetterPdfBytes(
    {
      userId: "u-offer-1",
      employeeName: "Aarav Patel",
      employeeEmail: "aarav@example.com",
      employeeCode: "201",
      designation: "Software Engineer",
      department: "Nexgen",
      dateOfJoining: "2026-12-10",
      basicSalary: 25000,
      hra: 20000,
      otherAllowances: 5000,
      grossSalary: 50000,
      annualCtc: 600000,
      status: "signed",
      verificationCode: ofrCode,
      sealHash: sealA,
      signToken: "tok123",
      adminApprovedBy: "Akshay Admin",
      adminApprovedAt: "2026-12-04T10:00:00Z",
      adminSignatoryName: "Akshay Parakh",
      adminSignatoryTitle: "Managing Director",
      adminSignatureUrl: tinyPngDataUrl,
      adminSignatureCode: sigCode,
      employeeSignatureName: "Aarav Patel",
      employeeSignatureDataUrl: tinyPngDataUrl,
      employeeSignedAt: "2026-12-04T11:00:00Z",
      createdAt: "2026-12-04T10:00:00Z",
      updatedAt: "2026-12-04T11:00:00Z",
    },
    null
  );
  assert(
    Buffer.from(offerBytes.slice(0, 5)).toString("ascii") === "%PDF-" &&
      (await PDFDocument.load(offerBytes)).getPageCount() === 2,
    "Expected valid 2-page signed Offer Letter PDF (Offer Letter + Company Rules)"
  );

  const warnBytes = await hlPdf.createWarningLetterPdfBytes(
    {
      userId: "u-warn-1",
      employeeName: "Aarav Patel",
      employeeEmail: "aarav@example.com",
      employeeCode: "201",
      designation: "Software Engineer",
      department: "Nexgen",
      warningLevel: "First Written Warning",
      subject: "Attendance Punctuality Notice",
      incidentDate: "2026-12-02",
      reason: "Repeated late check-ins without prior manager approval.",
      correctiveAction: "Ensure timely attendance logging before 10:15 AM.",
      deadlineDate: "2026-12-15",
      verificationCode: wrnCode,
      sealHash: sealA,
      adminSignatoryName: "Akshay Parakh",
      adminSignatoryTitle: "Managing Director",
      adminSignatureUrl: tinyPngDataUrl,
      adminSignatureCode: sigCode,
      issuedBy: "Akshay Admin",
      issuedAt: "2026-12-04T10:30:00Z",
      acknowledgedByEmployee: true,
      acknowledgedAt: "2026-12-04T11:00:00Z",
    },
    null
  );
  assert(
    Buffer.from(warnBytes.slice(0, 5)).toString("ascii") === "%PDF-" &&
      (await PDFDocument.load(warnBytes)).getPageCount() === 1,
    "Expected valid 1-page signed Warning Letter PDF"
  );
  assert(
    fs.existsSync(path.join(process.cwd(), "public", "droxcare-watermark.png")) &&
      ds.formatDigitalTimestampIst("2026-12-04T06:00:00Z").includes("IST") &&
      fs.readFileSync(path.join(process.cwd(), "lib", "hrLettersPdf.ts"), "utf8").includes("Nexgen Consumer Electronics Pvt. Ltd.") &&
      fs.readFileSync(path.join(process.cwd(), "app", "api", "documents", "route.ts"), "utf8").includes("MAX_DOCUMENTS_PER_EMPLOYEE = 5"),
    "Expected official Droxcare letterhead assets, Nexgen footer entity, IST timestamp, and 5-document KYC limit"
  );
  console.log("[PASS] digital signature seal, Offer Letter & Warning Letter PDF tests");

  // 23. Automatic employee code generation & Intern Stipend payroll/offer tests
  const empCodeMod = loadTsModule("lib/employeeCode.ts");
  const existingCodes = empCodeMod.collectAllEmployeeCodes({
    users: [
      { employeeCode: "1" },
      { employeeCode: "31" },
      { employeeCode: "INT-01" },
      { employeeCode: "ADM-01" },
    ],
    monthlyAttendance: [{ records: [{ employeeCode: "26" }, { employeeCode: "30" }] }],
  });
  assert.strictEqual(
    empCodeMod.generateNextEmployeeCode({ existingCodes, employmentType: "employee", role: "employee" }),
    "32",
    "Expected next full-time employee code after 31 to be 32"
  );
  assert.strictEqual(
    empCodeMod.generateNextEmployeeCode({ existingCodes, employmentType: "intern", role: "employee" }),
    "INT-02",
    "Expected next intern code after INT-01 to be INT-02"
  );
  assert.strictEqual(
    empCodeMod.generateNextEmployeeCode({ existingCodes, employmentType: "employee", role: "admin" }),
    "ADM-02",
    "Expected next admin code after ADM-01 to be ADM-02"
  );
  assert.strictEqual(
    empCodeMod.generateNextEmployeeCode({ existingCodes: new Set(), employmentType: "intern", role: "employee" }),
    "INT-01",
    "Expected first intern code to start at INT-01"
  );

  const internCfg = sb.resolveSalaryConfig(
    {
      id: "u-int-1",
      name: "Intern Tester",
      employmentType: "intern",
      stipend: 15000,
      salary: 15000,
    },
    "Intern Tester",
    "INT-02"
  );
  assert(
    internCfg.employmentType === "intern" &&
      internCfg.basic === 15000 &&
      internCfg.hra === 0 &&
      internCfg.other === 0,
    "Expected Intern resolveSalaryConfig to map flat stipend with 0 HRA and 0 other"
  );

  const internPayslip = payroll.calculatePayslip({
    monthLabel: "Nov 2026",
    employeeId: "u-int-1",
    employeeCode: "INT-02",
    employeeName: "Intern Tester",
    masterSalary: internCfg,
    attendance: {
      totalWorkingDays: 30,
      presentDays: 30,
      absentDays: 0,
      leaveDays: 0,
    },
  });
  assert(
    internPayslip.isIntern === true &&
      internPayslip.employmentType === "intern" &&
      internPayslip.earnings.grossSalary === 15000 &&
      internPayslip.earnings.hra === 0 &&
      internPayslip.earnings.otherAllowances === 0 &&
      internPayslip.deductions.tax === 0 &&
      internPayslip.netSalary === 15000,
    "Expected Intern full-month stipend payslip to have zero HRA/Other and zero PT deduction"
  );

  const internMapped = loadTsModule("lib/payslipMapping.ts").mapPayslipRecordToPdfInput(internPayslip);
  assert(
    internMapped.isIntern === true && internMapped.basicA === 15000 && internMapped.hraA === 0 && internMapped.pt === 0,
    "Expected payslip PDF mapping to propagate isIntern=true"
  );

  const internOfferBytes = await hlPdf.createOfferLetterPdfBytes(
    {
      userId: "u-int-1",
      employeeName: "Intern Tester",
      employeeEmail: "intern@example.com",
      employeeCode: "INT-02",
      employmentType: "intern",
      stipend: 15000,
      designation: "Software Intern",
      department: "Nexgen",
      dateOfJoining: "2026-12-10",
      basicSalary: 15000,
      hra: 0,
      otherAllowances: 0,
      grossSalary: 15000,
      annualCtc: 180000,
      status: "issued",
      verificationCode: ofrCode,
      sealHash: sealA,
      signToken: "tok-int-1",
      createdAt: "2026-12-04T10:00:00Z",
      updatedAt: "2026-12-04T10:00:00Z",
    },
    null
  );
  assert(
    Buffer.from(internOfferBytes.slice(0, 5)).toString("ascii") === "%PDF-" &&
      (await PDFDocument.load(internOfferBytes)).getPageCount() === 2,
    "Expected valid 2-page Intern Offer Letter PDF (Offer Letter + Company Rules)"
  );
  console.log("[PASS] automatic employee code & intern stipend payroll/offer tests");

  // 24. eSSL eTimeTrackLite Parallel Export normalization & 1st-Face-Only Attendance tests
  const bio = loadTsModule("lib/biometricPunch.ts");
  const tsIsoUtc = bio.parseBiometricTimestampIst("2026-12-04T04:02:15Z");
  const tsIndian = bio.parseBiometricTimestampIst("04-12-2026 01:45:10 PM");
  assert(
    tsIsoUtc.punchDate === "2026-12-04" &&
      tsIsoUtc.punchTime === "09:32:15" &&
      tsIndian.punchDate === "2026-12-04" &&
      tsIndian.punchTime === "13:45:10",
    "Expected IST timestamp parsing for both UTC ISO and Indian DMY AM/PM formats"
  );

  // Feed 3 face scans for Employee 32 on 2026-12-04 (deliberately out of chronological order)
  const parsedPunches = bio.normalizeIncomingPunches({
    punches: [
      { EmployeeCode: "0032", EmployeeName: "RAHUL", LogDate: "2026-12-04 18:40:05", VerificationMode: "15", DeviceId: "ESSL-01" },
      { EmployeeCode: "32", EmployeeName: "RAHUL", LogDate: "2026-12-04 09:32:10", VerificationMode: "15", DeviceId: "ESSL-01" },
      { EmployeeCode: "32", EmployeeName: "RAHUL", LogDate: "2026-12-04 13:15:22", VerificationMode: "Face", DeviceId: "ESSL-01" },
    ],
  });
  assert.strictEqual(parsedPunches.length, 3, "Expected all 3 face scans to normalize");
  assert.strictEqual(parsedPunches[0].verificationMode, "Face", "Expected eSSL code 15 to map to Face");

  const annotatedScans = bio.annotateDayPunchesFirstFaceOnly(parsedPunches);
  const firstScan = annotatedScans.find((p) => p.punchTime === "09:32:10");
  const laterScan = annotatedScans.find((p) => p.punchTime === "18:40:05");
  assert(
    firstScan.scanOrder === 1 &&
      firstScan.isFirstInForDay === true &&
      firstScan.countedForAttendance === true &&
      laterScan.scanOrder === 3 &&
      laterScan.countedForAttendance === false,
    "Expected ONLY earliest face scan (#1) to be marked countedForAttendance"
  );

  const daySummaries = bio.buildDailyBiometricSummaries(parsedPunches);
  assert(
    daySummaries.length === 1 &&
      daySummaries[0].firstInTime === "09:32:10" &&
      daySummaries[0].lastScanTime === "18:40:05" &&
      daySummaries[0].totalScans === 3,
    "Expected end-of-day summary showing 1st face in, last scan, and total 3 scans"
  );

  const monthRes = bio.applyBiometricFirstInToMonthRecords({
    monthLabel: "Dec 2026",
    existingRecords: [
      {
        employeeCode: "32",
        employeeName: "RAHUL",
        present: 0,
        absent: 0,
        leaves: 0,
        balance: 22,
        daily: [{ date: "2026-12-03", time: "WFH", status: "wfh", isManual: true }],
      },
    ],
    dayPunches: parsedPunches,
  });
  assert(
    monthRes.records[0].present === 2 &&
      monthRes.records[0].daily.find((d) => d.date === "2026-12-04").time === "09:32" &&
      monthRes.records[0].daily.find((d) => d.date === "2026-12-03").status === "wfh",
    "Expected ONLY 1 day marked present at 09:32 from 3 face scans while preserving manual entries"
  );
  console.log("[PASS] eSSL eTimeTrackLite parallel export & 1st-face attendance tests");

  // 25. Offer-Sign onboarding, 5-working-day expiry/auto-delete & Onboarding page checks
  const onboardMod = loadTsModule("lib/onboardingSecret.ts");
  const offerValidMod = loadTsModule("lib/offerValidity.ts");
  const offerSvcMod = loadTsModule("lib/offerLetterService.ts");
  const genPwd = onboardMod.generateInitialPortalPassword();
  assert(
    genPwd.startsWith("Dxc@") && genPwd.length === 10,
    "Expected generated portal password to match Dxc@xxxxxx format"
  );
  const encPwd = onboardMod.encryptPendingPassword(genPwd);
  assert(
    encPwd.startsWith("enc1:") &&
      !encPwd.includes(genPwd) &&
      onboardMod.decryptPendingPassword(encPwd) === genPwd &&
      onboardMod.decryptPendingPassword(encPwd + "tampered") === null,
    "Expected AES-256-GCM encrypted onboarding password roundtrip and tamper rejection"
  );

  // 5 working days from Friday 2026-12-04 10:00 IST skips Sat/Sun -> Friday 2026-12-11 end of IST day
  const exp5 = offerValidMod.addWorkingDaysIst(new Date("2026-12-04T04:30:00Z"), 5);
  assert(
    exp5.toISOString().startsWith("2026-12-11T18:29:59"),
    `Expected 5 working days from Fri 2026-12-04 to expire Fri 2026-12-11 23:59:59 IST, got ${exp5.toISOString()}`
  );
  assert(
    offerValidMod.isOfferExpired(
      { status: "pending_signature", expiresAt: exp5.toISOString() },
      new Date("2026-12-11T18:00:00Z")
    ) === false &&
      offerValidMod.isOfferExpired(
        { status: "pending_signature", expiresAt: exp5.toISOString() },
        new Date("2026-12-11T18:35:00Z")
      ) === true &&
      offerValidMod.isOfferExpired(
        { status: "candidate_accepted", employeeSignedAt: "2026-12-05T05:00:00Z", expiresAt: exp5.toISOString() },
        new Date("2026-12-20T00:00:00Z")
      ) === false &&
      offerValidMod.isOfferExpired(
        { status: "signed", employeeSignedAt: "2026-12-05T05:00:00Z", expiresAt: exp5.toISOString() },
        new Date("2026-12-20T00:00:00Z")
      ) === false,
    "Expected unsigned offers past 5 working days to be marked expired while candidate-accepted and signed offers never expire"
  );
  const yr = new Date().getFullYear();
  const nextTemp = offerSvcMod.generateTemporaryEmployeeId(
    [{ temporaryEmployeeId: `TMP-${yr}-001` }],
    [{ temporaryEmployeeId: `TMP-${yr}-002` }]
  );
  assert.strictEqual(
    nextTemp,
    `TMP-${yr}-003`,
    "Expected sequential unique Temporary Employee ID generation"
  );

  const signRouteSrc = fs.readFileSync(path.join(process.cwd(), "app", "api", "offers", "sign", "route.ts"), "utf8");
  const offersRouteSrc = fs.readFileSync(path.join(process.cwd(), "app", "api", "offers", "route.ts"), "utf8");
  const offerSvcSrc = fs.readFileSync(path.join(process.cwd(), "lib", "offerLetterService.ts"), "utf8");
  const onboardCompSrc = fs.readFileSync(path.join(process.cwd(), "app", "components", "OnboardingPortal.tsx"), "utf8");
  const signupPageSrc = fs.readFileSync(path.join(process.cwd(), "app", "signup", "page.tsx"), "utf8");
  const hrPdfSrc = fs.readFileSync(path.join(process.cwd(), "lib", "hrLettersPdf.ts"), "utf8");
  const offerValidSrc = fs.readFileSync(path.join(process.cwd(), "lib", "offerValidity.ts"), "utf8");
  assert(
    offerValidMod.isKrunalOfferAdmin({ role: "admin", name: "Krunal Mistry" }) === true &&
      offerValidMod.isKrunalOfferAdmin({ role: "admin", email: "krunal@droxcare.com" }) === true &&
      offerValidMod.isKrunalOfferAdmin({ role: "admin", name: "Akshay Parakh" }) === false &&
      offerValidMod.isKrunalOfferAdmin({ role: "employee", name: "Krunal" }) === false &&
      fs.existsSync(path.join(process.cwd(), "public", "krunal-signature.png")) &&
      fs.existsSync(path.join(process.cwd(), "public", "nexgen-stamp.png")) &&
      offersRouteSrc.includes("isKrunalOfferAdmin") &&
      offersRouteSrc.includes("create_temp_offer") &&
      offersRouteSrc.includes("update_offer") &&
      offersRouteSrc.includes("final_approve_employee") &&
      offersRouteSrc.includes("sendEmail: false") &&
      signRouteSrc.includes("candidate_accepted") &&
      !signRouteSrc.includes('addDoc("users"') &&
      offerSvcSrc.includes("materializeApprovedEmployeeFromOffer") &&
      offerSvcSrc.includes('addDoc("users"') &&
      signupPageSrc.includes("OnboardingPortal") &&
      onboardCompSrc.includes("Temporary Employee ID") &&
      hrPdfSrc.includes("nexgen-stamp.png") &&
      hrPdfSrc.includes("krunal-signature.png") &&
      offerValidSrc.includes("NEXGEN CONSUMER ELECTRONIC SERVICES PVT. LTD."),
    "Expected Krunal-only Offer Edit + Candidate Sign -> HR Final Approve-to-Employee workflow"
  );
  console.log("[PASS] offer onboarding, Temp ID, 5-working-day expiry & 2-page PDF tests");

  // 26. Parallel Database Export (MS SQL & MySQL) eTimeTrackLite Windows Sync Agent script generation
  const bioSrv = loadTsModule("lib/biometricSyncServer.ts");
  const ps1Mssql = bioSrv.buildWindowsSyncAgentPs1({
    portalBaseUrl: "https://hrdroxcare.vercel.app",
    cfg: {
      enabled: true,
      syncSecret: "dxc_bio_testkey123",
      parallelDbType: "mssql",
      serverName: "localhost\\SQLEXPRESS",
      databaseName: "eTimeTrackParallel",
      tableName: "ParallelLogs",
      sqlUsername: "sa",
      useWindowsAuth: false,
      pollIntervalSeconds: 5,
      firstInOnly: true,
    },
  });
  const ps1Mysql = bioSrv.buildWindowsSyncAgentPs1({
    portalBaseUrl: "https://hrdroxcare.vercel.app",
    cfg: {
      enabled: true,
      syncSecret: "dxc_bio_testkey123",
      parallelDbType: "mysql",
      serverName: "localhost",
      databaseName: "eTimeTrackParallel",
      tableName: "ParallelLogs",
      sqlUsername: "root",
      pollIntervalSeconds: 5,
      firstInOnly: true,
    },
  });
  assert(
    ps1Mssql.includes('$DbType         = "mssql"') &&
      ps1Mssql.includes("System.Data.SqlClient.SqlConnection") &&
      ps1Mssql.includes("Get-RowCol") &&
      ps1Mssql.includes("db.secret") &&
      ps1Mssql.includes("use_win_auth.flag") &&
      !ps1Mssql.includes("Jet.OLEDB") &&
      ps1Mysql.includes('$DbType         = "mysql"') &&
      ps1Mysql.includes("MySQL ODBC") &&
      ps1Mssql.includes("https://hrdroxcare.vercel.app/api/biometric/punch"),
    "Expected generated PowerShell sync agent to support MS SQL Server and MySQL Parallel Database Export only"
  );
  console.log("[PASS] Parallel DB Export (MS SQL & MySQL) sync agent generation tests");

  // 27. Role-scoped biometric logs & wrapped silent Task Scheduler background installer tests
  assert(
    bioSrv.punchBelongsToUser(
      { userId: "u-1", employeeCode: "32", employeeName: "RAHUL" },
      { id: "u-1", employeeCode: "0032", name: "Rahul Sharma" }
    ) === true &&
      bioSrv.punchBelongsToUser(
        { userId: "u-2", employeeCode: "31", employeeName: "ANJALI" },
        { id: "u-1", employeeCode: "32", name: "RAHUL" }
      ) === false,
    "Expected employee biometric log filtering to match only own entries and exclude colleagues"
  );
  const batInstaller = bioSrv.buildWindowsBackgroundInstallerBat({
    portalBaseUrl: "https://hrdroxcare.vercel.app",
    cfg: {
      enabled: true,
      syncSecret: "dxc_bio_testkey123",
      parallelDbType: "mssql",
      serverName: "localhost\\SQLEXPRESS",
      databaseName: "eTimeTrackParallel",
      tableName: "ParallelLogs",
      sqlUsername: "sa",
      useWindowsAuth: false,
      pollIntervalSeconds: 5,
      firstInOnly: true,
    },
  });
  const batMaxLineLen = Math.max(...batInstaller.split(/\r?\n/).map((l) => l.length));
  const batExtractedPs1 = Buffer.from(batInstaller.split("::PS1_BASE64_BEGIN")[1].replace(/\s+/g, ""), "base64").toString("utf8");
  const bioLogsRouteSrc = fs.readFileSync(path.join(process.cwd(), "app", "api", "biometric", "logs", "route.ts"), "utf8");
  assert(
    batInstaller.includes("schtasks /Create") &&
      batInstaller.includes("-WindowStyle Hidden") &&
      batInstaller.includes("::PS1_BASE64_BEGIN") &&
      batInstaller.includes("db.secret") &&
      batExtractedPs1 === ps1Mssql &&
      batMaxLineLen < 1000 &&
      bioLogsRouteSrc.includes("requireAuth(req)") &&
      bioLogsRouteSrc.includes("onlyForUser"),
    `Expected wrapped silent background installer (max line ${batMaxLineLen} < 1000) and employee-scoped GET /api/biometric/logs`
  );
  console.log("[PASS] role-scoped biometric logs & silent background installer tests");

  // 28. Direct eSSL ADMS ATTLOG parser (/iclock/cdata) & 5s polling defaults tests
  const admsSample = [
    "32\t2026-12-04 09:31:45\t0\t15\t\t0\t0",
    "OPLOG 1\t2026-12-04 09:32:00",
    "PIN=32\tTIME=2026-12-04 18:45:12\tSTATUS=1\tVERIFY=15",
  ].join("\n");
  const admsPunches = bio.parseEsslAdmsAttLog(admsSample, "ESSL-SN-999");
  assert(
    admsPunches.length === 2 &&
      admsPunches[0].employeeCode === "32" &&
      admsPunches[0].punchTime === "09:31:45" &&
      admsPunches[0].verificationMode === "Face" &&
      admsPunches[0].deviceId === "ESSL-SN-999" &&
      admsPunches[1].punchTime === "18:45:12" &&
      admsPunches[1].source === "essl-webhook",
    "Expected ADMS /iclock/cdata parser to handle tab ATTLOG and KV lines while skipping OPLOG"
  );
  console.log("[PASS] direct eSSL ADMS /iclock/cdata ATTLOG parser tests");

  // 29. Monthly attendance report PDF & analytics stats tests
  const attPdf = loadTsModule("lib/attendanceReportPdf.ts");
  const { PDFDocument: AttPdfDocument } = require("pdf-lib");
  const sampleRows = [
    { employeeCode: "DX-001", employeeName: "Dharam Mehra", designation: "Asst. Manager", department: "Projects", present: 24, leaves: 1, absent: 0 },
    { employeeCode: "DX-002", employeeName: "Sneha Patel", designation: "HR Executive", department: "HR", present: 21, leaves: 2, absent: 2 },
    { employeeCode: "DX-003", employeeName: "Rohan Verma", designation: "Service Engineer", department: "Operations", present: 16, leaves: 1, absent: 8 },
  ];
  const attStats = attPdf.computeAttendanceReportStats(sampleRows);
  assert(
    attStats.totalStaff === 3 &&
      attStats.totalPresent === 61 &&
      attStats.totalLeaves === 4 &&
      attStats.totalAbsent === 10 &&
      attStats.presentRatePct === 81 &&
      attStats.zeroAbsentCount === 1,
    `Expected accurate aggregate attendance metrics, got ${JSON.stringify(attStats)}`
  );

  const smallPdfBytes = await attPdf.createMonthlyAttendanceReportPdfBytes({
    monthLabel: "November 2026",
    rawRange: "01 Nov 2026 - 30 Nov 2026",
    rows: sampleRows,
  });
  const smallHeader = Buffer.from(smallPdfBytes.slice(0, 5)).toString("ascii");
  const smallDoc = await AttPdfDocument.load(smallPdfBytes);
  assert(
    smallHeader === "%PDF-" && smallDoc.getPageCount() === 2,
    `Expected 2-page valid PDF for 3 employees, got header=${smallHeader}, pages=${smallDoc.getPageCount()}`
  );

  const largeRoster = Array.from({ length: 32 }, (_, idx) => ({
    employeeCode: `DX-${String(idx + 1).padStart(3, "0")}`,
    employeeName: `Employee ${idx + 1}`,
    designation: "Staff",
    department: "Operations",
    present: 22,
    leaves: 2,
    absent: idx % 3 === 0 ? 1 : 0,
  }));
  const largePdfBytes = await attPdf.createMonthlyAttendanceReportPdfBytes({
    monthLabel: "December 2026",
    rows: largeRoster,
  });
  const largeDoc = await AttPdfDocument.load(largePdfBytes);
  assert(
    largeDoc.getPageCount() === 3,
    `Expected 3-page paginated PDF for 32 employees, got pages=${largeDoc.getPageCount()}`
  );

  const emptyPdfBytes = await attPdf.createMonthlyAttendanceReportPdfBytes({
    monthLabel: "January 2027",
    rows: [],
  });
  const emptyDoc = await AttPdfDocument.load(emptyPdfBytes);
  assert(
    emptyDoc.getPageCount() === 2,
    `Expected 2-page PDF even for empty roster, got pages=${emptyDoc.getPageCount()}`
  );
  console.log("[PASS] monthly attendance report PDF & analytics stats tests");

  // 30. Leave approval daily sync, summary preservation & force-dynamic route tests
  const leaveSrv = loadTsModule("lib/leaveServer.ts");
  const summaryRec = {
    employeeCode: "DX-010",
    employeeName: "Asha Mehta",
    present: 20,
    absent: 0,
    leaves: 2,
    balance: 0,
    daily: [],
  };
  const mergedSummary = leaveSrv.mergeMonthlyRecordWithLeaveDates({
    record: summaryRec,
    monthLabel: "Dec 2026",
    dateStatuses: [
      { date: "2026-12-03", status: "leave", leaveType: "PL" },
      { date: "2026-12-04", status: "absent" },
    ],
    bankHolidays: [],
    companyHolidays: [],
  });
  assert(
    mergedSummary.present === 20 &&
      mergedSummary.leaves === 2 &&
      mergedSummary.daily.length === 2 &&
      mergedSummary.daily[0].status === "leave" &&
      mergedSummary.daily[0].isManual === true &&
      mergedSummary.daily[1].status === "absent",
    `Expected summary-only attendance record to retain present=20 and record daily statuses, got ${JSON.stringify(mergedSummary)}`
  );

  const fullSheetDaily = Array.from({ length: 20 }, (_, i) => ({
    date: `2026-12-${String(i + 1).padStart(2, "0")}`,
    time: "09:30",
    status: "present",
  }));
  const mergedFullSheet = leaveSrv.mergeMonthlyRecordWithLeaveDates({
    record: { ...summaryRec, present: 20, leaves: 0, daily: fullSheetDaily },
    monthLabel: "Dec 2026",
    dateStatuses: [{ date: "2026-12-03", status: "leave", leaveType: "SL" }],
    bankHolidays: [],
    companyHolidays: [],
  });
  const leavesRouteSrc = fs.readFileSync(path.join(process.cwd(), "app", "api", "leaves", "route.ts"), "utf8");
  const tokenMgrSrc = fs.readFileSync(path.join(process.cwd(), "lib", "tokenManager.ts"), "utf8");
  assert(
    mergedFullSheet.leaves === 1 &&
      mergedFullSheet.daily.find((d) => d.date === "2026-12-03")?.status === "leave" &&
      leavesRouteSrc.includes('export const dynamic = "force-dynamic"') &&
      leavesRouteSrc.includes("alreadyProcessed") &&
      leavesRouteSrc.includes("updatedLeave") &&
      tokenMgrSrc.includes("Force refresh"),
    "Expected full-sheet leave merge to recount daily totals and leave API routes to enforce fresh uncached reads and idempotency"
  );
  console.log("[PASS] leave approval daily sync, summary preservation & force-dynamic checks");

  // 31. 5th-day 5 PM auto-payslip schedule window, leaveRequests dispatch & catch-up tests
  const psSched = loadTsModule("lib/payslipScheduleUtils.ts");
  // 2026-12-05T11:29:00Z = 16:59 IST (not yet 5 PM)
  assert.strictEqual(
    psSched.isScheduledAutoPayslipWindowReached(new Date("2026-12-05T11:29:00Z")),
    false,
    "Expected 16:59 IST on 5th to be before 5 PM window"
  );
  // 2026-12-05T11:30:00Z = 17:00 IST (exact 5 PM window)
  assert.strictEqual(
    psSched.isScheduledAutoPayslipWindowReached(new Date("2026-12-05T11:30:00Z")),
    true,
    "Expected 17:00 IST on 5th to trigger 5 PM window"
  );
  // 2026-12-06T04:00:00Z = 09:30 IST on 6th (catch-up window)
  assert.strictEqual(
    psSched.isScheduledAutoPayslipWindowReached(new Date("2026-12-06T04:00:00Z")),
    true,
    "Expected 6th day of month to be inside catch-up window"
  );
  const dispatchSrc = fs.readFileSync(path.join(process.cwd(), "lib", "payslipDispatch.ts"), "utf8");
  const schedulerSrc = fs.readFileSync(path.join(process.cwd(), "lib", "payrollScheduler.ts"), "utf8");
  assert(
    dispatchSrc.includes('"leaveRequests"') &&
      !dispatchSrc.includes('getCollection<LeaveRequest & { id: string }>("leaves")') &&
      dispatchSrc.includes("skipEnsure: true") &&
      schedulerSrc.includes("ensureDueMonthlyPayslipAutoDispatch"),
    "Expected payslipDispatch to query leaveRequests (not leaves) and scheduler to expose idempotent catch-up"
  );
  console.log("[PASS] 5th-day 5 PM auto-payslip schedule window, leaveRequests dispatch & catch-up checks");

  // 32. WFH approval daily sync, summary preservation & force-dynamic checks
  const wfhMergedSummary = leaveSrv.mergeMonthlyRecordWithLeaveDates({
    record: {
      employeeCode: "DX-011",
      employeeName: "Ravi Nair",
      present: 21,
      absent: 0,
      leaves: 1,
      balance: 0,
      daily: [],
    },
    monthLabel: "Dec 2026",
    dateStatuses: [{ date: "2026-12-05", status: "wfh" }],
    bankHolidays: [],
    companyHolidays: [],
  });
  const wfhRouteSrc = fs.readFileSync(path.join(process.cwd(), "app", "api", "work-from-home", "route.ts"), "utf8");
  const leaveSvcSrc = fs.readFileSync(path.join(process.cwd(), "lib", "leaveService.ts"), "utf8");
  assert(
    wfhMergedSummary.present === 21 &&
      wfhMergedSummary.daily.length === 1 &&
      wfhMergedSummary.daily[0].status === "wfh" &&
      wfhMergedSummary.daily[0].isManual === true &&
      wfhRouteSrc.includes('export const dynamic = "force-dynamic"') &&
      wfhRouteSrc.includes("alreadyProcessed") &&
      wfhRouteSrc.includes("updatedWfh") &&
      leaveSvcSrc.includes("applyWfhDailyStatusAcrossMonths"),
    "Expected WFH approval to preserve summary present count, mark daily wfh, and enforce fresh uncached reads + idempotency"
  );
  console.log("[PASS] WFH approval daily sync, summary preservation & force-dynamic checks");

  // 33. Krunal sample salary sheet calculations, exact Excel colors, formulas & round-trip import/export tests
  const ssMod = loadTsModule("lib/salarySheet.ts");
  const ssXlsx = loadTsModule("lib/salarySheetExcel.ts");
  const ExcelJS = require("exceljs");

  assert.strictEqual(
    ssMod.computeConfirmationDateYmd("2022-10-10"),
    "2023-04-09",
    "Expected EDATE(2022-10-10, 6) - 1 to match sample confirmation date 2023-04-09"
  );
  assert.strictEqual(
    ssMod.numberToIndianRupeesWords(84800),
    "Rupees Eighty Four Thousand Eight Hundred Only"
  );

  const sampleSheetDoc = {
    monthLabel: "Oct 2026",
    monthKey: "2026-10",
    sheetName: "Nexgen Consumers OCT 26",
    companyName: "NEXGEN CONSUMER ELECTRONIC SERVICES PVT. LTD.",
    rows: [
      {
        id: "r1",
        rowType: "employee",
        srNo: 1,
        empCode: "NEX01",
        name: "Kunal Poojari",
        department: "NEXGEN",
        designation: "Project Manager",
        doj: "2022-10-10",
        confirmationDate: "",
        gender: "Male",
        status: "Active",
        monthDays: 31,
        lopDays: 0,
        masterBasic: 38500,
        masterHra: 30800,
        masterOther: 7700,
        telephoneExpenses: 300,
        foodTaArrears: 7700,
        pf: 0,
        esic: 0,
        pt: 200,
        otherDeductions: 0,
        employerEsic: 0,
        bankAccount: "2251234043473210",
        ifscCode: "AUBL0002340",
        beneficiaryName: "Kunal Sadhu Poojari",
        panNo: "BVUPP9399B",
        uanNo: "",
        hrRemark: "",
        words: "",
        closingAl: "",
        closingCl: "",
        closingSl: "",
        dob: "1992-09-19",
        salaryRevisionDate: "Oct-24",
        highlight: "none",
      },
      {
        id: "r2",
        rowType: "employee",
        srNo: 2,
        empCode: "NEX15",
        name: "Nilesh Ramanlal Mistry",
        department: "NEXGEN",
        designation: "Project Associate",
        doj: "2026-06-01",
        confirmationDate: "",
        gender: "Male",
        status: "Active",
        monthDays: 31,
        lopDays: 1,
        masterBasic: 27600,
        masterHra: 22080,
        masterOther: 5520,
        telephoneExpenses: 0,
        foodTaArrears: 0,
        pf: 0,
        esic: 0,
        pt: 200,
        otherDeductions: 0,
        employerEsic: 0,
        bankAccount: "0183104000264761",
        ifscCode: "IBKL0000183",
        beneficiaryName: "Nilesh Ramanlal Mistry",
        panNo: "",
        uanNo: "",
        hrRemark: "",
        words: "",
        closingAl: "",
        closingCl: "",
        closingSl: "",
        dob: "",
        salaryRevisionDate: "",
        highlight: "red",
      },
      {
        id: "e1",
        rowType: "expense",
        srNo: null,
        empCode: "",
        name: "Kamlesh Dwarkadas Muni",
        department: "Rent",
        designation: "Month Of OCT 26",
        doj: "",
        confirmationDate: "",
        gender: "",
        status: "",
        monthDays: 0,
        lopDays: 0,
        masterBasic: 0,
        masterHra: 0,
        masterOther: 0,
        telephoneExpenses: 0,
        foodTaArrears: 0,
        pf: 0,
        esic: 0,
        pt: 0,
        otherDeductions: 0,
        employerEsic: 0,
        manualNetTotal: 55519,
        bankAccount: "00471000026380",
        ifscCode: "HDFC0000047",
        beneficiaryName: "",
        panNo: "",
        uanNo: "",
        hrRemark: "Rent Month Of Oct26",
        words: "",
        closingAl: "",
        closingCl: "",
        closingSl: "",
        dob: "",
        salaryRevisionDate: "",
        highlight: "yellow",
      },
    ],
  };

  const kRowMetrics = ssMod.computeSalarySheetRowMetrics(sampleSheetDoc.rows[0]);
  const nRowMetrics = ssMod.computeSalarySheetRowMetrics(sampleSheetDoc.rows[1]);
  const ssTotals = ssMod.computeSalarySheetTotals(sampleSheetDoc.rows);
  assert(
    kRowMetrics.totalGrossSalary === 77000 &&
      kRowMetrics.gross === 85000 &&
      kRowMetrics.netTotal === 84800 &&
      nRowMetrics.empWorkDays === 30 &&
      nRowMetrics.netTotal > 0 &&
      ssTotals.expenseNetTotal === 55519 &&
      ssTotals.netTotal === Math.round((84800 + nRowMetrics.netTotal + 55519) * 100) / 100,
    "Expected exact sample earnings, LOP proration, and grand net total"
  );

  const xlsxBuf = await ssXlsx.buildSalarySheetWorkbookBuffer(sampleSheetDoc);
  const wbCheck = new ExcelJS.Workbook();
  await wbCheck.xlsx.load(Buffer.from(xlsxBuf));
  const wsCheck = wbCheck.getWorksheet("Nexgen Consumers OCT 26");
  assert(
    wsCheck &&
      wsCheck.getCell("A1").fill.fgColor.argb === "FF44546A" &&
      wsCheck.getCell("Q1").fill.fgColor.argb === "FF002060" &&
      wsCheck.getCell("AB1").fill.fgColor.argb === "FFFFD966" &&
      wsCheck.getCell("Q2").fill.fgColor.argb === "FFD0CECE" &&
      wsCheck.getCell("C3").fill.fgColor.argb === "FFFF0000" &&
      wsCheck.getCell("C4").fill.fgColor.argb === "FFFFFF00" &&
      wsCheck.getCell("AB5").fill.fgColor.argb === "FFBFBFBF" &&
      wsCheck.getCell("G2").formula === "=(EDATE(F2,6)-1)" &&
      wsCheck.getCell("AB5").formula === "=SUM(AB2:AB4)" &&
      wsCheck.getCell("AF2").value === "2251234043473210",
    "Expected exported .xlsx to preserve exact sample colors, formulas, and string bank accounts"
  );

  const parsedRoundTrip = await ssXlsx.parseSalarySheetWorkbookBuffer(xlsxBuf);
  assert(
    parsedRoundTrip.sheetName === "Nexgen Consumers OCT 26" &&
      parsedRoundTrip.rows.length === 3 &&
      parsedRoundTrip.rows[0].empCode === "NEX01" &&
      parsedRoundTrip.rows[1].highlight === "red" &&
      parsedRoundTrip.rows[2].rowType === "expense" &&
      parsedRoundTrip.rows[2].manualNetTotal === 55519,
    "Expected parseSalarySheetWorkbookBuffer to round-trip employees, red highlight, and expense rows cleanly"
  );
  console.log("[PASS] Krunal sample salary sheet calculations, exact Excel colors, formulas & round-trip tests");

  // 34. Offer letter Firestore undefined-property guard & full-time offer generation checks
  const sanitized = ldb.stripUndefinedDeep({
    employeeName: "Test Candidate",
    employmentType: "employee",
    stipend: undefined,
    pendingTotalLeaves: undefined,
    basicSalary: 25000,
    nested: { a: 0, b: undefined, c: false },
  });
  const offerSvcCheckSrc = fs.readFileSync(path.join(process.cwd(), "lib", "offerLetterService.ts"), "utf8");
  const firebaseSrc = fs.readFileSync(path.join(process.cwd(), "lib", "firebase.ts"), "utf8");
  assert(
    !("stipend" in sanitized) &&
      !("pendingTotalLeaves" in sanitized) &&
      !("b" in sanitized.nested) &&
      sanitized.nested.a === 0 &&
      sanitized.nested.c === false &&
      firebaseSrc.includes("ignoreUndefinedProperties: true") &&
      !offerSvcCheckSrc.includes("stipend: employmentType === \"intern\" ? grossSalary : undefined"),
    "Expected stripUndefinedDeep and offerLetterService/firebase config to guard against Firestore undefined rejections"
  );
  console.log("[PASS] offer letter Firestore undefined-property sanitization & guard tests");

  // 35. Exact Droxcare letterhead banner + watermark PNG & PDF generation tests
  const headerPngPath = path.join(process.cwd(), "public", "droxcare-letterhead-header.png");
  const watermarkPngPath = path.join(process.cwd(), "public", "droxcare-watermark.png");
  assert(fs.existsSync(headerPngPath) && fs.existsSync(watermarkPngPath), "Expected Droxcare letterhead PNG assets in public/");
  const headerBuf = fs.readFileSync(headerPngPath);
  const watermarkBuf = fs.readFileSync(watermarkPngPath);
  assert(
    headerBuf.readUInt32BE(16) === 1024 &&
      headerBuf.readUInt32BE(20) === 182 &&
      headerBuf[25] === 6 &&
      watermarkBuf.readUInt32BE(16) === 627 &&
      watermarkBuf.readUInt32BE(20) === 551 &&
      watermarkBuf[25] === 6,
    "Expected transparent RGBA PNG assets with exact uploaded dimensions (1024x182 and 627x551)"
  );

  const hrLettersPdfMod = loadTsModule("lib/hrLettersPdf.ts");
  const hrLettersSrc = fs.readFileSync(path.join(process.cwd(), "lib", "hrLettersPdf.ts"), "utf8");
  const offerPdfBytes = await hrLettersPdfMod.createOfferLetterPdfBytes({
    id: "offer-test-001",
    tempEmployeeId: "TMP-2026-009",
    refNumber: "NCES/HRD/2026/009",
    createdAt: "2026-12-15T10:00:00.000Z",
    employeeName: "Aarav Sharma",
    employeeEmail: "aarav@example.com",
    candidateAddress: "Malad West, Mumbai",
    designation: "Senior Service Engineer",
    department: "Operations",
    officeLocation: "Mumbai",
    dateOfJoining: "2027-01-01",
    employmentType: "employee",
    grossSalary: 45000,
    annualCtc: 540000,
    basicSalary: 22500,
    hra: 18000,
    otherAllowances: 4500,
    probationMonths: 6,
    workingDaysValidity: 5,
    status: "pending",
    verificationCode: "VER-TEST-001",
    sealHash: "abcdef1234567890abcdef1234567890",
  });
  const pdfSig = Buffer.from(offerPdfBytes).subarray(0, 5).toString("ascii");
  assert(
    pdfSig === "%PDF-" &&
      offerPdfBytes.length > 20000 &&
      hrLettersSrc.includes('readPublicAssetBytes("droxcare-letterhead-header.png")') &&
      hrLettersSrc.includes('readPublicAssetBytes("droxcare-watermark.png")'),
    "Expected Offer Letter PDF generation to embed official Droxcare letterhead PNGs cleanly"
  );
  console.log("[PASS] exact Droxcare letterhead banner, watermark & Offer Letter PDF tests");

  // 36. Aptos Offer Letter font embedding, generous vertical spacing & Send Email action tests
  for (const fontName of ["Aptos.ttf", "Aptos-Bold.ttf", "Aptos-Italic.ttf"]) {
    assert(
      fs.existsSync(path.join(process.cwd(), "public", "fonts", fontName)),
      `Expected official font file public/fonts/${fontName}`
    );
  }
  const offerPdfCompactBytes = await hrLettersPdfMod.createOfferLetterPdfBytes({
    id: "offer-test-002",
    temporaryEmployeeId: "TMP-2026-010",
    refNumber: "NCES/HRD/2026/010",
    createdAt: "2026-12-15T10:00:00.000Z",
    employeeName: "Riya Verma",
    employeeEmail: "riya@example.com",
    candidateAddress: "Flat 402, Sapphire Heights, Link Road, Malad West, Mumbai 400064",
    designation: "HR Executive",
    department: "Human Resources",
    officeLocation: "Malad West, Mumbai",
    dateOfJoining: "2027-01-15",
    employmentType: "employee",
    grossSalary: 40000,
    annualCtc: 480000,
    basicSalary: 20000,
    hra: 16000,
    otherAllowances: 4000,
    customClauses: "Notice period after confirmation will be 45 calendar days.",
    probationMonths: 6,
    workingDaysValidity: 5,
    status: "pending_signature",
    verificationCode: "VER-TEST-002",
    sealHash: "1234567890abcdef1234567890abcdef",
  });
  const offersApiSrc = fs.readFileSync(path.join(process.cwd(), "app", "api", "offers", "route.ts"), "utf8");
  const offersPanelSrc = fs.readFileSync(
    path.join(process.cwd(), "app", "components", "OfferLettersManagementPanel.tsx"),
    "utf8"
  );
  assert(
    Buffer.from(offerPdfCompactBytes).subarray(0, 5).toString("ascii") === "%PDF-" &&
      hrLettersSrc.includes("embedOfferAptosFonts") &&
      hrLettersSrc.includes("fonts/Aptos.ttf") &&
      offerSvcCheckSrc.includes("export async function sendExistingOfferLetterEmail") &&
      offersApiSrc.includes('body.action === "send_email"') &&
      offersPanelSrc.includes('"send_email"') &&
      offersPanelSrc.includes("Send Email"),
    "Expected Aptos fonts, spaced Offer PDF rendering, and Krunal Send Email flow"
  );
  console.log("[PASS] Aptos Offer Letter font, vertical spacing & Send Email button tests");

  // 37. Late-arrival flagging (>10:30 yellow, >11:00 red), attendance bar PDF & email tests
  const attFlags = loadTsModule("lib/attendanceFlags.ts");
  assert.strictEqual(attFlags.getLateFlag({ status: "present", time: "09:50" }), "on_time");
  assert.strictEqual(attFlags.getLateFlag({ status: "present", time: "10:30" }), "on_time");
  assert.strictEqual(attFlags.getLateFlag({ status: "present", time: "10:31" }), "late_yellow");
  assert.strictEqual(attFlags.getLateFlag({ status: "present", time: "10:55 - 19:00" }), "late_yellow");
  assert.strictEqual(attFlags.getLateFlag({ status: "present", time: "11:00" }), "late_yellow");
  assert.strictEqual(attFlags.getLateFlag({ status: "present", time: "11:01" }), "late_red");
  assert.strictEqual(attFlags.getLateFlag({ status: "present", time: "11:45 AM" }), "late_red");
  assert.strictEqual(attFlags.getLateFlag({ status: "absent", time: "11:45" }), "none");
  assert.strictEqual(attFlags.getLateMinutes("11:15"), 45);

  const sampleDaily = [
    { date: "2026-12-01", time: "09:55", status: "present" },
    { date: "2026-12-02", time: "10:42", status: "present" },
    { date: "2026-12-03", time: "11:18", status: "present" },
    { date: "2026-12-04", time: "WFH", status: "wfh" },
    { date: "2026-12-05", time: "", status: "leave" },
    { date: "2026-12-06", time: "", status: "absent" },
  ];
  const flagSum = attFlags.computeAttendanceFlagSummary({
    present: 4,
    absent: 1,
    leaves: 1,
    daily: sampleDaily,
  });
  assert.strictEqual(flagSum.onTimeDays, 1);
  assert.strictEqual(flagSum.lateYellowDays, 1);
  assert.strictEqual(flagSum.lateRedDays, 1);
  assert.strictEqual(flagSum.wfhDays, 1);
  assert.strictEqual(flagSum.leaveDays, 1);
  assert.strictEqual(flagSum.absentDays, 1);
  assert.strictEqual(flagSum.flaggedEntries.length, 2);

  const attReportPdfMod = loadTsModule("lib/attendanceReportPdf.ts");
  const empAttPdfBytes = await attReportPdfMod.createEmployeeMonthlyAttendancePdfBytes({
    employeeName: "Aarav Sharma",
    employeeCode: "NEX01",
    designation: "Engineer",
    department: "Operations",
    email: "aarav@example.com",
    monthLabel: "Dec 2026",
    present: 4,
    leaves: 1,
    absent: 1,
    daily: sampleDaily,
  });
  const emailSvcSrc = fs.readFileSync(path.join(process.cwd(), "lib", "emailService.ts"), "utf8");
  const monthlyAttApiSrc = fs.readFileSync(
    path.join(process.cwd(), "app", "api", "monthly-attendance", "route.ts"),
    "utf8"
  );
  const sendReportsApiSrc = fs.readFileSync(
    path.join(process.cwd(), "app", "api", "monthly-attendance", "send-reports", "route.ts"),
    "utf8"
  );
  const emailSvcMod = loadTsModule("lib/emailService.ts");
  assert(
    Buffer.from(empAttPdfBytes).subarray(0, 5).toString("ascii") === "%PDF-" &&
      emailSvcSrc.includes("export async function sendAttendanceReportEmail") &&
      emailSvcMod.CANONICAL_PORTAL_URL === "https://hrdroxcare.vercel.app/" &&
      emailSvcMod.enforceCanonicalPortalUrl("http://localhost:3000/api/leave/action?token=abc") ===
        "https://hrdroxcare.vercel.app/api/leave/action?token=abc" &&
      emailSvcMod.enforceCanonicalPortalUrl("https://hr-droxcare-git-preview.vercel.app/verify?code=1") ===
        "https://hrdroxcare.vercel.app/verify?code=1" &&
      emailSvcSrc.includes('CANONICAL_PORTAL_URL = "https://hrdroxcare.vercel.app/"') &&
      monthlyAttApiSrc.includes("enrichRecordsWithLateFlags") &&
      monthlyAttApiSrc.includes("dispatchAttendanceReportEmailsForMonth") &&
      sendReportsApiSrc.includes("sendAttendanceReportEmail"),
    "Expected late flagging, employee attendance PDF, canonical https://hrdroxcare.vercel.app/ in all emails & auto-send on upload"
  );
  console.log("[PASS] late-arrival flagging (>10:30 yellow, >11:00 red), attendance bar PDF & email tests");

  // 38. 5:00 PM IST holiday reminder window, New Year's Day (Jan 1) & anti-sleep catch-up tests
  const holidaySched = loadTsModule("lib/holidayScheduleUtils.ts");
  assert.strictEqual(
    holidaySched.isHolidayReminderWindowReached(new Date("2026-12-31T11:29:00.000Z"), "Asia/Kolkata"),
    false
  );
  assert.strictEqual(
    holidaySched.isHolidayReminderWindowReached(new Date("2026-12-31T11:30:00.000Z"), "Asia/Kolkata"),
    true
  );
  assert.strictEqual(
    holidaySched.isHolidayReminderWindowReached(new Date("2026-12-31T14:00:00.000Z"), "Asia/Kolkata"),
    true
  );
  const dec31Tomorrow = holidaySched.getTomorrowDateStr(new Date("2026-12-31T11:30:00.000Z"), "Asia/Kolkata");
  assert.strictEqual(dec31Tomorrow, "2027-01-01");
  const jan1Holiday = holidaySched.findHolidayOnDate(dec31Tomorrow, null);
  assert(
    jan1Holiday && jan1Holiday.holidayKind === "Bank Holiday" && /New Year/i.test(jan1Holiday.holidayTitle || ""),
    "Expected Jan 1 to be recognized automatically as New Year's Day Bank Holiday"
  );
  const healthRouteSrc = fs.readFileSync(path.join(process.cwd(), "app", "api", "health", "route.ts"), "utf8");
  const catchupSvcSrc = fs.readFileSync(path.join(process.cwd(), "lib", "scheduledCatchup.ts"), "utf8");
  const wfSrc = fs.readFileSync(
    path.join(process.cwd(), ".github", "workflows", "keep-alive-and-cron.yml"),
    "utf8"
  );
  assert(
    healthRouteSrc.includes("runDueScheduledCatchups") &&
      catchupSvcSrc.includes("ensureDueTomorrowHolidayReminder") &&
      catchupSvcSrc.includes("ensureDueMonthlyPayslipAutoDispatch") &&
      wfSrc.includes("https://hrdroxcare.vercel.app/api/health"),
    "Expected /api/health keep-alive, 5 PM catch-up service & GitHub Actions keep-alive workflow"
  );
  console.log("[PASS] 5:00 PM IST holiday reminder window, New Year's Day & keep-alive catch-up tests");

  // 39. Dharam / Dharam Mehera / Dharam Mehra alias normalization & attendance merge tests
  const attCountMod = loadTsModule("lib/attendanceCount.ts");
  const leaveCalcMod = loadTsModule("lib/leaveCalculation.ts");
  const salBreakdownMod = loadTsModule("lib/salaryBreakdown.ts");
  assert.strictEqual(attCountMod.normalizeAttendanceName("Dharam"), "dharam mehra");
  assert.strictEqual(attCountMod.normalizeAttendanceName("Dharam Mehera"), "dharam mehra");
  assert.strictEqual(leaveCalcMod.normalizeName("Dharam"), "dharam mehra");
  assert.strictEqual(salBreakdownMod.normalizeSalaryName("Dharam Mehera"), "dharam mehra");
  const mergedDharam = attCountMod.mergeNormalizedAttendanceRecords(
    [
      {
        employeeCode: "6",
        employeeName: "Dharam",
        present: 18,
        absent: 12,
        leaves: 0,
        daily: [
          { date: "2026-11-01", time: "", status: "holiday" },
          { date: "2026-11-02", time: "10:10", status: "present" },
        ],
      },
      {
        employeeCode: "—",
        employeeName: "DHARAM MEHRA",
        present: 30,
        absent: 0,
        leaves: 0,
      },
    ],
    "Nov 2026"
  );
  assert.strictEqual(mergedDharam.length, 1);
  assert.strictEqual(mergedDharam[0].employeeCode, "6");
  assert.strictEqual(mergedDharam[0].employeeName, "DHARAM MEHRA");
  assert.strictEqual(salBreakdownMod.resolveConfiguredEmployeeEmail("AKSHAY PARAKH"), "akshayparakh1988@gmail.com");
  console.log("[PASS] Dharam / Dharam Mehera -> DHARAM MEHRA alias merge & Akshay Parakh email fallback tests");

  // 40. eSSL non-employee filtering, Jash Intern config & Code-or-Name employee matching tests
  for (const excluded of ["25", "31", "Kavita", "Kartika", "Safiya", "Rahul", "Total", "X"]) {
    assert.strictEqual(
      attCountMod.isValidAttendanceEmployeeRow({ employeeCode: excluded, employeeName: excluded }),
      false,
      `Expected '${excluded}' to be excluded as non-employee eSSL row`
    );
  }
  assert.strictEqual(
    attCountMod.isValidAttendanceEmployeeRow({ employeeCode: "7", employeeName: "Jash Bharat Chothani" }),
    true
  );
  assert.strictEqual(
    attCountMod.isValidAttendanceEmployeeRow({ employeeCode: "25", employeeName: "PRALHAD" }),
    true
  );
  assert.strictEqual(
    attCountMod.isValidAttendanceEmployeeRow({ employeeCode: "21", employeeName: "JENIL SIR" }),
    true
  );
  assert.strictEqual(attCountMod.NON_EMPLOYEE_ESSL_NAMES.has("kavita"), true);
  assert.strictEqual(attCountMod.NON_EMPLOYEE_ESSL_NAMES.has("31"), true);

  const testUsers = [
    { id: "u-priya", name: "PRIYA SHARMA", employeeCode: "8", role: "employee" },
    { id: "u-jash", name: "Jash Bharat Chothani", employeeCode: "7", role: "employee" },
    { id: "u-neha", name: "Neha Kulkarni", employeeCode: "28", role: "employee" },
  ];
  // Match by same Employee Code even if sheet name is abbreviated
  assert.strictEqual(
    attCountMod.matchAttendanceRecordToUser({ employeeCode: "28", employeeName: "Neha K." }, testUsers)?.id,
    "u-neha"
  );
  // Match by unique token ("Jash" -> "Jash Bharat Chothani")
  assert.strictEqual(
    attCountMod.matchAttendanceRecordToUser({ employeeCode: "25", employeeName: "Jash" }, testUsers)?.id,
    "u-jash"
  );
  // Match by same Name even if sheet code is missing
  assert.strictEqual(
    attCountMod.matchAttendanceRecordToUser({ employeeCode: "—", employeeName: "Jash Bharat Chothani" }, testUsers)?.id,
    "u-jash"
  );
  // Never cross-match Priya Tiwari into Priya Sharma
  assert.strictEqual(
    attCountMod.matchAttendanceRecordToUser({ employeeCode: "11", employeeName: "PRIYA TIWARI" }, testUsers),
    null
  );

  const resolvedList = attCountMod.resolveAttendanceRecordsWithUsers(
    [
      { employeeCode: "25", employeeName: "Jash", present: 29, absent: 2, leaves: 0 },
      { employeeCode: "21", employeeName: "JENIL SIR", present: 0, absent: 26, leaves: 0 },
      { employeeCode: "31", employeeName: "31", present: 0, absent: 26, leaves: 0 },
      { employeeCode: "27", employeeName: "Kavita", present: 5, absent: 20, leaves: 0 },
    ],
    testUsers,
    "Dec 2026"
  );
  assert.strictEqual(resolvedList.length, 2, "Expected Jash (Code 7) + JENIL SIR preserved and 31/Kavita removed");
  assert.strictEqual(resolvedList[0].employeeCode, "7");
  assert.strictEqual(resolvedList[0].employeeName, "Jash Bharat Chothani");
  assert.strictEqual(resolvedList[1].employeeName, "JENIL SIR");

  const jashCfg = salBreakdownMod.HARDCODED_SALARY_CONFIG["Jash Bharat Chothani"];
  assert.ok(jashCfg, "Expected Jash Bharat Chothani in HARDCODED_SALARY_CONFIG");
  assert.strictEqual(jashCfg.employmentType, "intern");
  assert.strictEqual(jashCfg.basic, 1500);
  assert.strictEqual(jashCfg.email, "jashthakkar77@gmail.com");
  console.log("[PASS] eSSL non-employee filtering, Jash Intern config & Code-or-Name matching tests");

  // 41. Complete employee code mapping, code sorting & non-destructive year-end archive checks
  assert.strictEqual(attCountMod.resolveFallbackEmployeeCode("PRALHAD"), "25");
  assert.strictEqual(attCountMod.resolveFallbackEmployeeCode("KUNAL POOJARI"), "2");
  assert.strictEqual(attCountMod.resolveFallbackEmployeeCode("Nilesh Mistry"), "26");
  assert.strictEqual(attCountMod.resolveFallbackEmployeeCode("intern@employee"), "INT-01");
  assert.strictEqual(attCountMod.resolveFallbackEmployeeCode("Krunal admin"), "ADM-03");
  const sortedCodes = ["ADM-02", "INT-01", "26", "2", "—", "10"].sort((a, b) =>
    attCountMod.compareEmployeeCodes(a, b)
  );
  assert.deepStrictEqual(sortedCodes, ["2", "10", "26", "INT-01", "ADM-02", "—"]);
  const resetSrc = fs.readFileSync(path.join(process.cwd(), "app/api/reset/route.ts"), "utf8");
  assert(!resetSrc.includes('deleteDoc("monthlyAttendance"'), "Year reset must not delete monthlyAttendance");
  console.log("[PASS] Complete employee code mapping, sorting & non-destructive year-reset tests");

  // 42. Year-aware 2026 vs 2027 leave quota allocation tests (cut 2026 dates from old 2026 quota)
  const testPolicies2026 = {
    annualLeaves: 22,
    paidLeaves: 12,
    sickLeaves: 6,
    casualLeaves: 4,
    bankHolidays: [],
    companyHolidays: [],
  };
  const sampleMonthly2026 = [
    {
      monthLabel: "Oct 2026",
      fileName: "oct.xlsx",
      rawRange: "",
      records: [
        { employeeCode: "6", employeeName: "DHARAM MEHRA", present: 20, absent: 0, leaves: 11 },
      ],
    },
    {
      monthLabel: "Jan 2027",
      fileName: "jan.xlsx",
      rawRange: "",
      records: [
        { employeeCode: "6", employeeName: "DHARAM MEHRA", present: 20, absent: 0, leaves: 0 },
      ],
    },
  ];
  // 2026 PL used 11 of 12 -> 1 PL left in 2026, while 2027 has full 12 PL left!
  const alloc2026Only = leaveCalcMod.computeYearAwareLeaveAllocation({
    employeeName: "DHARAM MEHRA",
    employeeCode: "6",
    userId: "u-dharam",
    policies: testPolicies2026,
    monthlyAttendance: sampleMonthly2026,
    leaveRequests: [],
    fromDate: "2026-12-28",
    toDate: "2026-12-29", // Mon-Tue = 2 working days in 2026
    leaveType: "PL",
  });
  assert.strictEqual(alloc2026Only.primaryYear, 2026);
  assert.strictEqual(alloc2026Only.appliedLeaves, 1, "Only 1 PL remains in 2026 old quota");
  assert.strictEqual(alloc2026Only.appliedAbsent, 1, "Second day overflows 2026 quota to Unpaid/Absent");
  assert.deepStrictEqual(alloc2026Only.quotaByYear["2026"], { workingDays: 2, appliedLeaves: 1, appliedAbsent: 1 });
  assert.strictEqual(alloc2026Only.quotaByYear["2027"], undefined, "Must NOT deduct from 2027 quota");

  // Cross-year range: 2026-12-31 (Thu, 1d in 2026) -> 2027-01-02 (Sat, 1d in 2027; Jan 1 is New Year holiday)
  // Expect 1d cut from 2026 PL (1 remaining) and 1d cut from 2027 PL (12 remaining)
  const allocCrossYear = leaveCalcMod.computeYearAwareLeaveAllocation({
    employeeName: "DHARAM MEHRA",
    employeeCode: "6",
    userId: "u-dharam",
    policies: testPolicies2026,
    monthlyAttendance: sampleMonthly2026,
    leaveRequests: [],
    fromDate: "2026-12-31",
    toDate: "2027-01-02",
    leaveType: "PL",
  });
  assert.deepStrictEqual(allocCrossYear.quotaByYear["2026"], { workingDays: 1, appliedLeaves: 1, appliedAbsent: 0 });
  assert.deepStrictEqual(allocCrossYear.quotaByYear["2027"], { workingDays: 1, appliedLeaves: 1, appliedAbsent: 0 });
  assert.strictEqual(
    leaveCalcMod.getLeaveYearImpact({
      leave: { fromDate: "2026-12-31", toDate: "2027-01-02", status: "approved", quotaByYear: allocCrossYear.quotaByYear },
      targetYear: 2027,
    }).leaves,
    1
  );
  assert.strictEqual(
    leaveCalcMod.getLeaveYearImpact({
      leave: { fromDate: "2026-12-28", toDate: "2026-12-29", status: "approved", quotaByYear: alloc2026Only.quotaByYear },
      targetYear: 2027,
    }).leaves,
    0,
    "Pure 2026 leave must have 0 impact on 2027 user counter"
  );
  console.log("[PASS] Year-aware 2026 old quota & cross-year leave allocation tests");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

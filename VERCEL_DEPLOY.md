# Deploying Droxcare HRIS Portal to Vercel

This project is pre-configured for **Vercel** deployment (`vercel.json` crons, Firestore serverless connection handling, `public/droxcare-logo.png` bundle tracing, and extended `maxDuration` for bulk payslip/holiday emails).

## 1. Prerequisites
- GitHub repository: `https://github.com/internnexgen25-crypto/hr-droxcare.git`
- A [Vercel](https://vercel.com) account linked to that GitHub organization/account
- Firebase project with Firestore enabled & a Service Account key
- Gmail account with 2-Step Verification + App Password (or custom SMTP)

## 2. Import Project in Vercel
1. Go to **Vercel Dashboard → Add New → Project**.
2. Select **`internnexgen25-crypto/hr-droxcare`** from your GitHub repositories.
3. Keep the detected settings:
   - **Framework Preset:** `Next.js`
   - **Build Command:** `npm run build`
   - **Output Directory:** `.next` (default)
   - **Install Command:** `npm install`

## 3. Configure Environment Variables on Vercel
Before clicking **Deploy**, open **Environment Variables** and add the following (for **Production**, and optionally **Preview**):

| Variable | Value / Notes |
|---|---|
| `FIREBASE_PROJECT_ID` | Your Firebase project ID |
| `FIREBASE_CLIENT_EMAIL` | Your Firebase service account `client_email` |
| `FIREBASE_PRIVATE_KEY` | Your service account `private_key` (keep quotes/newlines as `\n`) |
| `SMTP_HOST` | e.g. `smtp.gmail.com` |
| `SMTP_PORT` | `587` |
| `SMTP_USER` | Sender Gmail/SMTP address |
| `SMTP_PASS` | 16-character Gmail App Password (no spaces) |
| `SMTP_FROM` | Same sender email (automatically displayed as `"HRIS Portal" <address>`) |
| `ADMIN_NOTIFICATION_EMAILS` | Comma-separated admin emails for request alerts |
| `SESSION_SECRET` | Random 32+ character string for HMAC session cookies |
| `CRON_SECRET` | Random string used by Vercel Cron to authorize `/api/cron/*` |
| `NEXT_PUBLIC_BASE_URL` | Your live Vercel URL, e.g. `https://hr-droxcare.vercel.app` (no trailing `/`) |

> **Tip:** Generate `SESSION_SECRET` and `CRON_SECRET` cleanly with:
> `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

## 4. Deploy & Verify
1. Click **Deploy** and wait for the Next.js production build to complete.
2. Once live, open your deployment URL (for example `https://hr-droxcare.vercel.app`), sign in to Admin, and update `NEXT_PUBLIC_BASE_URL` if Vercel assigned a different domain (then click **Redeploy** so email approval links match your exact URL).

## 5. Automated Vercel Crons (`vercel.json`)
Vercel automatically reads `vercel.json` and runs:
- **Monthly Payslips + Employee Reports:** `30 11 5 * *` (5th of every month at `11:30 UTC` = `5:00 PM IST`) → `/api/cron/payroll`
- **Tomorrow-Holiday Reminder Emails:** `30 11 * * *` (Daily at `11:30 UTC` = `5:00 PM IST`) → `/api/cron/holiday-reminder`

Make sure `CRON_SECRET` is configured in Vercel **Environment Variables** so scheduled Vercel invocations authenticate automatically via `Authorization: Bearer $CRON_SECRET`.

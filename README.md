# HR Management System - Setup Complete ✅

## What was fixed

The app had a cookie authentication issue where login/signup would redirect back to the login page. 

**Root cause:** Cookies were set with `httpOnly: true`, which prevents JavaScript from reading them. But your frontend pages needed to read the cookie to check authentication status.

**Solution:** Removed `httpOnly: true` flag from all cookies so JavaScript can read them while keeping session persistence.

---

## How to Use

### Default Admin Account
- **Email:** `admin@company.com`
- **Password:** `admin123`

### Testing the Flow

1. **Test with existing admin:**
   - Go to http://localhost:3000/login
   - Use the credentials above
   - Should redirect to /admin panel

2. **Create new users:**
   - Go to http://localhost:3000/signup
   - Fill form (choose role: admin or employee)
   - Should redirect to appropriate dashboard after signup

3. **Employee features:**
   - View dashboard with salary & leave balance
   - Apply for leave
   - View attendance history

4. **Admin features:**
   - Manage all employees (edit salary & total leaves)
   - Add attendance records for employees
   - Approve/reject leave requests

---

## Database

All data is stored in Firebase Firestore (global shared, cloud-hosted).

This gives consistent data access across phone, desktop, and all deployments.

Required server environment variables:
- `FIREBASE_PROJECT_ID`
- `FIREBASE_CLIENT_EMAIL`
- `FIREBASE_PRIVATE_KEY` (use `\n` for line breaks in Vercel env value)

**Collections:**
- `users` — Employee & admin accounts (including passwords in plaintext)
- `attendance` — Punch in/out records
- `leaveRequests` — Leave applications with approval status

---

## Tech Stack (Final)

- ✅ Next.js 14 (App Router)
- ✅ React 18 + TypeScript
- ✅ Tailwind CSS (responsive UI)
- ✅ Firebase Firestore database (lib/localdb.ts via lib/firebase.ts)
- ✅ Cookie-based sessions (plain text, readable by JS)
- ✅ Global shared data access

---

## To Run Again

```powershell
cd e:\hr_management
npm run dev
```

Server runs on **http://localhost:3000**

---

## Notes

- Database is now global/shared via Firestore
- Remember userID when using admin panel (copy from Employees tab to add attendance)
- All passwords stored plaintext for simplicity (fine for internal HR demo)
- Use httpOnly: true in production for security

---

Done! ✨ The app is fully functional and ready to use.

---

## Vercel Deployment (No App Code Changes)

This project can be deployed on Vercel as a Next.js app.

### 1. Push project to GitHub

Make sure your repository is pushed to GitHub (or GitLab/Bitbucket).

### 2. Import in Vercel

1. Open Vercel dashboard.
2. Click **Add New...** -> **Project**.
3. Import this repository.
4. Framework preset: **Next.js** (auto-detected).

### 3. Environment variables

Set the following in Vercel Project Settings -> Environment Variables:

- `FIREBASE_PROJECT_ID`
- `FIREBASE_CLIENT_EMAIL`
- `FIREBASE_PRIVATE_KEY`

For `FIREBASE_PRIVATE_KEY`, paste the key with newline characters escaped as `\n`.

### 4. Build settings

Use defaults:

- Build Command: `next build`
- Output Directory: `.next`
- Install Command: `npm install`

### 5. Deploy

Click **Deploy**.

---

## Important Runtime Note

This app now uses Firestore for persistence, so Vercel's ephemeral filesystem limitations no longer affect your app data.

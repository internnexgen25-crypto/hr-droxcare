/**
 * Next.js instrumentation hook (runs once when the Node.js server starts).
 * Starts the 5th-day 5:00 PM monthly payslip auto-email scheduler automatically.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { initializeApp } = await import("@/lib/initializeApp");
    await initializeApp();
  }
}

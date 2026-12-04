"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import AuthSplitShell from "@/app/components/AuthSplitShell";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [captchaImage, setCaptchaImage] = useState("");
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaAnswer, setCaptchaAnswer] = useState("");
  const [loadingCaptcha, setLoadingCaptcha] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [loading, setLoading] = useState(false);
  const [redirecting, setRedirecting] = useState(false);

  const loadCaptcha = useCallback(async () => {
    setLoadingCaptcha(true);
    try {
      const res = await fetch("/api/auth/captcha", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { imageUrl?: string; token?: string };
      setCaptchaImage(data.imageUrl || "");
      setCaptchaToken(data.token || "");
      setCaptchaAnswer("");
    } catch {
      // Ignore transient load error
    } finally {
      setLoadingCaptcha(false);
    }
  }, []);

  useEffect(() => {
    loadCaptcha();
  }, [loadCaptcha]);

  // Forgot Password states
  const [mode, setMode] = useState<"login" | "forgot">("login");
  const [forgotStep, setForgotStep] = useState<1 | 2>(1);
  const [forgotEmail, setForgotEmail] = useState("");
  const [resetCode, setResetCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showNewPassword, setShowNewPassword] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setSuccess("");
    if (!captchaAnswer.trim()) {
      setError("Please type the characters shown in the CAPTCHA image.");
      return;
    }
    setLoading(true);

    try {
      const res = await fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          password,
          captchaToken,
          captchaAnswer: captchaAnswer.trim(),
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        setError(data.error || "Login failed.");
        loadCaptcha();
        return;
      }

      setRedirecting(true);
      if (data.user.role === "admin") {
        router.push("/admin");
      } else {
        router.push("/employee");
      }
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyEmail(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "verify", email: forgotEmail }),
      });

      const data = await res.json();

      if (!res.ok) {
        setError(data.error || "Verification failed.");
        return;
      }

      setForgotStep(2);
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  async function handleResetPassword(e: React.FormEvent) {
    e.preventDefault();
    setError("");

    if (newPassword !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    if (newPassword.length < 6) {
      setError("Password must be at least 6 characters long.");
      return;
    }

    setLoading(true);

    try {
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "reset",
          email: forgotEmail,
          code: resetCode,
          password: newPassword,
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        setError(data.error || "Reset failed.");
        return;
      }

      setSuccess(data.message);
      setMode("login");
      setForgotStep(1);
      setForgotEmail("");
      setResetCode("");
      setNewPassword("");
      setConfirmPassword("");
      setEmail(forgotEmail);
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  const inputCls =
    "w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-lg text-sm text-[#121214] placeholder:text-slate-400 focus:outline-none focus:border-[#FF5800] focus:ring-2 focus:ring-[#FF5800]/25 transition-all";
  const labelCls = "block text-xs sm:text-sm font-semibold text-[#121214] mb-1.5";
  const btnCls =
    "w-full bg-[#FF5800] hover:bg-[#E04D00] active:scale-[0.99] disabled:opacity-60 text-white font-semibold py-2.5 sm:py-3 rounded-lg shadow-lg shadow-[#FF5800]/30 transition-all text-sm sm:text-base cursor-pointer";

  return (
    <AuthSplitShell
      title={mode === "login" ? "Welcome Back" : "Forgot Password"}
      subtitle={
        mode === "login"
          ? undefined
          : forgotStep === 1
          ? "Enter your registered email to receive a 6-digit OTP"
          : "Enter the OTP sent to your email and choose a new password"
      }
      variant={mode === "login" ? "signin" : "forgot"}
      loadingOverlay={{
        active: (mode === "login" && loading) || redirecting,
        label: redirecting ? "Welcome Back!" : "Signing you in...",
        sublabel: redirecting ? "Opening your Droxcare workspace..." : "Verifying your credentials...",
      }}
      footer={
        <>
          New joinee with an Offer Letter?{" "}
          <Link href="/onboarding" className="text-[#FF5800] hover:text-[#D94A00] font-semibold hover:underline">
            Onboarding Portal
          </Link>
        </>
      }
    >
      {mode === "login" ? (
        <form key="login-form" onSubmit={handleSubmit} className="space-y-4 animate-enter">
          <div>
            <label className={labelCls}>E-mail</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="yourmail@gmail.com"
              className={inputCls}
            />
          </div>

          <div>
            <label className={labelCls}>Password</label>
            <div className="relative">
              <input
                type={showPassword ? "text" : "password"}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className={`${inputCls} pr-10`}
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#FF5800] transition-colors"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  {showPassword ? (
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M3 3l18 18" />
                  ) : (
                    <>
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                    </>
                  )}
                </svg>
              </button>
            </div>
            <div className="mt-1.5 text-right">
              <button
                type="button"
                onClick={() => {
                  setMode("forgot");
                  setError("");
                  setSuccess("");
                  if (email) setForgotEmail(email);
                }}
                className="text-xs text-[#424242] hover:text-[#FF5800] font-medium transition-colors"
              >
                Forgot your password?
              </button>
            </div>
          </div>

          {/* Security Image CAPTCHA */}
          <div>
            <label className={labelCls}>Security Verification</label>
            <div className="flex items-center gap-2.5 mb-2">
              <div className="flex-1 h-[68px] rounded-xl border border-slate-300 bg-[#FFF8F5] overflow-hidden flex items-center justify-center">
                {captchaImage ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={captchaImage}
                    alt="Security CAPTCHA"
                    className="w-full h-full object-contain select-none pointer-events-none"
                    draggable={false}
                  />
                ) : (
                  <span className="text-xs text-slate-400">Loading CAPTCHA...</span>
                )}
              </div>
              <button
                type="button"
                onClick={loadCaptcha}
                disabled={loadingCaptcha}
                title="Refresh CAPTCHA image"
                aria-label="Refresh CAPTCHA image"
                className="h-[68px] px-3.5 rounded-xl border border-slate-300 bg-slate-50 hover:bg-orange-50 hover:border-[#FF5800] text-slate-600 hover:text-[#FF5800] transition-colors flex flex-col items-center justify-center gap-1 text-[11px] font-semibold shrink-0"
              >
                <svg className={`w-4 h-4 ${loadingCaptcha ? "animate-spin" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                </svg>
                <span>Refresh</span>
              </button>
            </div>
            <input
              type="text"
              required
              autoComplete="off"
              spellCheck={false}
              maxLength={8}
              value={captchaAnswer}
              onChange={(e) => setCaptchaAnswer(e.target.value.toUpperCase())}
              placeholder="Type the characters shown above"
              className={`${inputCls} font-mono uppercase tracking-widest`}
            />
          </div>

          {error && (
            <div className="bg-rose-50 border border-rose-200 text-rose-600 text-xs sm:text-sm rounded-lg px-3.5 py-2.5 animate-fade">
              {error}
            </div>
          )}

          {success && (
            <div className="bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs sm:text-sm rounded-lg px-3.5 py-2.5 animate-fade">
              {success}
            </div>
          )}

          <div className="pt-1">
            <button type="submit" disabled={loading} className={btnCls}>
              {loading ? "Signing in..." : "Sign In"}
            </button>
          </div>
        </form>
      ) : (
        <div key={`forgot-${forgotStep}`} className="space-y-4 animate-enter">
          {/* 2-step OTP indicator */}
          <div className="flex items-center justify-center gap-2 mb-2">
            <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold transition-colors ${forgotStep === 1 ? "bg-[#FF5800] text-white" : "bg-emerald-100 text-emerald-700"}`}>
              1. Verify Email
            </span>
            <span className="w-6 h-0.5 bg-slate-200" />
            <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold transition-colors ${forgotStep === 2 ? "bg-[#FF5800] text-white" : "bg-[#F4F5F7] text-slate-400"}`}>
              2. Reset Password
            </span>
          </div>

          {forgotStep === 1 ? (
            <form onSubmit={handleVerifyEmail} className="space-y-4">
              <div>
                <label className={labelCls}>Registered E-mail</label>
                <input
                  type="email"
                  required
                  value={forgotEmail}
                  onChange={(e) => setForgotEmail(e.target.value)}
                  placeholder="yourmail@gmail.com"
                  className={inputCls}
                />
              </div>

              {error && (
                <div className="bg-rose-50 border border-rose-200 text-rose-600 text-xs sm:text-sm rounded-lg px-3.5 py-2.5 animate-fade">
                  {error}
                </div>
              )}

              <button type="submit" disabled={loading} className={btnCls}>
                {loading ? "Sending OTP..." : "Send Verification Code"}
              </button>
            </form>
          ) : (
            <form onSubmit={handleResetPassword} className="space-y-3.5">
              <div className="rounded-lg bg-orange-50/80 border border-orange-200 px-3 py-2 text-xs text-[#121214]">
                OTP dispatched to <strong>{forgotEmail}</strong>. Check your inbox and spam folder.
              </div>

              <div>
                <label className={labelCls}>6-Digit Verification Code</label>
                <input
                  type="text"
                  required
                  value={resetCode}
                  onChange={(e) => setResetCode(e.target.value)}
                  placeholder="Enter 6-digit OTP"
                  className={`${inputCls} font-mono tracking-widest`}
                />
              </div>

              <div>
                <label className={labelCls}>New Password</label>
                <div className="relative">
                  <input
                    type={showNewPassword ? "text" : "password"}
                    required
                    minLength={6}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="••••••••"
                    className={`${inputCls} pr-10`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword((prev) => !prev)}
                    aria-label={showNewPassword ? "Hide password" : "Show password"}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#FF5800] transition-colors"
                  >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      {showNewPassword ? (
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M3 3l18 18" />
                      ) : (
                        <>
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                        </>
                      )}
                    </svg>
                  </button>
                </div>
              </div>

              <div>
                <label className={labelCls}>Confirm Password</label>
                <input
                  type={showNewPassword ? "text" : "password"}
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="••••••••"
                  className={inputCls}
                />
              </div>

              {error && (
                <div className="bg-rose-50 border border-rose-200 text-rose-600 text-xs sm:text-sm rounded-lg px-3.5 py-2.5 animate-fade">
                  {error}
                </div>
              )}

              <button type="submit" disabled={loading} className={btnCls}>
                {loading ? "Resetting..." : "Reset Password"}
              </button>
            </form>
          )}

          <button
            type="button"
            onClick={() => {
              setMode("login");
              setForgotStep(1);
              setError("");
            }}
            className="w-full text-center text-xs sm:text-sm text-[#424242] hover:text-[#FF5800] font-medium transition-colors"
          >
            ← Back to Sign In
          </button>
        </div>
      )}
    </AuthSplitShell>
  );
}

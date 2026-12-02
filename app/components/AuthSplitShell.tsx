"use client";

import React from "react";
import DroxcareLogo from "@/app/components/DroxcareLogo";
import DroxcareLoader from "@/app/components/DroxcareLoader";
import TriangularAmbientBg from "@/app/components/TriangularAmbientBg";

interface AuthSplitShellProps {
  title: string;
  subtitle?: string;
  variant?: "signin" | "forgot" | "signup";
  loadingOverlay?: {
    active: boolean;
    label?: string;
    sublabel?: string;
  };
  children: React.ReactNode;
  footer?: React.ReactNode;
}

export default function AuthSplitShell({
  title,
  subtitle,
  variant = "signin",
  loadingOverlay,
  children,
  footer,
}: AuthSplitShellProps) {
  const badgeText =
    variant === "forgot"
      ? "Account Recovery"
      : variant === "signup"
      ? "Employee Onboarding"
      : "HR & Payroll Portal";

  return (
    <div
      className="min-h-screen w-full relative overflow-hidden flex items-center justify-center p-4 sm:p-6 lg:p-10"
      style={{
        background:
          "radial-gradient(1100px 680px at 14% 16%, rgba(255, 88, 0, 0.34), transparent 58%), radial-gradient(900px 620px at 88% 84%, rgba(255, 172, 128, 0.28), transparent 56%), linear-gradient(135deg, #121214 0%, #1B1319 42%, #5A2008 78%, #FF5800 115%)",
      }}
    >
      {/* Auth Redirect Loader */}
      {loadingOverlay?.active && (
        <DroxcareLoader
          overlay
          label={loadingOverlay.label || "Signing you in..."}
          sublabel={loadingOverlay.sublabel || "Opening your Droxcare workspace..."}
        />
      )}

      {/* Animated Gradient Triangular Mosaic Backdrop */}
      <TriangularAmbientBg variant="dark" className="opacity-90" />

      {/* Subtle Ambient Origami Geometric Backdrop Art */}
      <svg
        aria-hidden="true"
        viewBox="0 0 118 117"
        className="pointer-events-none hidden sm:block absolute -left-24 -bottom-24 w-[420px] h-[420px] opacity-[0.08] text-[#FFAC80]"
        fill="none"
      >
        <polygon points="0,0 82,0 118,36 36,36" fill="#FF5800" />
        <polygon points="82,36 118,36 118,80 82,117" fill="currentColor" />
        <polygon points="0,36 36,36 36,80 55,80 82,117 0,117" fill="currentColor" />
      </svg>

      <svg
        aria-hidden="true"
        viewBox="0 0 118 117"
        className="pointer-events-none hidden sm:block absolute -right-20 -top-20 w-[340px] h-[340px] opacity-[0.09] rotate-12"
        fill="none"
      >
        <polygon points="0,0 82,0 118,36 36,36" fill="#FFFFFF" />
        <polygon points="82,36 118,36 118,80 82,117" fill="#FF5800" />
        <polygon points="0,36 36,36 36,80 55,80 82,117 0,117" fill="#FFAC80" />
      </svg>

      {/* Soft Glowing Droxcare Orange & Peach Halos */}
      <div className="pointer-events-none absolute -top-24 -left-24 w-72 h-72 sm:w-96 sm:h-96 rounded-full bg-[#FF5800]/25 blur-3xl animate-halo" />
      <div className="pointer-events-none absolute -bottom-24 -right-24 w-72 h-72 sm:w-96 sm:h-96 rounded-full bg-[#FFAC80]/25 blur-3xl animate-halo" />

      {/* Centered Crisp White Auth Card for Desktop & Mobile */}
      <div className="relative z-10 w-full max-w-[440px] rounded-3xl auth-lattice-bg shadow-[0_28px_70px_-12px_rgba(0,0,0,0.65)] border border-white/80 overflow-hidden p-7 sm:p-10 animate-enter">
        {/* Signature Top-Right & Bottom-Right Droxcare Orange Corner Rings + Animated Triangle Accents */}
        <div className="pointer-events-none absolute -top-16 -right-16 w-36 h-36 rounded-full border-[16px] border-[#FF5800] opacity-95" />
        <div className="pointer-events-none absolute -bottom-20 -right-12 w-36 h-36 rounded-full border-[16px] border-[#FF5800] opacity-95" />
        <svg
          className="pointer-events-none absolute top-4 left-4 w-6 h-6 text-[#FF5800] opacity-85 animate-tri"
          viewBox="0 0 24 24"
          fill="currentColor"
        >
          <polygon points="0,0 24,0 0,24" />
        </svg>

        <div className="relative z-10 w-full">
          {/* Centered Droxcare Brand Logo + Portal Pill */}
          <div className="flex flex-col items-center mb-6">
            <DroxcareLogo theme="light" size="md" />
            <span className="mt-3 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#FFF4EE] border border-[#FFAC80]/55 text-[11px] font-bold uppercase tracking-wider text-[#B83D00]">
              <span className="w-1.5 h-1.5 rounded-full bg-[#FF5800] animate-pulse" />
              {badgeText}
            </span>
          </div>

          <div className="text-center mb-6">
            <h1 className="text-2xl sm:text-3xl font-extrabold text-[#121214] tracking-tight">
              {title}
            </h1>
            {subtitle && (
              <p className="mt-1.5 text-xs sm:text-sm text-[#424242]">
                {subtitle}
              </p>
            )}
          </div>

          {children}

          {footer && (
            <div className="mt-7 text-center text-xs sm:text-sm text-[#424242]">
              {footer}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

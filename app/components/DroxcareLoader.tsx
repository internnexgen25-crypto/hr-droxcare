"use client";

import React, { useId } from "react";
import Image from "next/image";
import TriangularAmbientBg from "@/app/components/TriangularAmbientBg";

interface DroxcareLoaderProps {
  label?: string;
  sublabel?: string;
  overlay?: boolean;
  fadingOut?: boolean;
  isLanding?: boolean;
}

/**
 * Full-screen animated Droxcare brand loading & landing screen featuring the
 * geometric origami D emblem, orbital gradient arcs, triangular mosaic, and sweeping loader bar.
 */
export default function DroxcareLoader({
  label = "Loading Droxcare",
  sublabel = "Preparing your HR workspace...",
  overlay = false,
  fadingOut = false,
  isLanding = false,
}: DroxcareLoaderProps) {
  const ringGradId = useId().replace(/:/g, "");
  return (
    <div
      className={`${
        overlay ? "fixed inset-0 z-[120] h-[100dvh] w-screen" : "relative min-h-screen w-full"
      } bg-[#F8F9FA] text-[#121214] overflow-hidden flex flex-col items-center justify-center p-6 transition-all duration-500 ease-out ${
        fadingOut ? "opacity-0 scale-[1.02] pointer-events-none" : "opacity-100 scale-100"
      }`}
      role="status"
      aria-live="polite"
      aria-label={label}
    >
      {/* Animated Droxcare triangular mosaic */}
      <TriangularAmbientBg variant="light" />

      {/* Warm Droxcare orange & peach ambient aura */}
      <div className="pointer-events-none absolute w-80 h-80 sm:w-[440px] sm:h-[440px] rounded-full bg-[#FF5800]/[0.14] blur-3xl animate-halo" />
      <div className="pointer-events-none absolute w-56 h-56 sm:w-72 sm:h-72 rounded-full bg-[#FFAC80]/[0.24] blur-2xl animate-pulse" />

      {/* Corner Droxcare geometric wedge accents */}
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className="pointer-events-none absolute top-0 left-0 w-16 h-16 sm:w-24 sm:h-24 text-[#FF5800]/20"
        fill="currentColor"
      >
        <polygon points="0,0 24,0 0,24" />
      </svg>
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className="pointer-events-none absolute bottom-0 right-0 w-16 h-16 sm:w-24 sm:h-24 text-[#121214]/10"
        fill="currentColor"
      >
        <polygon points="24,0 24,24 0,24" />
      </svg>

      <div className="relative z-10 flex flex-col items-center text-center max-w-sm">
        {isLanding && (
          <div className="mb-6 inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-white/95 border border-[#FFAC80]/60 shadow-sm text-[11px] font-bold uppercase tracking-[0.18em] text-[#B83D00]">
            <span className="w-2 h-2 rounded-full bg-[#FF5800] animate-pulse" />
            <span>Welcome to Droxcare</span>
          </div>
        )}

        {/* Orbital Geometric Logo Emblem */}
        <div className="relative w-32 h-32 sm:w-36 sm:h-36 flex items-center justify-center mb-6">
          {/* Outer rotating orange gradient arc */}
          <svg
            viewBox="0 0 120 120"
            className="absolute inset-0 w-full h-full animate-drox-orbit"
            fill="none"
          >
            <circle
              cx="60"
              cy="60"
              r="54"
              stroke={`url(#${ringGradId})`}
              strokeWidth="3.5"
              strokeDasharray="195 145"
              strokeLinecap="round"
            />
            <defs>
              <linearGradient id={ringGradId} x1="0" y1="0" x2="120" y2="120" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#FF5800" />
                <stop offset="60%" stopColor="#FFAC80" />
                <stop offset="100%" stopColor="#FF5800" stopOpacity="0.1" />
              </linearGradient>
            </defs>
          </svg>

          {/* Inner counter-rotating subtle Ink dashed ring */}
          <svg
            viewBox="0 0 120 120"
            className="absolute inset-0 w-full h-full animate-drox-orbit-reverse opacity-75"
            fill="none"
          >
            <circle
              cx="60"
              cy="60"
              r="45"
              stroke="#121214"
              strokeOpacity="0.16"
              strokeWidth="1.5"
              strokeDasharray="18 14"
              strokeLinecap="round"
            />
          </svg>

          {/* Center White Medallion + Official Droxcare Emblem */}
          <div className="relative w-24 h-24 rounded-3xl bg-white shadow-[0_18px_42px_-10px_rgba(255,88,0,0.38)] border border-[#FFAC80]/50 flex items-center justify-center">
            <Image
              src="/droxcare-logo.png"
              alt="Droxcare"
              width={118}
              height={118}
              priority
              draggable={false}
              className="w-16 h-16 sm:w-[70px] sm:h-[70px] object-contain animate-drox-facet select-none"
            />
          </div>
        </div>

        {/* Droxcare Wordmark */}
        <div className="flex items-center gap-2.5 mb-3">
          <span className="text-3xl sm:text-4xl font-extrabold tracking-tight text-[#121214]">
            Droxcare
          </span>
          <span className="text-[10px] font-extrabold uppercase tracking-[0.2em] px-2.5 py-0.5 rounded-full bg-[#121214] text-[#FFAC80]">
            HRMS
          </span>
        </div>

        {isLanding && (
          <p className="text-xs sm:text-sm font-medium text-[#424242] mb-5">
            Smart Attendance, Leave Management &amp; Payroll Automation
          </p>
        )}

        {/* Sweeping Droxcare Orange Progress Bar */}
        <div className="w-56 sm:w-64 h-1.5 rounded-full bg-[#121214]/10 overflow-hidden mb-3.5 relative">
          <div className="absolute inset-y-0 w-[45%] rounded-full bg-gradient-to-r from-[#FF5800] via-[#FFAC80] to-[#FF5800] animate-drox-bar" />
        </div>

        <p className="text-sm font-bold text-[#121214] tracking-tight">{label}</p>
        <p className="text-xs text-[#424242]/80 mt-0.5">{sublabel}</p>
      </div>
    </div>
  );
}

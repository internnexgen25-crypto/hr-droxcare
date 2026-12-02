"use client";

import React from "react";
import Image from "next/image";

interface DroxcareLogoProps {
  theme?: "dark" | "light" | "white-mark";
  size?: "sm" | "md" | "lg";
  showWordmark?: boolean;
  subtitle?: string;
}

export default function DroxcareLogo({
  theme = "light",
  size = "md",
  showWordmark = true,
  subtitle,
}: DroxcareLogoProps) {
  const iconDim = size === "sm" ? "w-8 h-8" : size === "lg" ? "w-12 h-12" : "w-10 h-10";
  const textSize = size === "sm" ? "text-base" : size === "lg" ? "text-2xl" : "text-lg";
  const textColor = theme === "light" ? "text-[#121214]" : "text-white";
  const subColor = theme === "light" ? "text-[#424242]" : "text-[#FFAC80]/90";
  const markFilter = theme === "white-mark" ? "brightness-0 invert" : "";

  return (
    <div className="inline-flex items-center gap-2.5 select-none">
      {/* Official transparent-background Droxcare brand mark */}
      <Image
        src="/droxcare-logo.png"
        alt="Droxcare Logo"
        width={118}
        height={118}
        priority
        draggable={false}
        className={`${iconDim} shrink-0 object-contain drop-shadow-sm select-none ${markFilter}`}
      />

      {showWordmark && (
        <div className="leading-none">
          <div className={`${textSize} font-extrabold tracking-tight ${textColor}`}>
            Droxcare
          </div>
          {subtitle && (
            <div className={`text-[11px] font-medium mt-1 ${subColor}`}>
              {subtitle}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

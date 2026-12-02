"use client";

import React from "react";

interface TriangularAmbientBgProps {
  variant?: "orange" | "dark" | "light";
  className?: string;
}

const TRIANGLES = [
  { pts: "0,0 100,0 0,100", delay: "0s", dur: "4.6s", op: 0.24 },
  { pts: "100,0 200,0 100,100", delay: "0.9s", dur: "5.4s", op: 0.14 },
  { pts: "100,100 200,0 200,100", delay: "1.6s", dur: "4.8s", op: 0.28 },
  { pts: "200,0 300,0 300,100", delay: "0.4s", dur: "5.2s", op: 0.18 },
  { pts: "0,100 100,100 100,200", delay: "1.1s", dur: "6.0s", op: 0.2 },
  { pts: "100,100 200,100 100,200", delay: "2.1s", dur: "4.5s", op: 0.15 },
  { pts: "200,100 300,100 200,200", delay: "0.7s", dur: "5.7s", op: 0.26 },
  { pts: "200,200 300,100 300,200", delay: "1.8s", dur: "4.9s", op: 0.16 },
  { pts: "0,200 100,200 0,300", delay: "1.3s", dur: "5.1s", op: 0.22 },
  { pts: "100,200 200,200 200,300", delay: "0.2s", dur: "5.8s", op: 0.19 },
  { pts: "200,200 300,200 300,300", delay: "1.5s", dur: "4.7s", op: 0.25 },
];

export default function TriangularAmbientBg({
  variant = "orange",
  className = "",
}: TriangularAmbientBgProps) {
  const gradStart =
    variant === "orange"
      ? "#FFAC80"
      : variant === "dark"
      ? "#FF5800"
      : "#FF5800";
  const gradEnd =
    variant === "orange"
      ? "#E04800"
      : variant === "dark"
      ? "#FFAC80"
      : "#FFAC80";

  const baseOpacity = variant === "light" ? 0.16 : variant === "dark" ? 0.18 : 0.35;

  return (
    <svg
      viewBox="0 0 300 300"
      preserveAspectRatio="xMidYMid slice"
      className={`pointer-events-none absolute inset-0 w-full h-full ${className}`}
      style={{ opacity: baseOpacity }}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={`droxTriGrad-${variant}`} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={gradStart} />
          <stop offset="100%" stopColor={gradEnd} />
        </linearGradient>
      </defs>
      {TRIANGLES.map((t, i) => (
        <polygon
          key={i}
          points={t.pts}
          fill={`url(#droxTriGrad-${variant})`}
          fillOpacity={t.op}
          className="animate-tri"
          style={{
            animationDelay: t.delay,
            animationDuration: t.dur,
          }}
        />
      ))}
    </svg>
  );
}

"use client";

import React from "react";

export interface DonutSegment {
  label: string;
  value: number;
  color: string;
  bgDot: string;
}

interface AttendanceDonutChartProps {
  title: string;
  centerLabel: string;
  centerValue: string;
  segments: DonutSegment[];
}

export default function AttendanceDonutChart({
  title,
  centerLabel,
  centerValue,
  segments,
}: AttendanceDonutChartProps) {
  const total = segments.reduce((sum, s) => sum + Math.max(0, s.value), 0);
  const radius = 54;
  const circumference = 2 * Math.PI * radius;

  let cumulativeOffset = 0;

  return (
    <div className="hris-card p-5 sm:p-6 animate-enter stagger-2">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-base sm:text-lg font-bold text-[#121214]">{title}</h3>
        <span className="text-xs font-semibold text-[#FF5800] bg-orange-50 px-2.5 py-1 rounded-full">
          Live Stats
        </span>
      </div>

      <div className="flex flex-col sm:flex-row items-center gap-6">
        <div className="relative w-40 h-40 flex items-center justify-center shrink-0">
          <svg className="w-40 h-40 -rotate-90" viewBox="0 0 140 140">
            <circle
              cx="70"
              cy="70"
              r={radius}
              fill="none"
              stroke="#F4F5F7"
              strokeWidth="15"
            />
            {total > 0 &&
              segments.map((seg) => {
                const val = Math.max(0, seg.value);
                if (val === 0) return null;
                const pct = val / total;
                const dash = pct * circumference;
                const gap = circumference - dash;
                const offset = -cumulativeOffset;
                cumulativeOffset += dash;
                return (
                  <circle
                    key={seg.label}
                    cx="70"
                    cy="70"
                    r={radius}
                    fill="none"
                    stroke={seg.color}
                    strokeWidth="15"
                    strokeLinecap="round"
                    strokeDasharray={`${dash} ${gap}`}
                    strokeDashoffset={offset}
                    className="transition-all duration-700 ease-out"
                  />
                );
              })}
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
            <div className="w-20 h-20 rounded-full bg-orange-50/90 flex flex-col items-center justify-center shadow-inner">
              <span className="text-xl font-extrabold text-[#121214] leading-tight">{centerValue}</span>
              <span className="text-[10px] font-semibold text-[#FF5800] uppercase tracking-wide">{centerLabel}</span>
            </div>
          </div>
        </div>

        <div className="flex-1 w-full space-y-2.5">
          {segments.map((seg) => {
            const pct = total > 0 ? Math.round((Math.max(0, seg.value) / total) * 100) : 0;
            return (
              <div key={seg.label} className="flex items-center justify-between text-xs sm:text-sm">
                <div className="flex items-center gap-2.5">
                  <span className={`w-3 h-3 rounded-full ${seg.bgDot}`} />
                  <span className="font-medium text-slate-600">{seg.label}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-bold text-slate-800">{seg.value}</span>
                  <span className="text-xs text-slate-400 w-9 text-right">{pct}%</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

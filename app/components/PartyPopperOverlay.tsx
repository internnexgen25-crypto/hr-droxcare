"use client";

import React, { useEffect } from "react";

interface PartyPopperOverlayProps {
  visible: boolean;
  title?: string;
  subtitle?: string;
  onDone?: () => void;
}

const CONFETTI_COLORS = [
  "#FF5800",
  "#F59E0B",
  "#10B981",
  "#3B82F6",
  "#EC4899",
  "#8B5CF6",
  "#FBBF24",
];

const PARTICLES = Array.from({ length: 48 }, (_, i) => {
  const left = ((i * 21 + (i % 3) * 7) % 98) + 1;
  const delay = ((i * 19) % 45) / 100;
  const dur = 2.1 + ((i * 13) % 14) / 10;
  const tx = ((i % 2 === 0 ? 1 : -1) * (25 + ((i * 17) % 110))).toString() + "px";
  const rot = ((i % 2 === 0 ? 1 : -1) * (360 + ((i * 47) % 540))).toString() + "deg";
  const size = 8 + (i % 4) * 3;
  const color = CONFETTI_COLORS[i % CONFETTI_COLORS.length];
  const isCircle = i % 5 === 0;
  const isRibbon = i % 3 === 0;
  return { id: i, left, delay, dur, tx, rot, size, color, isCircle, isRibbon };
});

export default function PartyPopperOverlay({
  visible,
  title = "Company Holiday Declared!",
  subtitle,
  onDone,
}: PartyPopperOverlayProps) {
  useEffect(() => {
    if (!visible || !onDone) return;
    const timer = setTimeout(() => {
      onDone();
    }, 3600);
    return () => clearTimeout(timer);
  }, [visible, onDone]);

  if (!visible) return null;

  return (
    <div
      className="fixed inset-0 z-[120] pointer-events-none flex items-center justify-center overflow-hidden"
      aria-live="polite"
    >
      {/* Confetti Rain */}
      {PARTICLES.map((p) => (
        <span
          key={p.id}
          className="confetti-piece"
          style={
            {
              left: `${p.left}%`,
              width: p.isRibbon ? `${Math.round(p.size * 0.55)}px` : `${p.size}px`,
              height: p.isRibbon ? `${Math.round(p.size * 1.9)}px` : `${p.size}px`,
              backgroundColor: p.color,
              borderRadius: p.isCircle ? "9999px" : "2px",
              animationDelay: `${p.delay}s`,
              "--dur": `${p.dur}s`,
              "--tx": p.tx,
              "--rot": p.rot,
            } as React.CSSProperties
          }
        />
      ))}

      {/* Festive Pop Card */}
      <div className="party-pop-card pointer-events-auto mx-4 max-w-md w-full rounded-3xl bg-[#121214] text-white p-6 shadow-2xl border-2 border-[#FF5800] text-center relative">
        <div className="text-5xl leading-none mb-3 select-none">🎉🥳🎊</div>
        <div className="inline-block px-3 py-1 rounded-full bg-[#FF5800]/25 border border-[#FFAC80]/40 text-[#FFAC80] text-[11px] font-bold tracking-widest uppercase mb-2">
          Holiday Celebration
        </div>
        <h3 className="text-xl font-extrabold tracking-tight">{title}</h3>
        {subtitle && (
          <p className="text-xs sm:text-sm text-slate-300 mt-1.5 leading-relaxed">
            {subtitle}
          </p>
        )}
        {onDone && (
          <button
            type="button"
            onClick={onDone}
            className="mt-4 px-4 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-semibold text-white transition-colors"
          >
            Awesome!
          </button>
        )}
      </div>
    </div>
  );
}

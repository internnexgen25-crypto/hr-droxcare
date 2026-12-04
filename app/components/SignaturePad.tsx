"use client";

import React, { useEffect, useRef, useState } from "react";

interface SignaturePadProps {
  value: string;
  onChange: (dataUrl: string) => void;
  defaultTypedName?: string;
  label?: string;
}

/**
 * High-resolution interactive Digital Signature pad supporting:
 * 1) Smooth mouse/touch freehand drawing
 * 2) Executive calligraphic typed signature rendered to PNG
 * 3) Uploading a signature PNG/JPG image
 */
export function SignaturePad({
  value,
  onChange,
  defaultTypedName = "",
  label = "Digital Signature",
}: SignaturePadProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  const [mode, setMode] = useState<"draw" | "type" | "upload">("draw");
  const [typedText, setTypedText] = useState(defaultTypedName);
  const [isDrawing, setIsDrawing] = useState(false);

  useEffect(() => {
    if (defaultTypedName && !typedText) {
      setTypedText(defaultTypedName);
    }
  }, [defaultTypedName, typedText]);

  const exportCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    onChange(canvas.toDataURL("image/png"));
  };

  const clearCanvas = () => {
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext("2d");
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    }
    lastPointRef.current = null;
    onChange("");
  };

  const getCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!ctx || !canvas) return;
    const pt = getCoords(e);
    ctx.lineWidth = 2.8;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#0F172A";
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
    lastPointRef.current = pt;
    setIsDrawing(true);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawing) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!ctx) return;
    const pt = getCoords(e);
    const prev = lastPointRef.current;
    if (prev) {
      const midX = (prev.x + pt.x) / 2;
      const midY = (prev.y + pt.y) / 2;
      ctx.quadraticCurveTo(prev.x, prev.y, midX, midY);
      ctx.stroke();
    } else {
      ctx.lineTo(pt.x, pt.y);
      ctx.stroke();
    }
    lastPointRef.current = pt;
  };

  const onPointerUp = () => {
    if (!isDrawing) return;
    setIsDrawing(false);
    lastPointRef.current = null;
    exportCanvas();
  };

  const renderTypedSignature = (text: string) => {
    setTypedText(text);
    const trimmed = text.trim();
    if (!trimmed) {
      onChange("");
      return;
    }
    const off = document.createElement("canvas");
    off.width = 520;
    off.height = 140;
    const ctx = off.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, off.width, off.height);
    ctx.fillStyle = "#0F172A";
    ctx.font = "italic 600 44px 'Brush Script MT', 'Segoe Script', Georgia, serif";
    ctx.textBaseline = "middle";
    ctx.fillText(trimmed, 24, 70, 470);
    onChange(off.toDataURL("image/png"));
  };

  const handleUploadImage = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const w = 480;
        const h = 135;
        const off = document.createElement("canvas");
        off.width = w;
        off.height = h;
        const ctx = off.getContext("2d");
        if (!ctx) return;
        const scale = Math.min((w - 20) / img.width, (h - 16) / img.height);
        const dw = img.width * scale;
        const dh = img.height * scale;
        ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
        onChange(off.toDataURL("image/png"));
      };
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="text-xs font-bold text-slate-700">{label}</label>
        <div className="inline-flex rounded-xl bg-slate-100 p-1 text-[11px] font-bold">
          {(["draw", "type", "upload"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMode(m)}
              className={`px-2.5 py-1 rounded-lg capitalize transition-colors ${
                mode === m
                  ? "bg-white text-[#121214] shadow-sm"
                  : "text-slate-500 hover:text-slate-800"
              }`}
            >
              {m}
            </button>
          ))}
        </div>
      </div>

      {mode === "draw" && (
        <div className="space-y-2">
          <div className="rounded-xl border-2 border-dashed border-slate-300 bg-white overflow-hidden relative">
            <canvas
              ref={canvasRef}
              width={520}
              height={145}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              className="w-full h-36 touch-none cursor-crosshair block"
            />
            <div className="pointer-events-none absolute inset-x-6 bottom-5 border-b border-slate-200/80" />
          </div>
          <div className="flex items-center justify-between text-[11px] text-slate-500">
            <span>Sign cleanly on the baseline above</span>
            <button
              type="button"
              onClick={clearCanvas}
              className="font-semibold text-rose-600 hover:underline"
            >
              Clear Pad
            </button>
          </div>
        </div>
      )}

      {mode === "type" && (
        <div className="space-y-2">
          <input
            type="text"
            value={typedText}
            onChange={(e) => renderTypedSignature(e.target.value)}
            placeholder="Type your full signature name..."
            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
          />
          {!value && typedText.trim() && (
            <button
              type="button"
              onClick={() => renderTypedSignature(typedText)}
              className="text-xs font-semibold text-[#FF5800] hover:underline"
            >
              Generate Signature Specimen
            </button>
          )}
        </div>
      )}

      {mode === "upload" && (
        <label className="flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 hover:bg-slate-100 p-4 cursor-pointer transition-colors">
          <span className="text-xs font-semibold text-slate-700">
            Click to upload signature image (PNG / JPG)
          </span>
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleUploadImage(f);
              e.target.value = "";
            }}
          />
        </label>
      )}

      {value && (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50/70 p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 text-[10px] font-extrabold uppercase tracking-wider text-emerald-700">
              ✓ Digital Signature Specimen Ready
            </span>
            <button
              type="button"
              onClick={clearCanvas}
              className="text-xs font-semibold text-slate-500 hover:text-rose-600 shrink-0"
            >
              Remove
            </button>
          </div>
          <div className="flex items-center gap-3 bg-white rounded-lg border border-emerald-200 px-3 py-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={value}
              alt="Digital signature preview"
              className="h-11 max-w-[180px] object-contain"
            />
            <div className="text-[10px] text-slate-500 border-l border-slate-200 pl-3 leading-snug">
              <div className="font-bold text-slate-800">Nexgen Consumer Electronics Pvt. Ltd.</div>
              <div>Cryptographic SHA-256 Seal Applied on Issue</div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

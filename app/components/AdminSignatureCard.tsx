"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { SignaturePad } from "@/app/components/SignaturePad";
import type { DigitalSignatureConfig } from "@/lib/types";

export function AdminSignatureCard({
  defaultName = "",
  defaultTitle = "Managing Director / Authorized HR Signatory",
}: {
  defaultName?: string;
  defaultTitle?: string;
}) {
  const [config, setConfig] = useState<DigitalSignatureConfig | null>(null);
  const [signatoryName, setSignatoryName] = useState(defaultName);
  const [signatoryTitle, setSignatoryTitle] = useState(defaultTitle);
  const [signatureDataUrl, setSignatureDataUrl] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/signatures");
        const data = await res.json().catch(() => ({}));
        if (active && res.ok && data.signature) {
          setConfig(data.signature);
          setSignatoryName(data.signature.signatoryName || defaultName);
          setSignatoryTitle(data.signature.signatoryTitle || defaultTitle);
          setSignatureDataUrl(data.signature.signatureDataUrl || "");
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [defaultName, defaultTitle]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    if (!signatoryName.trim()) {
      setMsg({ type: "error", text: "Please enter Signatory Name." });
      return;
    }
    if (!signatureDataUrl) {
      setMsg({ type: "error", text: "Please draw, type, or upload your official signature." });
      return;
    }

    setSaving(true);
    try {
      const res = await fetch("/api/signatures", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          signatoryName: signatoryName.trim(),
          signatoryTitle: signatoryTitle.trim(),
          signatureDataUrl,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMsg({ type: "error", text: data.error || "Failed to save signature." });
        return;
      }
      if (data.signature) setConfig(data.signature);
      setMsg({
        type: "success",
        text: data.message || "Official Digital Signature saved & stamped on Offer/Warning letters.",
      });
    } catch {
      setMsg({ type: "error", text: "Network error saving digital signature." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSave} className="hris-card p-6 sm:p-7 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base sm:text-lg font-bold text-[#121214]">
            Official Digital Signature &amp; Verification Seal
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Automatically embedded on Offer Letters &amp; Warning Letters with a portal-verifiable Certificate ID.
          </p>
        </div>
        <Link
          href={config?.signatureId ? `/verify?code=${encodeURIComponent(config.signatureId)}` : "/verify"}
          target="_blank"
          className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-[#FFF4EE] text-xs font-bold text-[#121214] hover:text-[#FF5800] transition-colors shrink-0"
        >
          Open Verification Portal ↗
        </Link>
      </div>

      {config?.signatureId && (
        <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-emerald-800 font-semibold">
            Active Seal ID: <strong className="font-mono">{config.signatureId}</strong>
          </span>
          <Link
            href={`/verify?code=${encodeURIComponent(config.signatureId)}`}
            target="_blank"
            className="text-emerald-700 font-bold hover:underline"
          >
            Verify Authenticity ✓
          </Link>
        </div>
      )}

      {msg && (
        <div
          className={`p-3 rounded-xl border text-xs font-semibold ${
            msg.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-700"
              : "bg-rose-50 border-rose-200 text-rose-700"
          }`}
        >
          {msg.text}
        </div>
      )}

      {loading ? (
        <p className="text-xs text-slate-500">Loading signature configuration...</p>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                Authorized Signatory Name
              </label>
              <input
                type="text"
                required
                value={signatoryName}
                onChange={(e) => setSignatoryName(e.target.value)}
                placeholder="e.g. Akshay Parakh"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                Designation / Title
              </label>
              <input
                type="text"
                value={signatoryTitle}
                onChange={(e) => setSignatoryTitle(e.target.value)}
                placeholder="e.g. Director & HR Head"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
              />
            </div>
          </div>

          <SignaturePad
            value={signatureDataUrl}
            onChange={setSignatureDataUrl}
            defaultTypedName={signatoryName}
            label="Admin Signature Specimen"
          />

          <div className="pt-2 flex justify-end border-t border-slate-100">
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2.5 rounded-xl bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-60 text-white text-xs sm:text-sm font-bold shadow-sm transition-colors"
            >
              {saving ? "Saving Digital Signature..." : "Save Official Digital Signature"}
            </button>
          </div>
        </>
      )}
    </form>
  );
}

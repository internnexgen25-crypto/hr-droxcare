"use client";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import DroxcareLogo from "@/app/components/DroxcareLogo";

interface VerifyResult {
  verified: boolean;
  sealValid?: boolean;
  kind?: "admin_signature" | "offer_letter" | "warning_letter";
  certificateId?: string;
  status?: string;
  warningLevel?: string;
  subject?: string;
  incidentDate?: string;
  employeeName?: string;
  employeeCode?: string;
  designation?: string;
  department?: string;
  dateOfJoining?: string;
  grossSalary?: number;
  annualCtc?: number;
  signatoryName?: string;
  signatoryTitle?: string;
  signatureDataUrl?: string;
  adminSignatureCode?: string;
  employeeSignedAt?: string | null;
  employeeSignatureName?: string | null;
  acknowledgedByEmployee?: boolean;
  acknowledgedAt?: string | null;
  issuedAt?: string;
  updatedAt?: string;
  error?: string;
}

function VerifyPortalInner() {
  const searchParams = useSearchParams();
  const initialCode = searchParams.get("code") || "";

  const [codeInput, setCodeInput] = useState(initialCode);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<VerifyResult | null>(null);
  const [errorMsg, setErrorMsg] = useState("");

  const runVerify = useCallback(async (targetCode: string) => {
    const clean = targetCode.trim().toUpperCase();
    if (!clean) return;
    setLoading(true);
    setErrorMsg("");
    setResult(null);
    try {
      const res = await fetch(`/api/signatures/verify?code=${encodeURIComponent(clean)}`);
      const data = (await res.json().catch(() => ({}))) as VerifyResult;
      if (!res.ok || !data.verified) {
        setErrorMsg(
          data.error || `No verified Droxcare signature or document found for "${clean}".`
        );
        return;
      }
      setResult(data);
    } catch {
      setErrorMsg("Verification service unavailable. Please retry.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialCode) {
      setCodeInput(initialCode);
      runVerify(initialCode);
    }
  }, [initialCode, runVerify]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    runVerify(codeInput);
  };

  return (
    <div className="min-h-screen bg-[#F8F9FA] text-[#121214] py-10 px-4">
      <div className="max-w-2xl mx-auto space-y-6">
        <div className="bg-[#121214] text-white rounded-3xl p-6 sm:p-8 shadow-xl border-b-4 border-[#FF5800] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <DroxcareLogo theme="dark" showWordmark={false} size="md" />
            <div>
              <div className="text-xs font-bold uppercase tracking-wider text-[#FFAC80]">
                Droxcare Security Trust Center
              </div>
              <h1 className="text-xl sm:text-2xl font-extrabold">
                Digital Signature &amp; Letter Verification
              </h1>
            </div>
          </div>
          <Link
            href="/login"
            className="px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-bold transition-colors shrink-0"
          >
            Portal Login
          </Link>
        </div>

        <form
          onSubmit={handleSubmit}
          className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-7 shadow-sm space-y-4"
        >
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              Enter Verification / Certificate ID
            </label>
            <div className="flex flex-col sm:flex-row gap-2.5">
              <input
                type="text"
                required
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
                placeholder="e.g. DXC-OFR-XXXXXX, DXC-WRN-XXXXXX, or DXC-SIG-XXXXXX"
                className="flex-1 px-4 py-2.5 rounded-xl border border-slate-300 font-mono text-sm uppercase focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
              />
              <button
                type="submit"
                disabled={loading || !codeInput.trim()}
                className="px-6 py-2.5 rounded-xl bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-60 text-white text-sm font-bold transition-colors shrink-0"
              >
                {loading ? "Verifying..." : "Verify Seal"}
              </button>
            </div>
            <p className="text-[11px] text-slate-500 mt-1.5">
              Verifies Authorized HR Digital Signatures, Offer Letters, and Warning Letters issued from Droxcare HRIS Portal.
            </p>
          </div>
        </form>

        {errorMsg && (
          <div className="bg-rose-50 border border-rose-200 rounded-2xl p-5 text-sm text-rose-700 font-semibold">
            ✗ {errorMsg}
          </div>
        )}

        {result && result.verified && (
          <div className="bg-white rounded-3xl border-2 border-emerald-400 p-6 sm:p-8 shadow-sm space-y-5">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-100 text-emerald-800 text-xs font-extrabold">
                  ✓ AUTHENTIC DIGITAL SEAL VERIFIED
                </span>
                <h2 className="text-lg font-extrabold text-[#121214] mt-2">
                  {result.kind === "admin_signature"
                    ? "Authorized HR Signatory Certificate"
                    : result.kind === "offer_letter"
                    ? "Official Droxcare Offer Letter"
                    : `Official HR Notice (${result.warningLevel || "Warning Letter"})`}
                </h2>
              </div>
              <div className="text-right font-mono text-xs font-bold text-slate-600">
                {result.certificateId}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs sm:text-sm">
              {result.employeeName && (
                <div className="rounded-xl bg-slate-50 p-3.5 border border-slate-200">
                  <div className="text-[10px] font-bold uppercase text-slate-400">Employee</div>
                  <div className="font-bold text-[#121214] mt-0.5">
                    {result.employeeName} ({result.employeeCode || "—"})
                  </div>
                  {result.designation && (
                    <div className="text-xs text-slate-500">
                      {result.designation} • {result.department}
                    </div>
                  )}
                </div>
              )}

              <div className="rounded-xl bg-slate-50 p-3.5 border border-slate-200">
                <div className="text-[10px] font-bold uppercase text-slate-400">
                  Authorized Signatory
                </div>
                <div className="font-bold text-[#121214] mt-0.5">{result.signatoryName}</div>
                <div className="text-xs text-slate-500">{result.signatoryTitle}</div>
                {result.adminSignatureCode && (
                  <div className="text-[11px] font-mono text-emerald-700 mt-0.5">
                    Signature ID: {result.adminSignatureCode}
                  </div>
                )}
              </div>

              {result.kind === "offer_letter" && (
                <>
                  <div className="rounded-xl bg-slate-50 p-3.5 border border-slate-200">
                    <div className="text-[10px] font-bold uppercase text-slate-400">
                      Offer Status
                    </div>
                    <div className="font-bold text-emerald-700 capitalize mt-0.5">
                      {result.status === "signed"
                        ? `Signed by ${result.employeeSignatureName}`
                        : result.status?.replace("_", " ")}
                    </div>
                    {result.employeeSignedAt && (
                      <div className="text-[11px] text-slate-500">
                        {result.employeeSignedAt.slice(0, 19).replace("T", " ")}
                      </div>
                    )}
                  </div>
                  <div className="rounded-xl bg-slate-50 p-3.5 border border-slate-200">
                    <div className="text-[10px] font-bold uppercase text-slate-400">
                      Compensation
                    </div>
                    <div className="font-bold text-[#121214] mt-0.5">
                      ₹{Math.round(result.grossSalary || 0).toLocaleString("en-IN")} / month
                    </div>
                    <div className="text-xs text-slate-500">
                      Annual CTC: ₹{Math.round(result.annualCtc || 0).toLocaleString("en-IN")}
                    </div>
                  </div>
                </>
              )}

              {result.kind === "warning_letter" && (
                <>
                  <div className="rounded-xl bg-slate-50 p-3.5 border border-slate-200">
                    <div className="text-[10px] font-bold uppercase text-slate-400">Subject</div>
                    <div className="font-bold text-[#121214] mt-0.5">{result.subject}</div>
                    <div className="text-xs text-slate-500">Incident: {result.incidentDate}</div>
                  </div>
                  <div className="rounded-xl bg-slate-50 p-3.5 border border-slate-200">
                    <div className="text-[10px] font-bold uppercase text-slate-400">
                      Employee Acknowledgement
                    </div>
                    <div className="font-bold text-[#121214] mt-0.5">
                      {result.acknowledgedByEmployee ? "Acknowledged ✓" : "Issued"}
                    </div>
                    {result.acknowledgedAt && (
                      <div className="text-xs text-slate-500">
                        {result.acknowledgedAt.slice(0, 10)}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>

            {result.signatureDataUrl && (
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 flex items-center justify-between">
                <span className="text-xs font-bold text-slate-600">
                  Registered Digital Signature On File:
                </span>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={result.signatureDataUrl}
                  alt="Registered Digital Signature"
                  className="h-12 max-w-[180px] object-contain bg-white rounded-xl border border-slate-200 px-3 py-1"
                />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default function VerifyPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-[#F8F9FA] text-sm text-slate-500">
          Loading Verification Portal...
        </div>
      }
    >
      <VerifyPortalInner />
    </Suspense>
  );
}

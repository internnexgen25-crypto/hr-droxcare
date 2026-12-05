"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import DroxcareLogo from "@/app/components/DroxcareLogo";
import { SignaturePad } from "@/app/components/SignaturePad";
import { COMPANY_RULES_SECTIONS, NEXGEN_ENTITY_NAME } from "@/lib/offerValidity";
import type { OfferLetterRecord } from "@/lib/types";

export default function OfferSignPage() {
  const params = useParams<{ token: string }>();
  const token = params?.token || "";

  const [offer, setOffer] = useState<OfferLetterRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [signedName, setSignedName] = useState("");
  const [signatureDataUrl, setSignatureDataUrl] = useState("");
  const [approved, setApproved] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitMsg, setSubmitMsg] = useState("");
  const [activatedCredentials, setActivatedCredentials] = useState<{
    email: string;
    password: string;
    employeeCode: string;
  } | null>(null);

  useEffect(() => {
    if (!token) return;
    let active = true;
    (async () => {
      setLoading(true);
      setError("");
      try {
        const res = await fetch(`/api/offers/sign?token=${encodeURIComponent(token)}`);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (active) setError(data.error || "Invalid or expired offer link.");
          return;
        }
        if (active && data.offer) {
          setOffer(data.offer);
          setSignedName(data.offer.employeeName || "");
        }
      } catch {
        if (active) setError("Could not load offer letter.");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [token]);

  const handleSignSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!offer) return;
    setError("");
    setSubmitMsg("");
    setSubmitting(true);
    try {
      const res = await fetch("/api/offers/sign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          signedName: signedName.trim(),
          signatureDataUrl,
          approved,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Failed to sign offer letter.");
        return;
      }
      if (data.offer) setOffer(data.offer);
      if (data.activatedCredentials) setActivatedCredentials(data.activatedCredentials);
      setSubmitMsg(data.message || "Offer letter approved and digitally signed!");
    } catch {
      setError("Network error while signing offer letter.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8F9FA] text-[#121214] py-8 px-4">
      <div className="max-w-3xl mx-auto space-y-6">
        {/* Header */}
        <div className="bg-[#121214] text-white rounded-3xl p-6 sm:p-8 shadow-xl border-b-4 border-[#FF5800] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <DroxcareLogo theme="dark" showWordmark={false} size="md" />
            <div>
              <div className="text-xs font-bold uppercase tracking-wider text-[#FFAC80]">
                Droxcare HRIS Portal
              </div>
              <h1 className="text-xl sm:text-2xl font-extrabold">
                Official Offer Letter &amp; Digital Acceptance
              </h1>
            </div>
          </div>
          {offer && (
            <Link
              href={`/verify?code=${encodeURIComponent(offer.verificationCode)}`}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-mono font-bold text-[#FFAC80] transition-colors shrink-0"
            >
              <span>Seal: {offer.verificationCode}</span>
            </Link>
          )}
        </div>

        {loading && (
          <div className="bg-white rounded-3xl border border-slate-200 p-10 text-center text-sm text-slate-500">
            Loading offer letter...
          </div>
        )}

        {!loading && error && !offer && (
          <div className="bg-white rounded-3xl border border-rose-200 p-8 text-center space-y-3">
            <div className="text-rose-600 font-bold text-lg">Offer Link Unavailable</div>
            <p className="text-sm text-slate-600">{error}</p>
            <Link
              href="/login"
              className="inline-block px-5 py-2.5 rounded-xl bg-[#121214] text-white text-xs font-bold"
            >
              Go to Portal Login
            </Link>
          </div>
        )}

        {offer && (
          <>
            {/* Offer Details Card */}
            <div className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 shadow-sm space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <h2 className="text-lg sm:text-xl font-bold text-[#121214]">
                    {offer.employeeName}
                  </h2>
                  <p className="text-xs text-slate-500">
                    {offer.employeeEmail} &bull; Temp ID:{" "}
                    <span className="font-mono font-bold text-[#B83D00]">
                      {offer.temporaryEmployeeId || offer.employeeCode || "—"}
                    </span>{" "}
                    &bull; Ref: {offer.refNumber || offer.verificationCode}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`px-3 py-1 rounded-full text-xs font-bold ${
                      offer.status === "signed"
                        ? "bg-emerald-100 text-emerald-700"
                        : "bg-amber-100 text-amber-800"
                    }`}
                  >
                    {offer.status === "signed"
                      ? "✓ Approved & Signed"
                      : "Pending Candidate Approval & Signature"}
                  </span>
                  <a
                    href={`/api/offers/pdf?token=${encodeURIComponent(token)}&download=1`}
                    className="px-3.5 py-1.5 rounded-xl bg-[#121214] hover:bg-[#FF5800] text-white text-xs font-bold transition-colors"
                  >
                    Download PDF
                  </a>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
                <div className="rounded-2xl bg-slate-50 border border-slate-200 p-4">
                  <div className="text-[11px] font-bold uppercase text-slate-400">Position</div>
                  <div className="font-bold text-[#121214] mt-0.5">
                    {offer.designation || "Associate"}
                  </div>
                  <div className="text-xs text-slate-500">{offer.department || "General"}</div>
                </div>
                <div className="rounded-2xl bg-slate-50 border border-slate-200 p-4">
                  <div className="text-[11px] font-bold uppercase text-slate-400">
                    Date of Joining
                  </div>
                  <div className="font-bold text-[#121214] mt-0.5">
                    {offer.dateOfJoining || "—"}
                  </div>
                </div>
                <div className="rounded-2xl bg-[#FFF4EE] border border-[#FFAC80]/50 p-4">
                  <div className="text-[11px] font-bold uppercase text-[#B83D00]">
                    {offer.employmentType === "intern" ? "Monthly Stipend" : "Monthly Gross / CTC"}
                  </div>
                  <div className="font-black text-[#FF5800] text-lg mt-0.5">
                    ₹{Math.round(offer.stipend ?? offer.grossSalary).toLocaleString("en-IN")}
                  </div>
                  <div className="text-[11px] text-slate-600">
                    {offer.employmentType === "intern"
                      ? "Internship Stipend Package"
                      : `Annual CTC: ₹${Math.round(offer.annualCtc).toLocaleString("en-IN")}`}
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 overflow-hidden">
                <div className="bg-slate-50 px-4 py-2.5 text-xs font-bold uppercase tracking-wider text-slate-600 border-b border-slate-200">
                  {offer.employmentType === "intern" ? "Stipend Breakdown" : "Compensation Breakdown"}
                </div>
                {offer.employmentType === "intern" ? (
                  <div className="divide-y divide-slate-100 text-sm">
                    <div className="flex justify-between px-4 py-3 bg-slate-50 font-bold">
                      <span>Monthly Internship Stipend</span>
                      <span className="text-[#FF5800]">
                        ₹{Math.round(offer.stipend ?? offer.grossSalary).toLocaleString("en-IN")}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100 text-sm">
                    <div className="flex justify-between px-4 py-2.5">
                      <span className="text-slate-600">Basic Salary</span>
                      <span className="font-semibold">
                        ₹{Math.round(offer.basicSalary).toLocaleString("en-IN")}
                      </span>
                    </div>
                    <div className="flex justify-between px-4 py-2.5">
                      <span className="text-slate-600">House Rent Allowance (HRA)</span>
                    <span className="font-semibold">
                      ₹{Math.round(offer.hra).toLocaleString("en-IN")}
                    </span>
                  </div>
                  <div className="flex justify-between px-4 py-2.5">
                    <span className="text-slate-600">Other Allowances</span>
                    <span className="font-semibold">
                      ₹{Math.round(offer.otherAllowances).toLocaleString("en-IN")}
                    </span>
                  </div>
                    <div className="flex justify-between px-4 py-3 bg-slate-50 font-bold">
                      <span>Total Monthly Gross</span>
                      <span className="text-[#FF5800]">
                        ₹{Math.round(offer.grossSalary).toLocaleString("en-IN")}
                      </span>
                    </div>
                  </div>
                )}
              </div>

              {/* Company Rules Summary (Page 2 of Offer Document) */}
              <div className="rounded-2xl border border-slate-200 p-4 bg-white space-y-2.5">
                <div className="text-xs font-extrabold uppercase tracking-wider text-[#121214]">
                  {NEXGEN_ENTITY_NAME} &mdash; Page 2: Company Rules &amp; Policies (5 Working Days Validity)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {COMPANY_RULES_SECTIONS.map((rule) => (
                    <div key={rule.number} className="rounded-xl bg-slate-50 border border-slate-100 p-3 text-xs">
                      <div className="font-bold text-[#121214]">
                        {rule.number}. {rule.title}
                      </div>
                      <p className="text-slate-600 mt-1 text-[11px] leading-relaxed">{rule.body}</p>
                    </div>
                  ))}
                </div>
              </div>

              {/* Authorized Signatory Sign & Real Company Stamp */}
              <div className="rounded-2xl border border-slate-200 p-4 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    For {NEXGEN_ENTITY_NAME}
                  </div>
                  <div className="font-bold text-sm text-[#121214] mt-0.5">
                    {offer.adminSignatoryName || "Krunal Mistry"}
                  </div>
                  <div className="text-xs text-slate-500">
                    {offer.adminSignatoryTitle || "Authorized Signatory"}
                  </div>
                </div>
                <div className="flex items-center bg-white rounded-xl border border-slate-200 px-3 py-1.5">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src="/krunal-signature.png"
                    alt="Krunal Mistry Signature"
                    className="h-12 w-auto object-contain relative z-10"
                  />
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src="/nexgen-stamp.png"
                    alt="Nexgen Mumbai Official Stamp"
                    className="h-12 w-12 object-contain -ml-3 opacity-85"
                  />
                </div>
              </div>
            </div>

            {/* Sign or Signed Confirmation Card */}
            {(offer.status === "signed" ||
              offer.status === "candidate_accepted" ||
              offer.employeeSignedAt) ? (
              <div
                className={`border rounded-3xl p-6 sm:p-8 space-y-4 ${
                  offer.status === "signed" && (offer.userId || offer.adminFinalApproved)
                    ? "bg-emerald-50 border-emerald-200"
                    : "bg-blue-50 border-blue-200"
                }`}
              >
                <div className="flex items-center justify-between flex-wrap gap-3">
                  <div>
                    <h3
                      className={`text-lg font-extrabold ${
                        offer.status === "signed" && (offer.userId || offer.adminFinalApproved)
                          ? "text-emerald-900"
                          : "text-blue-900"
                      }`}
                    >
                      {offer.status === "signed" && (offer.userId || offer.adminFinalApproved)
                        ? "✓ Approved & Active in Employee Portal"
                        : "✓ Signed! Awaiting HR Final Approval"}
                    </h3>
                    <p className="text-xs text-slate-700 mt-0.5">
                      Signed by <strong>{offer.employeeSignatureName}</strong> on{" "}
                      {offer.employeeSignedAt?.slice(0, 19).replace("T", " ")} UTC
                    </p>
                    <p className="text-xs text-slate-700 mt-1 font-medium">
                      {offer.status === "signed" && (offer.userId || offer.adminFinalApproved)
                        ? `Your Employee Portal account is now active for ${offer.employeeEmail}.`
                        : "Your signed acceptance is waiting for Krunal Mistry to approve in the Admin Panel before Employee Portal activation."}
                    </p>
                  </div>
                  {offer.employeeSignatureDataUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={offer.employeeSignatureDataUrl}
                      alt="Candidate Digital Signature"
                      className="h-12 max-w-[180px] object-contain bg-white rounded-xl border border-emerald-200 px-3 py-1"
                    />
                  )}
                </div>
                {submitMsg && (
                  <p className="text-xs font-semibold text-emerald-800">{submitMsg}</p>
                )}
                {activatedCredentials && (
                  <div className="rounded-2xl bg-white border border-emerald-200 p-4 text-xs space-y-1">
                    <div className="font-bold text-emerald-800 uppercase tracking-wider text-[10px]">
                      Your Activated Employee Portal Login Credentials
                    </div>
                    <div>
                      <strong>Employee Code:</strong>{" "}
                      <span className="font-mono font-bold">{activatedCredentials.employeeCode}</span>
                    </div>
                    <div>
                      <strong>Login Email:</strong>{" "}
                      <span className="font-mono font-bold">{activatedCredentials.email}</span>
                    </div>
                    <div>
                      <strong>Password:</strong>{" "}
                      <span className="font-mono font-bold text-[#B83D00]">{activatedCredentials.password}</span>
                    </div>
                  </div>
                )}
                <div className="flex flex-wrap gap-3 pt-1">
                  <a
                    href={`/api/offers/pdf?token=${encodeURIComponent(token)}&download=1`}
                    className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors"
                  >
                    Download Signed Offer Letter PDF
                  </a>
                  <Link
                    href={`/verify?code=${encodeURIComponent(offer.verificationCode)}`}
                    className="px-4 py-2.5 rounded-xl bg-white border border-emerald-300 text-emerald-800 text-xs font-bold hover:bg-emerald-100 transition-colors"
                  >
                    Verify Digital Signature Seal
                  </Link>
                  <Link
                    href="/login"
                    className="px-4 py-2.5 rounded-xl bg-[#121214] text-white text-xs font-bold hover:bg-[#FF5800] transition-colors"
                  >
                    Log In to Employee Portal →
                  </Link>
                </div>
              </div>
            ) : (
              <form
                onSubmit={handleSignSubmit}
                className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 shadow-sm space-y-5"
              >
                <div>
                  <h3 className="text-lg font-bold text-[#121214]">
                    Approve &amp; Digitally Sign Offer Letter
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Sign below to accept the appointment terms and receive your dual-signed PDF copy.
                  </p>
                </div>

                {error && (
                  <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-700">
                    {error}
                  </div>
                )}

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    Candidate Full Name (as Legal Signature)
                  </label>
                  <input
                    type="text"
                    required
                    value={signedName}
                    onChange={(e) => setSignedName(e.target.value)}
                    placeholder="Enter your full name"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
                  />
                </div>

                <SignaturePad
                  value={signatureDataUrl}
                  onChange={setSignatureDataUrl}
                  defaultTypedName={signedName}
                  label="Draw, Type, or Upload Your Signature"
                />

                <label className="flex items-start gap-2.5 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-xl p-3.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={approved}
                    onChange={(e) => setApproved(e.target.checked)}
                    className="mt-0.5 rounded text-[#FF5800] focus:ring-[#FF5800]"
                  />
                  <span>
                    I hereby <strong>approve and accept</strong> this Offer Letter, compensation structure, and company policies from Droxcare.
                  </span>
                </label>

                <button
                  type="submit"
                  disabled={submitting || !approved || !signatureDataUrl || !signedName.trim()}
                  className="w-full py-3 rounded-xl bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-50 text-white text-sm font-bold shadow-lg shadow-[#FF5800]/20 transition-all"
                >
                  {submitting
                    ? "Signing & Emailing Credentials..."
                    : "Approve, Sign & Done"}
                </button>
              </form>
            )}
          </>
        )}
      </div>
    </div>
  );
}

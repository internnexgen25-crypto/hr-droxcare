"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import DroxcareLogo from "@/app/components/DroxcareLogo";
import { SignaturePad } from "@/app/components/SignaturePad";
import {
  COMPANY_RULES_SECTIONS,
  DEFAULT_OFFICE_LOCATION,
  NEXGEN_ENTITY_NAME,
} from "@/lib/offerValidity";
import type { OfferLetterRecord } from "@/lib/types";

interface OfferValidityMeta {
  expired: boolean;
  remainingWorkingDays: number;
  expiresDateStr: string;
  label: string;
}

export default function OnboardingPortal() {
  const searchParams = useSearchParams();
  const initialTempParam = (searchParams.get("tempId") || searchParams.get("code") || "").trim();

  const [tempEmpIdInput, setTempEmpIdInput] = useState(initialTempParam);
  const [lookingUp, setLookingUp] = useState(false);
  const [lookupError, setLookupError] = useState("");
  const [expiredNotice, setExpiredNotice] = useState(false);

  const [offer, setOffer] = useState<OfferLetterRecord | null>(null);
  const [validity, setValidity] = useState<OfferValidityMeta | null>(null);
  const [docPage, setDocPage] = useState<"page1" | "page2">("page1");

  // Candidate confirmation details & signature
  const [signedName, setSignedName] = useState("");
  const [candidateAddress, setCandidateAddress] = useState("");
  const [phone, setPhone] = useState("");
  const [signatureUrl, setSignatureUrl] = useState("");
  const [approved, setApproved] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitMsg, setSubmitMsg] = useState("");
  const [activatedCredentials, setActivatedCredentials] = useState<{
    email: string;
    password: string;
    employeeCode: string;
  } | null>(null);

  const performLookup = useCallback(async (rawQuery: string) => {
    const trimmed = rawQuery.trim();
    if (!trimmed) {
      setLookupError("Please enter your Temporary Employee ID (e.g. TMP-2026-001).");
      return;
    }
    setLookingUp(true);
    setLookupError("");
    setExpiredNotice(false);
    setOffer(null);
    setValidity(null);
    setSubmitMsg("");

    try {
      const res = await fetch(`/api/offers/lookup?query=${encodeURIComponent(trimmed)}`, {
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.offer) {
        setExpiredNotice(Boolean(data.expired || res.status === 410));
        setLookupError(
          data.error || "No active Offer Letter found for that Temporary Employee ID."
        );
        return;
      }

      const foundOffer = data.offer as OfferLetterRecord;
      setOffer(foundOffer);
      setValidity(data.validity || null);
      setSignedName(foundOffer.employeeName || "");
      setCandidateAddress(foundOffer.candidateAddress || "");
      setPhone("");
      setSignatureUrl("");
      setApproved(false);
      setDocPage("page1");
    } catch {
      setLookupError("Unable to look up onboarding record. Please try again.");
    } finally {
      setLookingUp(false);
    }
  }, []);

  useEffect(() => {
    if (initialTempParam) {
      performLookup(initialTempParam);
    }
  }, [initialTempParam, performLookup]);

  async function handleLookupSubmit(e: React.FormEvent) {
    e.preventDefault();
    await performLookup(tempEmpIdInput);
  }

  async function handleSignSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!offer?.signToken) return;
    setLookupError("");
    setSubmitMsg("");
    setSubmitting(true);

    try {
      const res = await fetch("/api/offers/sign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: offer.signToken,
          signedName: signedName.trim(),
          candidateAddress: candidateAddress.trim(),
          phone: phone.trim(),
          signatureDataUrl: signatureUrl,
          approved,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 410) setExpiredNotice(true);
        setLookupError(data.error || "Could not submit your signature.");
        return;
      }
      if (data.offer) setOffer(data.offer);
      if (data.validity) setValidity(data.validity);
      if (data.activatedCredentials) setActivatedCredentials(data.activatedCredentials);
      setSubmitMsg(
        data.message ||
          `Onboarding completed! Your Employee Portal account is now active.`
      );
    } catch {
      setLookupError("Network error while submitting signature.");
    } finally {
      setSubmitting(false);
    }
  }

  const isSigned = Boolean(
    offer &&
      (offer.status === "signed" ||
        offer.status === "candidate_accepted" ||
        offer.employeeSignedAt)
  );
  const isFullyApproved = Boolean(
    offer && offer.status === "signed" && (offer.userId || offer.adminFinalApproved)
  );
  const isIntern = offer?.employmentType === "intern";
  const issueDate = offer ? (offer.createdAt || "").slice(0, 10) : "";
  const annualCtcDisplay = offer
    ? isIntern
      ? Math.round((offer.stipend ?? offer.grossSalary ?? 0) * 12)
      : Math.round(offer.annualCtc || 0)
    : 0;

  return (
    <div className="min-h-screen bg-[#F8F9FA] text-[#121214] py-8 px-4">
      <div className="max-w-4xl mx-auto space-y-6">
        {/* Top Onboarding Header */}
        <div className="bg-[#121214] text-white rounded-3xl p-6 sm:p-8 shadow-xl border-b-4 border-[#FF5800] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <DroxcareLogo theme="dark" showWordmark={false} size="md" />
            <div>
              <div className="text-[11px] font-bold uppercase tracking-widest text-[#FFAC80]">
                {NEXGEN_ENTITY_NAME}
              </div>
              <h1 className="text-xl sm:text-2xl font-extrabold mt-0.5">
                Employee Onboarding Page
              </h1>
              <p className="text-xs text-slate-300 mt-0.5">
                Enter your Temporary Employee ID to verify details, review your 2-page Offer Letter &amp; Company Rules, and submit your digital signature within 5 working days.
              </p>
            </div>
          </div>

          <Link
            href="/login"
            className="inline-flex items-center justify-center px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-bold text-white transition-colors shrink-0"
          >
            Existing Staff Login &rarr;
          </Link>
        </div>

        {/* Step 1: Enter Temporary Employee ID */}
        <div className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="inline-block px-2.5 py-0.5 rounded-full bg-[#FFF4EE] text-[#B83D00] text-[11px] font-bold uppercase tracking-wider">
                Step 1 &bull; Verify Temporary Employee ID
              </span>
              <h2 className="text-base sm:text-lg font-bold text-[#121214] mt-1">
                Enter Your Issued Temporary Employee ID
              </h2>
            </div>
            <span className="px-3 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-semibold">
              5 Working Days Validity (Auto-deletes if unsigned)
            </span>
          </div>

          <form onSubmit={handleLookupSubmit} className="flex flex-col sm:flex-row gap-3">
            <input
              type="text"
              value={tempEmpIdInput}
              onChange={(e) => setTempEmpIdInput(e.target.value)}
              placeholder="Enter Temporary Employee ID (e.g. TMP-2026-001)"
              className="flex-1 px-4 py-3 bg-white border border-slate-300 rounded-xl text-sm font-mono font-bold uppercase tracking-wider text-[#121214] placeholder:normal-case placeholder:font-sans placeholder:font-normal placeholder:tracking-normal focus:outline-none focus:border-[#FF5800] focus:ring-2 focus:ring-[#FF5800]/25"
            />
            <button
              type="submit"
              disabled={lookingUp}
              className="px-6 py-3 rounded-xl bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-60 text-white text-sm font-bold shadow-lg shadow-[#FF5800]/20 transition-all shrink-0 cursor-pointer"
            >
              {lookingUp ? "Checking ID..." : "Load Offer & Details"}
            </button>
          </form>

          {lookupError && (
            <div
              className={`rounded-xl px-4 py-3 text-xs sm:text-sm font-medium border ${
                expiredNotice
                  ? "bg-amber-50 border-amber-300 text-amber-900"
                  : "bg-rose-50 border-rose-200 text-rose-700"
              }`}
            >
              {lookupError}
            </div>
          )}
        </div>

        {/* Step 2 & 3: Details + 2-Page Offer Letter + Candidate Signature */}
        {offer && (
          <div className="space-y-6 animate-enter">
            {/* Candidate Summary & Validity Banner */}
            <div className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 shadow-sm space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2.5 py-0.5 rounded-lg bg-[#121214] text-white font-mono text-xs font-bold">
                      {offer.temporaryEmployeeId || offer.employeeCode}
                    </span>
                    <span className="text-xs font-mono text-slate-500">
                      Ref. No.: {offer.refNumber || offer.verificationCode}
                    </span>
                  </div>
                  <h2 className="text-xl font-extrabold text-[#121214] mt-1.5">
                    {offer.employeeName}
                  </h2>
                  <p className="text-xs text-slate-500">
                    {offer.employeeEmail} &bull; {offer.designation || "Associate"} (
                    {offer.department || "General"})
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`px-3 py-1.5 rounded-full text-xs font-bold ${
                      isSigned
                        ? "bg-emerald-100 text-emerald-700"
                        : "bg-amber-100 text-amber-800"
                    }`}
                  >
                    {isSigned
                      ? "✓ Digitally Signed & Active"
                      : validity?.label || "Pending Signature (5 Working Days)"}
                  </span>
                  <a
                    href={`/api/offers/pdf?token=${encodeURIComponent(offer.signToken)}&download=1`}
                    className="px-3.5 py-1.5 rounded-xl bg-[#121214] hover:bg-[#FF5800] text-white text-xs font-bold transition-colors"
                  >
                    Download Full PDF (2 Pages)
                  </a>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                  <div className="text-[10px] uppercase font-bold text-slate-400">Office Location</div>
                  <div className="font-bold text-[#121214] mt-0.5">
                    {offer.officeLocation || DEFAULT_OFFICE_LOCATION}
                  </div>
                </div>
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                  <div className="text-[10px] uppercase font-bold text-slate-400">Date of Joining</div>
                  <div className="font-bold text-[#121214] mt-0.5">{offer.dateOfJoining || "TBD"}</div>
                </div>
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                  <div className="text-[10px] uppercase font-bold text-slate-400">
                    {isIntern ? "Annualized Stipend" : "Annual CTC"}
                  </div>
                  <div className="font-extrabold text-[#FF5800] mt-0.5">
                    ₹{annualCtcDisplay.toLocaleString("en-IN")} / yr
                  </div>
                </div>
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                  <div className="text-[10px] uppercase font-bold text-slate-400">Probation Period</div>
                  <div className="font-bold text-[#121214] mt-0.5">6 Months</div>
                </div>
              </div>

              {/* Embedded 2-Page Document Preview */}
              <div className="rounded-2xl border border-slate-200 overflow-hidden bg-slate-50">
                <div className="bg-[#121214] text-white px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setDocPage("page1")}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                        docPage === "page1"
                          ? "bg-[#FF5800] text-white"
                          : "bg-white/10 text-slate-200 hover:bg-white/20"
                      }`}
                    >
                      Page 1: Offer Letter
                    </button>
                    <button
                      type="button"
                      onClick={() => setDocPage("page2")}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                        docPage === "page2"
                          ? "bg-[#FF5800] text-white"
                          : "bg-white/10 text-slate-200 hover:bg-white/20"
                      }`}
                    >
                      Page 2: Company Rules &amp; Policies
                    </button>
                  </div>
                  <a
                    href={`/api/offers/pdf?token=${encodeURIComponent(offer.signToken)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs font-semibold text-[#FFAC80] hover:underline"
                  >
                    Open PDF in New Tab ↗
                  </a>
                </div>

                {docPage === "page1" ? (
                  <div
                    style={{ fontFamily: '"Aptos", "Segoe UI", system-ui, sans-serif' }}
                    className="relative overflow-hidden bg-white p-8 sm:p-12 pb-14 text-[14px] leading-7 text-[#111111] space-y-5"
                  >
                    {/* Official Droxcare Letterhead Banner */}
                    <div className="border-b border-slate-200 pb-3 mb-2">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src="/droxcare-letterhead-header.png"
                        alt="Droxcare Official Letterhead"
                        className="w-full h-auto object-contain"
                      />
                    </div>
                    {/* Center Watermark */}
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-75"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src="/droxcare-watermark.png"
                        alt=""
                        className="w-56 sm:w-64 h-auto object-contain select-none"
                      />
                    </div>
                    <div className="relative z-10 space-y-5">
                    <div className="space-y-1 text-[13.5px]">
                      <div>
                        <strong>Ref. No.:</strong> {offer.refNumber || offer.verificationCode}
                      </div>
                      <div>
                        <strong>Date:</strong>{" "}
                        {issueDate
                          ? new Date(`${issueDate}T00:00:00`).toLocaleDateString("en-GB", {
                              day: "2-digit",
                              month: "long",
                              year: "numeric",
                            })
                          : ""}
                      </div>
                    </div>

                    {(candidateAddress || offer.candidateAddress) && (
                      <div className="pt-1 text-[13.5px]">
                        <div className="font-bold">To,</div>
                        <div className="font-bold">{offer.employeeName}</div>
                        <div>{candidateAddress || offer.candidateAddress}</div>
                      </div>
                    )}

                    <div className="pt-2">Dear {offer.employeeName},</div>

                    <p>
                      With reference to your interview, we are pleased to offer you the position of{" "}
                      <strong>{offer.designation || "Associate"}</strong> at our{" "}
                      {offer.officeLocation || DEFAULT_OFFICE_LOCATION} office.
                    </p>

                    <p>Your employment will be subject to the following terms:</p>

                    <ol className="list-decimal pl-8 space-y-2.5 text-[13.5px]">
                      <li>
                        <strong>Designation &amp; Department:</strong>{" "}
                        {offer.designation || "Associate"}
                        {offer.department ? `, ${offer.department} Department` : ""}, based at our{" "}
                        {offer.officeLocation || DEFAULT_OFFICE_LOCATION} office.
                      </li>
                      <li>
                        <strong>Date of Joining:</strong> {offer.dateOfJoining} (Report at 10:00 AM
                        with original KYC and educational credentials for verification.)
                      </li>
                      <li>
                        <strong>
                          {isIntern ? "Monthly Stipend:" : "Compensation & Annual CTC:"}
                        </strong>{" "}
                        {isIntern ? (
                          <>
                            Rs.{Math.round(offer.stipend ?? offer.grossSalary ?? 0).toLocaleString("en-IN")}
                            /- per month (pro-rated as per verified attendance).
                          </>
                        ) : (
                          <>
                            Rs.{annualCtcDisplay.toLocaleString("en-IN")}/- per annum (Monthly Gross:
                            Rs.{Math.round(offer.grossSalary || 0).toLocaleString("en-IN")}/- | Basic:
                            Rs.{Math.round(offer.basicSalary || 0).toLocaleString("en-IN")}/-, HRA:
                            Rs.{Math.round(offer.hra || 0).toLocaleString("en-IN")}/-, Allowances:
                            Rs.{Math.round(offer.otherAllowances || 0).toLocaleString("en-IN")}/-).
                          </>
                        )}
                      </li>
                      <li>
                        <strong>Probation Period:</strong> Six (6) months from the date of joining.
                        Confirmation shall be subject to satisfactory performance and conduct review.
                      </li>
                      <li>
                        <strong>Working Hours &amp; Biometric Attendance:</strong> Observe standard
                        office timings and mark daily attendance on the company biometric/HRIS system.
                        Salary is processed monthly on the 5th subject to TDS / PT.
                      </li>
                      <li>
                        <strong>Confidentiality &amp; Code of Conduct:</strong> Maintain strict
                        confidentiality regarding client data, intellectual property, and salary terms,
                        and abide by all policies detailed on Page 2.
                      </li>
                      <li>
                        <strong>Offer Validity &amp; Final Approval:</strong> Valid for five (5)
                        working days from issuance
                        {validity?.expiresDateStr ? ` (until ${validity.expiresDateStr})` : ""}.
                        Employment activation is subject to digital acceptance and final HR signatory
                        approval.
                      </li>
                      {offer.customClauses && offer.customClauses.trim() && (
                        <li>
                          <strong>Additional Terms:</strong> {offer.customClauses.trim()}
                        </li>
                      )}
                    </ol>

                    <p>
                      Kindly review the Company Rules &amp; Policies on Page 2 and submit your
                      digital acceptance within the validity window as confirmation of your agreement
                      to these terms.
                    </p>

                    <p>
                      We are delighted to welcome you to our organization and look forward to a
                      mutually rewarding and successful professional journey with us.
                    </p>

                    <div className="pt-5 space-y-6">
                      <div>
                        <div className="font-bold">For {NEXGEN_ENTITY_NAME}</div>
                        <div className="relative h-16 my-1 flex items-center">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src="/krunal-signature.png"
                            alt="Krunal Mistry Signature"
                            className="h-14 w-auto object-contain relative z-10"
                          />
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src="/nexgen-stamp.png"
                            alt="Nexgen Mumbai Official Stamp"
                            className="h-14 w-14 object-contain -ml-5 opacity-85"
                          />
                        </div>
                        <div className="font-bold">
                          {offer.adminSignatoryName || "Krunal Mistry"}
                        </div>
                        <div className="italic text-[13px]">
                          {offer.adminSignatoryTitle || "Authorized Signatory"}
                        </div>
                      </div>

                      <div className="pt-2 space-y-2 text-[13.5px]">
                        <div className="font-bold">Candidate Acceptance</div>
                        <div>
                          Signature:{" "}
                          {isSigned
                            ? `Digitally Signed by ${signedName || offer.employeeName}`
                            : "______________________________"}
                        </div>
                        <div>
                          Date:{" "}
                          {isSigned
                            ? offer.employeeSignedAt?.slice(0, 10)
                            : "__________________________________"}
                        </div>
                      </div>
                    </div>

                    <div className="pt-4 border-t border-slate-200 flex items-center justify-between text-[11px] font-sans text-slate-500">
                      <span>Verify Seal: {offer.verificationCode}</span>
                      <span className="font-bold text-[#121214]">{NEXGEN_ENTITY_NAME}</span>
                    </div>
                    </div>
                    <div className="absolute inset-x-0 bottom-0 h-3 bg-[#F36F21]" />
                  </div>
                ) : (
                  <div
                    style={{ fontFamily: '"Aptos", "Segoe UI", system-ui, sans-serif' }}
                    className="relative overflow-hidden bg-white p-8 sm:p-12 pb-14 text-[14px] leading-7 text-[#111111] space-y-6"
                  >
                    {/* Official Droxcare Letterhead Banner */}
                    <div className="border-b border-slate-200 pb-3 mb-2">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src="/droxcare-letterhead-header.png"
                        alt="Droxcare Official Letterhead"
                        className="w-full h-auto object-contain"
                      />
                    </div>
                    {/* Center Watermark */}
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-75"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src="/droxcare-watermark.png"
                        alt=""
                        className="w-56 sm:w-64 h-auto object-contain select-none"
                      />
                    </div>
                    <div className="relative z-10 space-y-5">
                    <div className="border-b border-[#111111] pb-2">
                      <div className="font-bold text-base">
                        COMPANY RULES, EMPLOYMENT POLICIES &amp; CODE OF CONDUCT
                      </div>
                      <div className="text-xs text-slate-600 mt-1 font-sans">
                        Ref. No.: {offer.refNumber || offer.verificationCode}
                      </div>
                    </div>

                    <div className="space-y-4 text-[13.5px]">
                      {COMPANY_RULES_SECTIONS.map((sec) => (
                        <div key={sec.number}>
                          <div className="font-bold">
                            {sec.number}. {sec.title}
                          </div>
                          <p className="pl-5 mt-1 text-[#222222]">{sec.body}</p>
                        </div>
                      ))}
                    </div>

                    <div className="pt-3 border-t border-slate-300 space-y-1.5 text-[13px]">
                      <div className="font-bold">Candidate Declaration &amp; Policy Acceptance</div>
                      <p className="italic">
                        {isSigned
                          ? `I have read and accepted the Company Rules & Code of Conduct above. Digitally signed by ${signedName || offer.employeeName}.`
                          : "I hereby confirm that I have read, understood, and agree to abide by the above Company Rules & Policies."}
                      </p>
                      <div className="pt-1">
                        <strong>Issued By:</strong>{" "}
                        {offer.adminSignatoryName || "Krunal Mistry"} (
                        {offer.adminSignatoryTitle || "Authorized Signatory"})
                      </div>
                      <div>
                        <strong>Offered Role / Designation:</strong>{" "}
                        {offer.designation || "Associate"}
                        {offer.department ? ` (${offer.department})` : ""}
                      </div>
                    </div>

                    <div className="pt-4 border-t border-slate-200 flex items-center justify-between text-[11px] font-sans text-slate-500">
                      <span>Page 2 &bull; Company Rules</span>
                      <span className="font-bold text-[#121214]">{NEXGEN_ENTITY_NAME}</span>
                    </div>
                    </div>
                    <div className="absolute inset-x-0 bottom-0 h-3 bg-[#F36F21]" />
                  </div>
                )}
              </div>
            </div>

            {/* Step 3: Submit Details & Signature */}
            {submitMsg || isSigned ? (
              <div
                className={`border rounded-3xl p-6 sm:p-8 text-center space-y-3 ${
                  isFullyApproved
                    ? "bg-emerald-50 border-emerald-200"
                    : "bg-blue-50 border-blue-200"
                }`}
              >
                <div
                  className={`inline-flex w-12 h-12 rounded-2xl items-center justify-center text-xl font-bold ${
                    isFullyApproved
                      ? "bg-emerald-100 text-emerald-700"
                      : "bg-blue-100 text-blue-700"
                  }`}
                >
                  ✓
                </div>
                <h3
                  className={`text-lg sm:text-xl font-extrabold ${
                    isFullyApproved ? "text-emerald-900" : "text-blue-900"
                  }`}
                >
                  {isFullyApproved
                    ? "Approved & Active in Employee Portal!"
                    : "Signed Offer Submitted — Awaiting HR Approval!"}
                </h3>
                <p
                  className={`text-xs sm:text-sm max-w-xl mx-auto ${
                    isFullyApproved ? "text-emerald-800" : "text-blue-800"
                  }`}
                >
                  {submitMsg ||
                    (isFullyApproved
                      ? `Your Offer Letter has been approved by Krunal Mistry and your Employee Portal account (${offer.employeeCode || offer.employeeEmail}) is active.`
                      : `Thank you! Your signed Offer Letter has been submitted for final approval by Krunal Mistry in the Admin Panel. Once approved, you will be added to the Employee Portal.`)}
                </p>
                {activatedCredentials && (
                  <div className="max-w-md mx-auto rounded-2xl bg-white border border-emerald-200 p-4 text-left text-xs space-y-1.5 shadow-sm">
                    <div className="font-bold text-emerald-800 uppercase tracking-wider text-[10px]">
                      Your Activated Employee Portal Credentials (Save These)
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
                <div className="flex flex-wrap justify-center gap-3 pt-2">
                  <a
                    href={`/api/offers/pdf?token=${encodeURIComponent(offer.signToken)}&download=1`}
                    className="px-5 py-2.5 rounded-xl bg-white border border-emerald-300 text-emerald-800 text-xs font-bold hover:bg-emerald-100"
                  >
                    Download Signed 2-Page Offer PDF
                  </a>
                  <Link
                    href="/login"
                    className="px-6 py-2.5 rounded-xl bg-[#121214] hover:bg-[#FF5800] text-white text-xs font-bold transition-colors"
                  >
                    Go to Portal Sign In &rarr;
                  </Link>
                </div>
              </div>
            ) : (
              <form
                onSubmit={handleSignSubmit}
                className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 shadow-sm space-y-5"
              >
                <div>
                  <span className="inline-block px-2.5 py-0.5 rounded-full bg-[#FFF4EE] text-[#B83D00] text-[11px] font-bold uppercase tracking-wider">
                    Step 2 &bull; Confirm Details &amp; Submit Digital Signature
                  </span>
                  <h3 className="text-base sm:text-lg font-bold text-[#121214] mt-1">
                    Candidate Acceptance &amp; Digital Signature
                  </h3>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-bold text-[#121214] mb-1">
                      Candidate Full Legal Name <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={signedName}
                      onChange={(e) => setSignedName(e.target.value)}
                      placeholder="Enter your full name"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:border-[#FF5800] focus:ring-2 focus:ring-[#FF5800]/20"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-[#121214] mb-1">
                      Contact Mobile Number
                    </label>
                    <input
                      type="tel"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="e.g. +91 98XXXXXXXX"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:border-[#FF5800] focus:ring-2 focus:ring-[#FF5800]/20"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-bold text-[#121214] mb-1">
                      Residential Address (printed on Offer Letter)
                    </label>
                    <input
                      type="text"
                      value={candidateAddress}
                      onChange={(e) => setCandidateAddress(e.target.value)}
                      placeholder="Enter your full residential address"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:border-[#FF5800] focus:ring-2 focus:ring-[#FF5800]/20"
                    />
                  </div>
                </div>

                <SignaturePad
                  value={signatureUrl}
                  onChange={setSignatureUrl}
                  defaultTypedName={signedName}
                  label="Draw or Type Your Signature"
                />

                <label className="flex items-start gap-2.5 rounded-xl bg-slate-50 border border-slate-200 p-3.5 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={approved}
                    onChange={(e) => setApproved(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-[#FF5800] focus:ring-[#FF5800]"
                  />
                  <span>
                    I have reviewed Page 1 (<strong>Offer Letter</strong>) and Page 2 (
                    <strong>Company Rules &amp; Code of Conduct</strong>) of{" "}
                    <strong>{NEXGEN_ENTITY_NAME}</strong>, and I submit my signature confirming
                    acceptance within the 5-working-day validity period.
                  </span>
                </label>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-3.5 rounded-xl bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-60 text-white text-sm font-extrabold shadow-lg shadow-[#FF5800]/20 transition-all cursor-pointer"
                >
                  {submitting
                    ? "Signing & Activating Your Portal Account..."
                    : "Submit Signature & Complete Onboarding"}
                </button>
              </form>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

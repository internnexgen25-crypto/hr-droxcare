"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  DEFAULT_OFFICE_LOCATION,
  KRUNAL_SIGNATORY_NAME,
  NEXGEN_ENTITY_NAME,
} from "@/lib/offerValidity";
import type { EmploymentType, OfferLetterRecord } from "@/lib/types";

interface OfferWithValidity extends OfferLetterRecord {
  validity?: {
    expired: boolean;
    remainingWorkingDays: number;
    expiresDateStr: string;
    label: string;
  };
}

export function OfferLettersManagementPanel({
  refreshKey = 0,
  onChanged,
}: {
  refreshKey?: number;
  onChanged?: () => Promise<void> | void;
}) {
  const [offers, setOffers] = useState<OfferWithValidity[]>([]);
  const [loading, setLoading] = useState(true);
  const [filterStatus, setFilterStatus] = useState<"all" | "pending" | "signed">("all");
  const [search, setSearch] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [autoDeletedCount, setAutoDeletedCount] = useState(0);

  // Separate Temp-Stage Offer Generator State (Krunal Only · No Email)
  const [form, setForm] = useState({
    name: "",
    email: "",
    employmentType: "employee" as EmploymentType,
    designation: "",
    department: "Nexgen",
    officeLocation: DEFAULT_OFFICE_LOCATION,
    candidateAddress: "",
    dateOfJoining: new Date().toISOString().split("T")[0],
    basicSalary: 0,
    hra: 0,
    otherAllowances: 0,
    stipend: 0,
    totalLeaves: 22,
    bankAccount: "",
    ifscCode: "",
  });
  const [creating, setCreating] = useState(false);
  const [createdOffer, setCreatedOffer] = useState<OfferLetterRecord | null>(null);

  const loadOffers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/offers", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setOffers(data.offers || []);
        setAutoDeletedCount(Number(data.autoDeletedCount || 0));
      } else if (res.status === 403) {
        setBanner({
          type: "error",
          text: data.error || "Only Krunal is authorized to view or generate Offer Letters.",
        });
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOffers();
  }, [loadOffers, refreshKey]);

  async function handleCopy(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(key);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // ignore
    }
  }

  function applyQuickSplit(bRatio: number, hRatio: number, oRatio: number) {
    const cur = (Number(form.basicSalary) || 0) + (Number(form.hra) || 0) + (Number(form.otherAllowances) || 0);
    const total = cur > 0 ? cur : 30000;
    const b = Math.round(total * bRatio);
    const h = Math.round(total * hRatio);
    const o = total - b - h;
    setForm((prev) => ({ ...prev, basicSalary: b, hra: h, otherAllowances: o }));
  }

  async function handleGenerateOffer(e: React.FormEvent) {
    e.preventDefault();
    setBanner(null);
    setCreatedOffer(null);
    setCreating(true);
    try {
      const isIntern = form.employmentType === "intern";
      const res = await fetch("/api/offers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_temp_offer",
          name: form.name.trim(),
          email: form.email.trim(),
          employmentType: form.employmentType,
          designation: form.designation.trim(),
          department: form.department.trim() || "Nexgen",
          officeLocation: form.officeLocation.trim() || DEFAULT_OFFICE_LOCATION,
          candidateAddress: form.candidateAddress.trim(),
          dateOfJoining: form.dateOfJoining,
          stipend: isIntern ? Number(form.stipend) || 0 : 0,
          basicSalary: isIntern ? Number(form.stipend) || 0 : Number(form.basicSalary) || 0,
          hra: isIntern ? 0 : Number(form.hra) || 0,
          otherAllowances: isIntern ? 0 : Number(form.otherAllowances) || 0,
          totalLeaves: Number(form.totalLeaves) || 22,
          bankAccount: form.bankAccount.trim(),
          ifscCode: form.ifscCode.trim().toUpperCase(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ type: "error", text: data.error || "Failed to generate Offer Letter." });
        return;
      }
      setCreatedOffer(data.offer || null);
      setBanner({
        type: "success",
        text: data.message || "Offer Letter generated with Krunal Sign & Stamp (No email sent).",
      });
      setForm({
        name: "",
        email: "",
        employmentType: "employee",
        designation: "",
        department: "Nexgen",
        officeLocation: DEFAULT_OFFICE_LOCATION,
        candidateAddress: "",
        dateOfJoining: new Date().toISOString().split("T")[0],
        basicSalary: 0,
        hra: 0,
        otherAllowances: 0,
        stipend: 0,
        totalLeaves: 22,
        bankAccount: "",
        ifscCode: "",
      });
      await loadOffers();
      await onChanged?.();
    } finally {
      setCreating(false);
    }
  }

  async function handleAction(action: "admin_approve", offerId: string) {
    setBusyId(`${action}-${offerId}`);
    setBanner(null);
    try {
      const res = await fetch("/api/offers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, offerId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ type: "error", text: data.error || "Action failed." });
        return;
      }
      setBanner({ type: "success", text: data.message || "Offer letter stamped." });
      await loadOffers();
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(offerId: string, label: string) {
    if (!confirm(`Delete temporary offer letter (${label})?`)) return;
    setBusyId(`del-${offerId}`);
    setBanner(null);
    try {
      const res = await fetch(`/api/offers?offerId=${encodeURIComponent(offerId)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        setBanner({ type: "success", text: `Deleted offer letter ${label}.` });
        await loadOffers();
        await onChanged?.();
      } else {
        const d = await res.json().catch(() => ({}));
        setBanner({ type: "error", text: d.error || "Failed to delete offer letter." });
      }
    } finally {
      setBusyId(null);
    }
  }

  const pendingOffers = offers.filter(
    (o) => o.status !== "signed" && !o.employeeSignedAt && o.status !== "revoked"
  );
  const signedOffers = offers.filter((o) => o.status === "signed" || Boolean(o.employeeSignedAt));

  const visibleOffers = offers.filter((o) => {
    const isSigned = o.status === "signed" || Boolean(o.employeeSignedAt);
    if (filterStatus === "pending" && isSigned) return false;
    if (filterStatus === "signed" && !isSigned) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      String(o.employeeName ?? "").toLowerCase().includes(q) ||
      String(o.employeeEmail ?? "").toLowerCase().includes(q) ||
      String(o.temporaryEmployeeId ?? "").toLowerCase().includes(q) ||
      String(o.refNumber ?? "").toLowerCase().includes(q) ||
      String(o.verificationCode ?? "").toLowerCase().includes(q)
    );
  });

  const onboardingBaseUrl =
    typeof window !== "undefined" ? `${window.location.origin}/onboarding` : "/onboarding";
  const isIntern = form.employmentType === "intern";
  const monthlyGross = isIntern
    ? Number(form.stipend) || 0
    : (Number(form.basicSalary) || 0) +
      (Number(form.hra) || 0) +
      (Number(form.otherAllowances) || 0);

  return (
    <div className="space-y-6 animate-enter">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <span className="inline-block px-2.5 py-0.5 rounded-full bg-[#FFF4EE] border border-[#FFAC80] text-[#B83D00] text-[11px] font-bold uppercase tracking-wider">
            Authorized Signatory Only: {KRUNAL_SIGNATORY_NAME}
          </span>
          <h2 className="text-xl sm:text-2xl font-bold text-[#121214] mt-1">
            Offer Letters &amp; Candidate Onboarding
          </h2>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            Separate from Employees — generates a 2-page Offer PDF with Krunal&apos;s signature &amp; stamp (no emails sent). Candidates stay in Temp Stage until signed on <code>/onboarding</code> within 5 working days.
          </p>
        </div>
      </div>

      {banner && (
        <div
          className={`rounded-xl px-4 py-3 text-xs sm:text-sm font-semibold flex items-center justify-between gap-2 ${
            banner.type === "success"
              ? "bg-emerald-50 border border-emerald-200 text-emerald-800"
              : "bg-rose-50 border border-rose-200 text-rose-700"
          }`}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} className="font-bold opacity-60 hover:opacity-100">
            ✕
          </button>
        </div>
      )}

      {createdOffer && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-5 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-1 rounded-lg bg-[#121214] text-white font-mono text-xs font-extrabold">
                Temp ID: {createdOffer.temporaryEmployeeId}
              </span>
              <span className="px-2.5 py-1 rounded-lg bg-white border border-emerald-200 text-emerald-800 font-mono text-xs font-bold">
                Ref. No.: {createdOffer.refNumber}
              </span>
            </div>
            <span className="text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-3 py-1 rounded-full">
              Temp Stage Only (Not in Employees until signed within 5 working days)
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {createdOffer.id && (
              <>
                <a
                  href={`/api/offers/pdf?offerId=${encodeURIComponent(createdOffer.id)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3.5 py-2 rounded-xl bg-[#121214] hover:bg-[#FF5800] text-white text-xs font-bold"
                >
                  View Offer Letter PDF
                </a>
                <a
                  href={`/api/offers/pdf?offerId=${encodeURIComponent(createdOffer.id)}&download=1`}
                  className="px-3.5 py-2 rounded-xl bg-white border border-emerald-300 text-emerald-800 text-xs font-bold"
                >
                  Download PDF
                </a>
              </>
            )}
            {createdOffer.temporaryEmployeeId && (
              <button
                type="button"
                onClick={() =>
                  handleCopy(
                    "new-link",
                    `${onboardingBaseUrl}?tempId=${encodeURIComponent(createdOffer.temporaryEmployeeId!)}`
                  )
                }
                className="px-3.5 py-2 rounded-xl bg-[#FF5800] text-white text-xs font-bold"
              >
                {copiedId === "new-link" ? "Onboarding Link Copied!" : "Copy Onboarding Link"}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Generate New Offer Letter Form */}
      <form
        onSubmit={handleGenerateOffer}
        className="bg-white rounded-2xl border border-gray-200 p-6 shadow-sm space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
          <div>
            <h3 className="text-base font-bold text-[#121214]">
              Generate New Offer Letter (Temp Stage)
            </h3>
            <p className="text-xs text-slate-500">
              Automatically applies Krunal Mistry&apos;s signature &amp; Nexgen Mumbai stamp on Page 1 and Company Rules on Page 2.
            </p>
          </div>
          <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/krunal-signature.png" alt="Krunal Sign" className="h-7 w-auto object-contain" />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/nexgen-stamp.png" alt="Nexgen Stamp" className="h-7 w-7 object-contain -ml-1.5" />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
          <div>
            <label className="block font-semibold text-gray-700 mb-1">
              Candidate Full Name <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              required
              placeholder="e.g. Mr. Dharam Mehra"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
            />
          </div>

          <div>
            <label className="block font-semibold text-gray-700 mb-1">
              Candidate Email <span className="text-rose-500">*</span>
            </label>
            <input
              type="email"
              required
              placeholder="candidate@gmail.com"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
            />
          </div>

          <div>
            <label className="block font-semibold text-gray-700 mb-1">Employment Type</label>
            <select
              value={form.employmentType}
              onChange={(e) => setForm({ ...form, employmentType: e.target.value as EmploymentType })}
              className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
            >
              <option value="employee">Full-Time Employee</option>
              <option value="intern">Intern (Monthly Stipend)</option>
            </select>
          </div>

          <div>
            <label className="block font-semibold text-gray-700 mb-1">
              Designation <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              required
              placeholder="e.g. Project Asst.Manager"
              value={form.designation}
              onChange={(e) => setForm({ ...form, designation: e.target.value })}
              className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
            />
          </div>

          <div>
            <label className="block font-semibold text-gray-700 mb-1">Office Location</label>
            <input
              type="text"
              placeholder="e.g. Mumbai"
              value={form.officeLocation}
              onChange={(e) => setForm({ ...form, officeLocation: e.target.value })}
              className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
            />
          </div>

          <div>
            <label className="block font-semibold text-gray-700 mb-1">Date of Joining</label>
            <input
              type="date"
              required
              value={form.dateOfJoining}
              onChange={(e) => setForm({ ...form, dateOfJoining: e.target.value })}
              className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
            />
          </div>

          <div>
            <label className="block font-semibold text-gray-700 mb-1">Department</label>
            <input
              type="text"
              value={form.department}
              onChange={(e) => setForm({ ...form, department: e.target.value })}
              className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="block font-semibold text-gray-700 mb-1">Candidate Address</label>
            <input
              type="text"
              placeholder="Optional residential address"
              value={form.candidateAddress}
              onChange={(e) => setForm({ ...form, candidateAddress: e.target.value })}
              className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
            />
          </div>
        </div>

        {/* Compensation */}
        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-[#121214] text-sm">
              {isIntern ? "Monthly Stipend" : "Compensation Package"}
            </span>
            {!isIntern && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => applyQuickSplit(0.5, 0.4, 0.1)}
                  className="px-2.5 py-1 bg-white border border-slate-200 hover:border-[#FF5800] rounded-lg font-semibold"
                >
                  50% / 40% / 10%
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setForm((p) => ({
                      ...p,
                      hra: Math.round((Number(p.basicSalary) || 0) * 0.8),
                      otherAllowances: Math.round((Number(p.basicSalary) || 0) * 0.2),
                    }))
                  }
                  className="px-2.5 py-1 bg-white border border-slate-200 hover:border-[#FF5800] rounded-lg font-semibold"
                >
                  Auto HRA (80%)
                </button>
              </div>
            )}
          </div>

          {isIntern ? (
            <div className="max-w-xs">
              <label className="block font-semibold text-gray-700 mb-1">Monthly Stipend (₹)</label>
              <input
                type="number"
                min={0}
                required
                value={form.stipend || ""}
                onChange={(e) => setForm({ ...form, stipend: Number(e.target.value) })}
                className="w-full px-3.5 py-2 border border-gray-300 rounded-xl bg-white text-sm font-semibold"
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block font-semibold text-gray-700 mb-1">Basic Salary (₹/mo)</label>
                <input
                  type="number"
                  min={0}
                  value={form.basicSalary || ""}
                  onChange={(e) => setForm({ ...form, basicSalary: Number(e.target.value) })}
                  className="w-full px-3.5 py-2 border border-gray-300 rounded-xl bg-white text-sm font-semibold"
                />
              </div>
              <div>
                <label className="block font-semibold text-gray-700 mb-1">HRA (₹/mo)</label>
                <input
                  type="number"
                  min={0}
                  value={form.hra || ""}
                  onChange={(e) => setForm({ ...form, hra: Number(e.target.value) })}
                  className="w-full px-3.5 py-2 border border-gray-300 rounded-xl bg-white text-sm font-semibold"
                />
              </div>
              <div>
                <label className="block font-semibold text-gray-700 mb-1">Other Allowances (₹/mo)</label>
                <input
                  type="number"
                  min={0}
                  value={form.otherAllowances || ""}
                  onChange={(e) => setForm({ ...form, otherAllowances: Number(e.target.value) })}
                  className="w-full px-3.5 py-2 border border-gray-300 rounded-xl bg-white text-sm font-semibold"
                />
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs font-bold text-[#121214]">
            <span>Monthly Gross: ₹{Math.round(monthlyGross).toLocaleString("en-IN")}</span>
            <span className="text-[#FF5800]">
              Annual CTC: Rs.{Math.round(monthlyGross * 12).toLocaleString("en-IN")}/-
            </span>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={creating}
            className="px-6 py-3 rounded-xl bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-60 text-white text-sm font-bold shadow-lg shadow-[#FF5800]/20 cursor-pointer"
          >
            {creating
              ? "Generating Stamped Offer PDF..."
              : "Generate Offer Letter (Temp Stage · No Email)"}
          </button>
        </div>
      </form>

      {/* Tracker List */}
      <div className="bg-white rounded-xl sm:rounded-2xl border border-gray-200 p-5 sm:p-6 shadow-sm space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-gray-100 pb-4">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#FF5800]">
              {NEXGEN_ENTITY_NAME}
            </div>
            <h3 className="text-base sm:text-lg font-extrabold text-[#121214] mt-0.5">
              Generated Offer Letters (5-Working-Day Tracker)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Candidates appear in <strong>Temp Stage</strong> here until signed on <code>/onboarding</code>. Unsigned offers auto-delete after 5 working days.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="px-3 py-1.5 rounded-xl bg-amber-50 border border-amber-200 text-center">
              <div className="text-[10px] font-bold uppercase text-amber-700">Temp Pending</div>
              <div className="text-sm font-extrabold text-amber-900">{pendingOffers.length}</div>
            </div>
            <div className="px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-center">
              <div className="text-[10px] font-bold uppercase text-emerald-700">Accepted</div>
              <div className="text-sm font-extrabold text-emerald-900">{signedOffers.length}</div>
            </div>
            <button
              type="button"
              onClick={loadOffers}
              className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-bold text-[#121214]"
            >
              Refresh
            </button>
          </div>
        </div>

        {autoDeletedCount > 0 && (
          <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-2.5 text-xs font-semibold text-amber-900">
            Auto-Cleanup: Deleted {autoDeletedCount} expired offer letter(s) unsigned past 5 working days.
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="inline-flex rounded-xl bg-slate-100 p-1 text-xs font-bold">
            {(["all", "pending", "signed"] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setFilterStatus(tab)}
                className={`px-3 py-1.5 rounded-lg capitalize transition-colors ${
                  filterStatus === tab
                    ? "bg-white text-[#121214] shadow-sm"
                    : "text-slate-500 hover:text-[#121214]"
                }`}
              >
                {tab === "all"
                  ? `All (${offers.length})`
                  : tab === "pending"
                  ? `Temp Pending (${pendingOffers.length})`
                  : `Accepted & Active (${signedOffers.length})`}
              </button>
            ))}
          </div>

          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, Temp ID (TMP-...), Ref No., email..."
            className="sm:w-72 px-3.5 py-2 border border-gray-300 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
          />
        </div>

        {loading ? (
          <div className="py-8 text-center text-xs text-slate-400">Loading offer letters...</div>
        ) : visibleOffers.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500 bg-slate-50 rounded-xl border border-dashed border-slate-200">
            No offer letters found. Use the form above to generate an Offer Letter with Krunal&apos;s signature &amp; stamp.
          </div>
        ) : (
          <div className="space-y-3">
            {visibleOffers.map((o) => {
              const isSigned = o.status === "signed" || Boolean(o.employeeSignedAt);
              const tempId = o.temporaryEmployeeId || o.employeeCode || "—";
              const onboardingLink = `${onboardingBaseUrl}?tempId=${encodeURIComponent(tempId)}`;
              const annualCtc =
                o.employmentType === "intern"
                  ? Math.round((o.stipend ?? o.grossSalary ?? 0) * 12)
                  : Math.round(o.annualCtc || 0);

              return (
                <div
                  key={o.id}
                  className="rounded-2xl border border-slate-200 bg-slate-50/60 p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-4"
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleCopy(`tmp-${o.id}`, tempId)}
                        title="Click to copy Temporary Employee ID"
                        className="px-2.5 py-1 rounded-lg bg-[#121214] text-white font-mono text-xs font-extrabold hover:bg-[#FF5800] transition-colors"
                      >
                        {copiedId === `tmp-${o.id}` ? "Copied!" : `Temp ID: ${tempId}`}
                      </button>
                      <span className="text-[11px] font-mono text-slate-600">
                        {o.refNumber || o.verificationCode}
                      </span>
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                          isSigned
                            ? "bg-emerald-100 text-emerald-700"
                            : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {isSigned
                          ? `✓ Accepted · Employee Portal (${o.employeeCode || "Active"})`
                          : `Temp Stage · ${o.validity?.label || "Pending (5 working days)"}`}
                      </span>
                    </div>

                    <div className="text-sm font-bold text-[#121214]">
                      {o.employeeName}{" "}
                      <span className="font-normal text-xs text-slate-500">({o.employeeEmail})</span>
                    </div>

                    <div className="text-xs text-slate-600 flex flex-wrap gap-x-3 gap-y-1">
                      <span>{o.designation || "Associate"}</span>
                      <span>&bull; {o.officeLocation || DEFAULT_OFFICE_LOCATION}</span>
                      <span>&bull; DOJ: {o.dateOfJoining}</span>
                      <span className="font-semibold text-[#B83D00]">
                        &bull; {o.employmentType === "intern" ? "Annual Stipend" : "Annual CTC"}: Rs.
                        {annualCtc.toLocaleString("en-IN")}/-
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {o.id && (
                      <>
                        <a
                          href={`/api/offers/pdf?offerId=${encodeURIComponent(o.id)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-3 py-1.5 rounded-lg bg-[#121214] hover:bg-[#FF5800] text-white text-xs font-bold transition-colors"
                        >
                          View 2-Page PDF
                        </a>
                        <a
                          href={`/api/offers/pdf?offerId=${encodeURIComponent(o.id)}&download=1`}
                          className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-bold"
                        >
                          Download
                        </a>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => handleCopy(`lnk-${o.id}`, onboardingLink)}
                      className="px-3 py-1.5 rounded-lg bg-[#FFF4EE] border border-[#FFAC80] text-[#B83D00] hover:bg-[#FFE6D6] text-xs font-bold"
                    >
                      {copiedId === `lnk-${o.id}` ? "Link Copied!" : "Copy Onboarding Link"}
                    </button>
                    {o.id && !isSigned && (
                      <button
                        type="button"
                        disabled={busyId === `admin_approve-${o.id}`}
                        onClick={() => handleAction("admin_approve", o.id!)}
                        className="px-3 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-bold disabled:opacity-60"
                      >
                        Stamp Krunal Sign
                      </button>
                    )}
                    <Link
                      href={`/verify?code=${encodeURIComponent(o.verificationCode)}`}
                      target="_blank"
                      className="px-2.5 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-bold"
                    >
                      Verify Seal
                    </Link>
                    {o.id && !isSigned && (
                      <button
                        type="button"
                        disabled={busyId === `del-${o.id}`}
                        onClick={() => handleDelete(o.id!, tempId)}
                        className="px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold disabled:opacity-60"
                      >
                        Delete
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

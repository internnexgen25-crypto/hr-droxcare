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

const INITIAL_OFFER_FORM = () => ({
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
  customClauses: "",
});

export function OfferLettersManagementPanel({
  refreshKey = 0,
  onChanged,
}: {
  refreshKey?: number;
  onChanged?: () => Promise<void> | void;
}) {
  const [offers, setOffers] = useState<OfferWithValidity[]>([]);
  const [loading, setLoading] = useState(true);
  const [filterStatus, setFilterStatus] = useState<
    "all" | "pending" | "awaiting_approval" | "approved"
  >("all");
  const [search, setSearch] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [autoDeletedCount, setAutoDeletedCount] = useState(0);

  const [form, setForm] = useState(INITIAL_OFFER_FORM);
  const [editingOfferId, setEditingOfferId] = useState<string | null>(null);
  const [editingMetaLabel, setEditingMetaLabel] = useState<string>("");
  const [creating, setCreating] = useState(false);
  const [createdOffer, setCreatedOffer] = useState<OfferLetterRecord | null>(null);
  const [approvedCredsBanner, setApprovedCredsBanner] = useState<{
    name: string;
    email: string;
    password: string;
    employeeCode: string;
  } | null>(null);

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
    const cur =
      (Number(form.basicSalary) || 0) +
      (Number(form.hra) || 0) +
      (Number(form.otherAllowances) || 0);
    const total = cur > 0 ? cur : 30000;
    const b = Math.round(total * bRatio);
    const h = Math.round(total * hRatio);
    const o = total - b - h;
    setForm((prev) => ({ ...prev, basicSalary: b, hra: h, otherAllowances: o }));
  }

  function startEditOffer(o: OfferWithValidity) {
    if (!o.id) return;
    setBanner(null);
    setCreatedOffer(null);
    setApprovedCredsBanner(null);
    setEditingOfferId(o.id);
    setEditingMetaLabel(
      `${o.temporaryEmployeeId || o.refNumber || o.verificationCode} · ${o.employeeName}`
    );
    const empType: EmploymentType = o.employmentType === "intern" ? "intern" : "employee";
    setForm({
      name: o.employeeName || "",
      email: o.employeeEmail || "",
      employmentType: empType,
      designation: o.designation || "",
      department: o.department || "Nexgen",
      officeLocation: o.officeLocation || DEFAULT_OFFICE_LOCATION,
      candidateAddress: o.candidateAddress || "",
      dateOfJoining: o.dateOfJoining || new Date().toISOString().split("T")[0],
      basicSalary: empType === "intern" ? 0 : Math.round(o.basicSalary || 0),
      hra: empType === "intern" ? 0 : Math.round(o.hra || 0),
      otherAllowances: empType === "intern" ? 0 : Math.round(o.otherAllowances || 0),
      stipend: empType === "intern" ? Math.round(o.stipend ?? o.grossSalary ?? 0) : 0,
      totalLeaves: typeof o.pendingTotalLeaves === "number" ? o.pendingTotalLeaves : 22,
      bankAccount: o.pendingBankAccount || "",
      ifscCode: o.pendingIfscCode || "",
      customClauses: o.customClauses || "",
    });
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  function cancelEdit() {
    setEditingOfferId(null);
    setEditingMetaLabel("");
    setForm(INITIAL_OFFER_FORM());
  }

  async function handleSubmitOffer(e: React.FormEvent) {
    e.preventDefault();
    setBanner(null);
    setCreatedOffer(null);
    setApprovedCredsBanner(null);
    setCreating(true);
    try {
      const isIntern = form.employmentType === "intern";
      const payload = {
        action: editingOfferId ? "update_offer" : "create_temp_offer",
        ...(editingOfferId ? { offerId: editingOfferId } : {}),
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
        customClauses: form.customClauses.trim(),
      };

      const res = await fetch("/api/offers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ type: "error", text: data.error || "Failed to save Offer Letter." });
        return;
      }
      setCreatedOffer(data.offer || null);
      setBanner({
        type: "success",
        text:
          data.message ||
          (editingOfferId
            ? "Offer Letter updated."
            : "Offer Letter generated with Krunal Sign & Stamp (No email sent)."),
      });
      setEditingOfferId(null);
      setEditingMetaLabel("");
      setForm(INITIAL_OFFER_FORM());
      await loadOffers();
      await onChanged?.();
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Network error while generating Offer Letter.",
      });
    } finally {
      setCreating(false);
    }
  }

  async function handleApproveAndPromote(offerId: string, candidateName: string) {
    if (
      !confirm(
        `Approve signed Offer Letter for ${candidateName} and add them to the Employee Portal?`
      )
    ) {
      return;
    }
    setBusyId(`final-${offerId}`);
    setBanner(null);
    setApprovedCredsBanner(null);
    try {
      const res = await fetch("/api/offers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "final_approve_employee", offerId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ type: "error", text: data.error || "Failed to approve candidate." });
        return;
      }
      if (data.activatedCredentials) {
        setApprovedCredsBanner({
          name: candidateName,
          ...data.activatedCredentials,
        });
      }
      setBanner({
        type: "success",
        text: data.message || `${candidateName} approved and added to the Employee Portal.`,
      });
      await loadOffers();
      await onChanged?.();
    } finally {
      setBusyId(null);
    }
  }

  async function handleStampAction(offerId: string) {
    setBusyId(`admin_approve-${offerId}`);
    setBanner(null);
    try {
      const res = await fetch("/api/offers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "admin_approve", offerId }),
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

  async function handleSendEmail(offerId: string, candidateEmail?: string) {
    setBusyId(`email-${offerId}`);
    setBanner(null);
    try {
      const res = await fetch("/api/offers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "send_email", offerId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({
          type: "error",
          text: data.error || "Failed to send Offer Letter email.",
        });
        return;
      }
      if (data.offer && createdOffer?.id === offerId) {
        setCreatedOffer(data.offer);
      }
      setBanner({
        type: "success",
        text:
          data.message ||
          `Offer Letter emailed to ${data.sentTo || candidateEmail || "candidate"}.`,
      });
      await loadOffers();
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Network error while sending Offer Letter email.",
      });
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
        if (editingOfferId === offerId) cancelEdit();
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

  const isFullyApproved = (o: OfferWithValidity) =>
    o.status === "signed" && Boolean(o.userId || o.adminFinalApproved);
  const isAwaitingApproval = (o: OfferWithValidity) =>
    !isFullyApproved(o) &&
    (o.status === "candidate_accepted" || Boolean(o.employeeSignedAt));
  const isPendingSign = (o: OfferWithValidity) =>
    !isFullyApproved(o) && !isAwaitingApproval(o) && o.status !== "revoked";

  const pendingCount = offers.filter(isPendingSign).length;
  const awaitingApprovalCount = offers.filter(isAwaitingApproval).length;
  const approvedCount = offers.filter(isFullyApproved).length;

  const visibleOffers = offers.filter((o) => {
    if (filterStatus === "pending" && !isPendingSign(o)) return false;
    if (filterStatus === "awaiting_approval" && !isAwaitingApproval(o)) return false;
    if (filterStatus === "approved" && !isFullyApproved(o)) return false;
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
      <div>
        <span className="inline-block px-2.5 py-0.5 rounded-full bg-[#FFF4EE] border border-[#FFAC80] text-[#B83D00] text-[11px] font-bold uppercase tracking-wider">
          Authorized Signatory Only: {KRUNAL_SIGNATORY_NAME}
        </span>
        <h2 className="text-xl sm:text-2xl font-bold text-[#121214] mt-1">
          Offer Letters &amp; Candidate Onboarding Approval
        </h2>
        <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
          1) Krunal generates or edits Offer Letters (Temp Stage, no emails). 2) Candidate signs within 5 working days on <code>/onboarding</code>. 3) Krunal clicks <strong>Approve</strong> to add them to the Employee Portal.
        </p>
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

      {approvedCredsBanner && (
        <div className="bg-emerald-50 border border-emerald-300 rounded-2xl p-5 shadow-sm space-y-2">
          <div className="text-xs font-extrabold uppercase tracking-wider text-emerald-800">
            ✓ Approved &amp; Added to Employee Portal — {approvedCredsBanner.name}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs bg-white border border-emerald-200 rounded-xl p-3">
            <div>
              <span className="text-slate-500 block text-[10px] uppercase font-bold">Employee Code</span>
              <span className="font-mono font-extrabold text-[#121214]">{approvedCredsBanner.employeeCode}</span>
            </div>
            <div>
              <span className="text-slate-500 block text-[10px] uppercase font-bold">Login Email</span>
              <span className="font-mono font-bold text-[#121214]">{approvedCredsBanner.email}</span>
            </div>
            <div>
              <span className="text-slate-500 block text-[10px] uppercase font-bold">Initial Portal Password</span>
              <span className="font-mono font-extrabold text-[#B83D00]">{approvedCredsBanner.password}</span>
            </div>
          </div>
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
            <span
              className={`text-xs font-semibold border px-3 py-1 rounded-full ${
                createdOffer.emailSent
                  ? "text-emerald-800 bg-white border-emerald-300"
                  : "text-amber-800 bg-amber-50 border-amber-200"
              }`}
            >
              {createdOffer.emailSent
                ? `✓ Emailed to ${createdOffer.employeeEmail}`
                : "Temp Stage Only (Click Send Email or share Temp ID)"}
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
                <button
                  type="button"
                  disabled={busyId === `email-${createdOffer.id}`}
                  onClick={() => handleSendEmail(createdOffer.id!, createdOffer.employeeEmail)}
                  className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-bold shadow-sm cursor-pointer"
                >
                  {busyId === `email-${createdOffer.id}`
                    ? "Sending Email..."
                    : createdOffer.emailSent
                    ? "Resend Email"
                    : "Send Email"}
                </button>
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

      {/* Generate / Edit Offer Letter Form */}
      <form
        onSubmit={handleSubmitOffer}
        className={`rounded-2xl border p-6 shadow-sm space-y-5 ${
          editingOfferId
            ? "bg-amber-50/40 border-amber-300"
            : "bg-white border-gray-200"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
          <div>
            <h3 className="text-base font-bold text-[#121214]">
              {editingOfferId
                ? `Edit Offer Letter (${editingMetaLabel})`
                : "Generate New Offer Letter (Temp Stage)"}
            </h3>
            <p className="text-xs text-slate-500">
              Automatically applies Krunal Mistry&apos;s signature &amp; Nexgen Mumbai stamp on Page 1 and Company Rules on Page 2.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {editingOfferId && (
              <button
                type="button"
                onClick={cancelEdit}
                className="px-3 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-bold text-slate-700"
              >
                Cancel Edit
              </button>
            )}
            <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/krunal-signature.png" alt="Krunal Sign" className="h-7 w-auto object-contain" />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/nexgen-stamp.png" alt="Nexgen Stamp" className="h-7 w-7 object-contain -ml-1.5" />
            </div>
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
              className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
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
              className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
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
              className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
            />
          </div>

          <div>
            <label className="block font-semibold text-gray-700 mb-1">Office Location</label>
            <input
              type="text"
              placeholder="e.g. Mumbai"
              value={form.officeLocation}
              onChange={(e) => setForm({ ...form, officeLocation: e.target.value })}
              className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
            />
          </div>

          <div>
            <label className="block font-semibold text-gray-700 mb-1">Date of Joining</label>
            <input
              type="date"
              required
              value={form.dateOfJoining}
              onChange={(e) => setForm({ ...form, dateOfJoining: e.target.value })}
              className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
            />
          </div>

          <div>
            <label className="block font-semibold text-gray-700 mb-1">Department</label>
            <input
              type="text"
              value={form.department}
              onChange={(e) => setForm({ ...form, department: e.target.value })}
              className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="block font-semibold text-gray-700 mb-1">Candidate Address</label>
            <input
              type="text"
              placeholder="Optional residential address"
              value={form.candidateAddress}
              onChange={(e) => setForm({ ...form, candidateAddress: e.target.value })}
              className="w-full px-3.5 py-2.5 border border-gray-300 rounded-xl bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
            />
          </div>

          <div className="sm:col-span-2 lg:col-span-3">
            <label className="block font-semibold text-gray-700 mb-1">
              Additional Offer Terms / Special Clauses (Optional — printed cleanly on Page 1)
            </label>
            <textarea
              rows={2}
              placeholder="Optional custom clause (e.g., Notice period of 30 days after confirmation, performance bonus, etc.)"
              value={form.customClauses}
              onChange={(e) => setForm({ ...form, customClauses: e.target.value })}
              className="w-full px-3.5 py-2 border border-gray-300 rounded-xl bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#FF5800]"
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

        <div className="flex flex-col items-end gap-2">
          {banner?.type === "error" && (
            <div className="w-full rounded-xl px-4 py-2.5 text-xs font-semibold bg-rose-50 border border-rose-200 text-rose-700">
              {banner.text}
            </div>
          )}
          <div className="flex justify-end gap-3">
            {editingOfferId && (
              <button
                type="button"
                onClick={cancelEdit}
                className="px-5 py-3 rounded-xl border border-gray-300 bg-white hover:bg-gray-50 text-gray-700 text-sm font-bold"
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              disabled={creating}
              className="px-6 py-3 rounded-xl bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-60 text-white text-sm font-bold shadow-lg shadow-[#FF5800]/20 cursor-pointer"
            >
              {creating
                ? "Saving..."
                : editingOfferId
                ? "Save Edited Offer Letter"
                : "Generate Offer Letter (Temp Stage · No Email)"}
            </button>
          </div>
        </div>
      </form>

      {/* Tracker & Approval List */}
      <div className="bg-white rounded-xl sm:rounded-2xl border border-gray-200 p-5 sm:p-6 shadow-sm space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-gray-100 pb-4">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#FF5800]">
              {NEXGEN_ENTITY_NAME}
            </div>
            <h3 className="text-base sm:text-lg font-extrabold text-[#121214] mt-0.5">
              Generated Offer Letters &amp; Final Approval Queue
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Once a candidate submits their signature on <code>/onboarding</code>, click <strong>Approve &amp; Add Employee</strong> to promote them into the Employee Portal.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="px-3 py-1.5 rounded-xl bg-amber-50 border border-amber-200 text-center">
              <div className="text-[10px] font-bold uppercase text-amber-700">Temp Pending</div>
              <div className="text-sm font-extrabold text-amber-900">{pendingCount}</div>
            </div>
            <div className="px-3 py-1.5 rounded-xl bg-blue-50 border border-blue-200 text-center">
              <div className="text-[10px] font-bold uppercase text-blue-700">Needs Approval</div>
              <div className="text-sm font-extrabold text-blue-900">{awaitingApprovalCount}</div>
            </div>
            <div className="px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-center">
              <div className="text-[10px] font-bold uppercase text-emerald-700">Approved</div>
              <div className="text-sm font-extrabold text-emerald-900">{approvedCount}</div>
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
          <div className="inline-flex flex-wrap rounded-xl bg-slate-100 p-1 text-xs font-bold gap-0.5">
            {(
              [
                ["all", `All (${offers.length})`],
                ["pending", `Temp Pending (${pendingCount})`],
                ["awaiting_approval", `Awaiting HR Approve (${awaitingApprovalCount})`],
                ["approved", `Approved Employees (${approvedCount})`],
              ] as const
            ).map(([tabKey, tabLabel]) => (
              <button
                key={tabKey}
                type="button"
                onClick={() => setFilterStatus(tabKey)}
                className={`px-3 py-1.5 rounded-lg transition-colors ${
                  filterStatus === tabKey
                    ? "bg-white text-[#121214] shadow-sm"
                    : "text-slate-500 hover:text-[#121214]"
                }`}
              >
                {tabLabel}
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
            No offer letters found for this filter.
          </div>
        ) : (
          <div className="space-y-3">
            {visibleOffers.map((o) => {
              const fullyApproved = isFullyApproved(o);
              const awaitingApprove = isAwaitingApproval(o);
              const tempId = o.temporaryEmployeeId || o.employeeCode || "—";
              const onboardingLink = `${onboardingBaseUrl}?tempId=${encodeURIComponent(tempId)}`;
              const annualCtc =
                o.employmentType === "intern"
                  ? Math.round((o.stipend ?? o.grossSalary ?? 0) * 12)
                  : Math.round(o.annualCtc || 0);

              return (
                <div
                  key={o.id}
                  className={`rounded-2xl border p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-4 ${
                    awaitingApprove
                      ? "border-blue-300 bg-blue-50/40"
                      : "border-slate-200 bg-slate-50/60"
                  }`}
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
                          fullyApproved
                            ? "bg-emerald-100 text-emerald-700"
                            : awaitingApprove
                            ? "bg-blue-100 text-blue-800"
                            : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {fullyApproved
                          ? `✓ Approved · Employee Portal (${o.employeeCode || "Active"})`
                          : awaitingApprove
                          ? `✓ Candidate Signed (${o.employeeSignatureName || o.employeeName}) · Click Approve`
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
                    {o.id && awaitingApprove && (
                      <button
                        type="button"
                        disabled={busyId === `final-${o.id}`}
                        onClick={() => handleApproveAndPromote(o.id!, o.employeeName)}
                        className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold shadow-sm disabled:opacity-60"
                      >
                        {busyId === `final-${o.id}`
                          ? "Approving..."
                          : "✓ Approve & Add Employee"}
                      </button>
                    )}
                    {o.id && !fullyApproved && (
                      <button
                        type="button"
                        onClick={() => startEditOffer(o)}
                        className="px-3 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-bold"
                      >
                        Edit Offer
                      </button>
                    )}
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
                        {o.status !== "revoked" && (
                          <button
                            type="button"
                            disabled={busyId === `email-${o.id}`}
                            onClick={() => handleSendEmail(o.id!, o.employeeEmail)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors disabled:opacity-60 cursor-pointer ${
                              o.emailSent
                                ? "bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200"
                                : "bg-blue-600 hover:bg-blue-700 text-white"
                            }`}
                          >
                            {busyId === `email-${o.id}`
                              ? "Sending..."
                              : o.emailSent
                              ? "Resend Email"
                              : "Send Email"}
                          </button>
                        )}
                      </>
                    )}
                    {!fullyApproved && (
                      <button
                        type="button"
                        onClick={() => handleCopy(`lnk-${o.id}`, onboardingLink)}
                        className="px-3 py-1.5 rounded-lg bg-[#FFF4EE] border border-[#FFAC80] text-[#B83D00] hover:bg-[#FFE6D6] text-xs font-bold"
                      >
                        {copiedId === `lnk-${o.id}` ? "Link Copied!" : "Copy Onboarding Link"}
                      </button>
                    )}
                    {o.id && !fullyApproved && (
                      <button
                        type="button"
                        disabled={busyId === `admin_approve-${o.id}`}
                        onClick={() => handleStampAction(o.id!)}
                        className="px-2.5 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-bold disabled:opacity-60"
                      >
                        Stamp Seal
                      </button>
                    )}
                    <Link
                      href={`/verify?code=${encodeURIComponent(o.verificationCode)}`}
                      target="_blank"
                      className="px-2.5 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-bold"
                    >
                      Verify
                    </Link>
                    {o.id && !fullyApproved && (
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

"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  DOCUMENT_TYPE_LABELS,
  MAX_DOCUMENTS_PER_EMPLOYEE,
  prepareDocumentForUpload,
} from "@/lib/documentClientUtils";
import type {
  EmployeeDocumentRecord,
  EmployeeDocumentType,
  OfferLetterRecord,
  WarningLetterRecord,
  WarningLevel,
} from "@/lib/types";

interface Props {
  mode: "admin" | "employee";
  userId?: string;
  employeeName: string;
  employeeEmail?: string;
  employeeCode?: string;
}

const WARNING_LEVELS: WarningLevel[] = [
  "Verbal Warning Record",
  "First Written Warning",
  "Second Written Warning",
  "Final Written Warning",
  "Show-Cause Notice",
];

/**
 * Shared panel inside Admin Employee Details Modal & Employee Portal "Documents & Letters" tab
 * supporting up to 5 stored KYC documents per employee, Offer Letters, and Warning Letters.
 */
export function EmployeeDocumentsAndLettersPanel({
  mode,
  userId,
  employeeName,
  employeeEmail,
}: Props) {
  const [docs, setDocs] = useState<EmployeeDocumentRecord[]>([]);
  const [offers, setOffers] = useState<OfferLetterRecord[]>([]);
  const [warnings, setWarnings] = useState<WarningLetterRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [newDocType, setNewDocType] = useState<EmployeeDocumentType>("aadhaar");
  const [newDocTitle, setNewDocTitle] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [showWarnForm, setShowWarnForm] = useState(false);
  const [warnForm, setWarnForm] = useState<{
    warningLevel: WarningLevel;
    subject: string;
    incidentDate: string;
    reason: string;
    correctiveAction: string;
    deadlineDate: string;
  }>({
    warningLevel: "First Written Warning",
    subject: "",
    incidentDate: new Date().toISOString().slice(0, 10),
    reason: "",
    correctiveAction: "",
    deadlineDate: "",
  });

  const loadAll = useCallback(async () => {
    if (!userId) return;
    setLoading(true);
    try {
      const q = mode === "admin" ? `?userId=${encodeURIComponent(userId)}` : "";
      const [dRes, oRes, wRes] = await Promise.all([
        fetch(`/api/documents${q}`),
        fetch(`/api/offers${q}`),
        fetch(`/api/warnings${q}`),
      ]);
      const [dJson, oJson, wJson] = await Promise.all([
        dRes.json().catch(() => ({})),
        oRes.json().catch(() => ({})),
        wRes.json().catch(() => ({})),
      ]);
      if (dRes.ok) setDocs(dJson.documents || []);
      if (oRes.ok) setOffers(oJson.offers || []);
      if (wRes.ok) setWarnings(wJson.warnings || []);
    } finally {
      setLoading(false);
    }
  }, [userId, mode]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleUploadDoc = async (
    file: File,
    docType: EmployeeDocumentType,
    customTitle?: string,
    replaceId?: string
  ) => {
    if (!userId) return;
    if (!replaceId && docs.length >= MAX_DOCUMENTS_PER_EMPLOYEE) {
      setBanner({
        type: "error",
        text: `Maximum ${MAX_DOCUMENTS_PER_EMPLOYEE} documents allowed per employee. Delete one first to upload another.`,
      });
      return;
    }

    setBanner(null);
    setUploading(true);
    try {
      const prepared = await prepareDocumentForUpload(file);
      const res = await fetch("/api/documents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId,
          replaceId,
          docType,
          title: customTitle?.trim() || DOCUMENT_TYPE_LABELS[docType],
          ...prepared,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ type: "error", text: data.error || "Upload failed." });
        return;
      }
      if (!replaceId) setNewDocTitle("");
      setBanner({ type: "success", text: data.message || "Document stored." });
      await loadAll();
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Could not upload document.",
      });
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteDoc = async (docId: string) => {
    setBanner(null);
    setBusyAction(`del-${docId}`);
    try {
      const res = await fetch(`/api/documents?id=${encodeURIComponent(docId)}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ type: "error", text: data.error || "Delete failed." });
        return;
      }
      setBanner({ type: "success", text: "Document removed." });
      await loadAll();
    } finally {
      setBusyAction(null);
    }
  };

  const handleOfferAction = async (
    action: "issue" | "resend" | "admin_approve",
    offerId?: string
  ) => {
    if (!userId) return;
    setBanner(null);
    setBusyAction(`offer-${action}-${offerId || "new"}`);
    try {
      const res = await fetch("/api/offers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, userId, offerId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ type: "error", text: data.error || "Offer action failed." });
        return;
      }
      setBanner({ type: "success", text: data.message || "Offer letter updated." });
      await loadAll();
    } finally {
      setBusyAction(null);
    }
  };

  const handleIssueWarning = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userId) return;
    setBanner(null);
    setBusyAction("warn-issue");
    try {
      const res = await fetch("/api/warnings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, ...warnForm }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ type: "error", text: data.error || "Failed to issue warning letter." });
        return;
      }
      setShowWarnForm(false);
      setWarnForm({
        warningLevel: "First Written Warning",
        subject: "",
        incidentDate: new Date().toISOString().slice(0, 10),
        reason: "",
        correctiveAction: "",
        deadlineDate: "",
      });
      setBanner({
        type: data.emailSent ? "success" : "error",
        text: data.message || "Warning letter issued.",
      });
      await loadAll();
    } finally {
      setBusyAction(null);
    }
  };

  const handleAckWarning = async (warningId: string) => {
    setBanner(null);
    setBusyAction(`ack-${warningId}`);
    try {
      const res = await fetch("/api/warnings/acknowledge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ warningId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ type: "error", text: data.error || "Acknowledgement failed." });
        return;
      }
      setBanner({ type: "success", text: data.message || "Warning letter acknowledged." });
      await loadAll();
    } finally {
      setBusyAction(null);
    }
  };

  if (!userId) {
    return (
      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-800">
        {employeeName} is not registered with a portal user account yet. Register the employee first to store KYC documents, issue Offer Letters, or send Warning Letters.
      </div>
    );
  }

  const atDocLimit = docs.length >= MAX_DOCUMENTS_PER_EMPLOYEE;

  return (
    <div className="space-y-5">
      {banner && (
        <div
          className={`rounded-xl border px-3.5 py-2.5 text-xs font-semibold flex items-center justify-between gap-2 ${
            banner.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-700"
              : "bg-rose-50 border-rose-200 text-rose-700"
          }`}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} className="font-bold">
            ✕
          </button>
        </div>
      )}

      {/* 1. Stored KYC Documents (Up to 5 documents per employee) */}
      <div className="rounded-2xl border border-slate-200 bg-slate-50/60 p-4 space-y-3.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h4 className="text-xs sm:text-sm font-bold text-[#121214]">
              KYC &amp; Onboarding Documents (Aadhaar, PAN, Bank Copy &amp; More)
            </h4>
            <p className="text-[11px] text-slate-500">
              {loading
                ? "Loading stored documents..."
                : "Upload multiple documents (PDF, JPG, PNG) up to 5 files total."}
            </p>
          </div>
          <span
            className={`px-2.5 py-1 rounded-full text-[11px] font-bold ${
              atDocLimit
                ? "bg-amber-100 text-amber-800 border border-amber-300"
                : "bg-emerald-100 text-emerald-700"
            }`}
          >
            {docs.length} / {MAX_DOCUMENTS_PER_EMPLOYEE} Documents
          </span>
        </div>

        {/* Upload New Document Bar */}
        <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
            <select
              value={newDocType}
              disabled={atDocLimit || uploading}
              onChange={(e) => setNewDocType(e.target.value as EmployeeDocumentType)}
              className="sm:col-span-4 px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-[#FF5800] disabled:opacity-50"
            >
              <option value="aadhaar">Aadhaar Card</option>
              <option value="pan">PAN Card</option>
              <option value="bankCopy">Bank Details Copy / Cancelled Cheque</option>
              <option value="other">Other KYC Document</option>
            </select>
            <input
              type="text"
              disabled={atDocLimit || uploading}
              value={newDocTitle}
              onChange={(e) => setNewDocTitle(e.target.value)}
              placeholder={`Document label (default: ${DOCUMENT_TYPE_LABELS[newDocType]})`}
              className="sm:col-span-5 px-3 py-2 rounded-xl border border-slate-200 text-xs focus:outline-none focus:ring-2 focus:ring-[#FF5800] disabled:opacity-50"
            />
            <label
              className={`sm:col-span-3 px-3 py-2 rounded-xl text-xs font-bold text-center transition-colors ${
                atDocLimit || uploading
                  ? "bg-slate-200 text-slate-500 cursor-not-allowed"
                  : "bg-[#FF5800] hover:bg-[#E04D00] text-white cursor-pointer"
              }`}
            >
              <span>
                {uploading
                  ? "Uploading..."
                  : atDocLimit
                  ? "5 / 5 Limit Reached"
                  : "+ Upload Document"}
              </span>
              {!atDocLimit && !uploading && (
                <input
                  type="file"
                  accept=".pdf,image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleUploadDoc(f, newDocType, newDocTitle);
                    e.target.value = "";
                  }}
                />
              )}
            </label>
          </div>
          {atDocLimit && (
            <p className="text-[11px] text-amber-700 font-medium">
              Maximum 5 documents stored. Delete or replace an existing document below to upload a new file.
            </p>
          )}
        </div>

        {/* List of Stored Documents */}
        {docs.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white/70 p-4 text-center text-xs text-slate-400">
            No KYC documents uploaded yet. Use the upload bar above to store up to 5 documents.
          </div>
        ) : (
          <div className="space-y-2">
            {docs.map((d) => (
              <div
                key={d.id}
                className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2 py-0.5 rounded-full bg-[#FFF4EE] text-[#B83D00] text-[10px] font-bold uppercase">
                      {DOCUMENT_TYPE_LABELS[d.docType] || d.docType}
                    </span>
                    <span className="font-bold text-[#121214] truncate">{d.title}</span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                    {d.fileName} • {Math.max(1, Math.round(d.fileSize / 1024))} KB • Uploaded{" "}
                    {(d.uploadedAt || "").slice(0, 10)}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  {d.id && (
                    <>
                      <a
                        href={`/api/documents/${d.id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2.5 py-1.5 rounded-lg bg-[#121214] hover:bg-[#FF5800] text-white text-[11px] font-bold transition-colors"
                      >
                        View
                      </a>
                      <a
                        href={`/api/documents/${d.id}?download=1`}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold transition-colors"
                      >
                        Download
                      </a>
                      <label className="px-2.5 py-1.5 rounded-lg border border-slate-200 hover:border-[#FF5800] text-slate-700 hover:text-[#FF5800] text-[11px] font-bold cursor-pointer">
                        Replace
                        <input
                          type="file"
                          accept=".pdf,image/png,image/jpeg,image/webp"
                          disabled={uploading}
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) handleUploadDoc(f, d.docType, d.title, d.id);
                            e.target.value = "";
                          }}
                        />
                      </label>
                      {mode === "admin" && (
                        <button
                          type="button"
                          disabled={busyAction === `del-${d.id}`}
                          onClick={() => handleDeleteDoc(d.id!)}
                          className="px-2 py-1.5 rounded-lg text-rose-600 hover:bg-rose-50 text-[11px] font-bold"
                        >
                          Delete
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 2. Offer Letter & Digital Signature Status */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-xs sm:text-sm font-bold text-[#121214]">
              Offer Letter &amp; Digital Acceptance
            </h4>
            <p className="text-[11px] text-slate-500">
              Issued on official Droxcare Letterhead with Digital Signatures &amp; Seal verification.
            </p>
          </div>
          {mode === "admin" && (
            <button
              type="button"
              disabled={busyAction === "offer-issue-new"}
              onClick={() => handleOfferAction("issue")}
              className="px-3 py-1.5 rounded-xl bg-[#FF5800] hover:bg-[#E04D00] disabled:opacity-50 text-white text-xs font-bold transition-colors"
            >
              {busyAction === "offer-issue-new"
                ? "Sending..."
                : offers.length > 0
                ? "Issue New Offer Letter"
                : "Generate & Email Offer Letter"}
            </button>
          )}
        </div>

        {offers.length === 0 ? (
          <div className="text-xs text-slate-500 bg-slate-50 rounded-xl p-3">
            No offer letter issued yet.{mode === "admin" ? ` Click "Generate & Email Offer Letter" to send one to ${employeeEmail || employeeName}.` : ""}
          </div>
        ) : (
          <div className="space-y-2.5">
            {offers.map((o) => {
              const isSigned = o.status === "signed" || Boolean(o.employeeSignedAt);
              return (
                <div
                  key={o.id}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                >
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-bold text-[#121214]">
                        {o.verificationCode}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          isSigned
                            ? "bg-emerald-100 text-emerald-700"
                            : o.status === "approved"
                            ? "bg-blue-100 text-blue-700"
                            : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {isSigned
                          ? `✓ Signed by ${o.employeeSignatureName}`
                          : o.status === "approved"
                          ? "Admin Approved (Awaiting Employee Sign)"
                          : "Pending Employee Signature"}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {o.designation} • Gross ₹{Math.round(o.grossSalary).toLocaleString("en-IN")}/mo • Issued {o.createdAt.slice(0, 10)}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {o.id && (
                      <>
                        <a
                          href={`/api/offers/pdf?offerId=${encodeURIComponent(o.id)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-2.5 py-1.5 rounded-lg bg-[#121214] hover:bg-[#FF5800] text-white text-[11px] font-bold"
                        >
                          View PDF
                        </a>
                        <a
                          href={`/api/offers/pdf?offerId=${encodeURIComponent(o.id)}&download=1`}
                          className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-[11px] font-bold"
                        >
                          Download
                        </a>
                      </>
                    )}
                    {!isSigned && (
                      <Link
                        href={`/offer/${encodeURIComponent(o.signToken)}`}
                        target="_blank"
                        className="px-2.5 py-1.5 rounded-lg bg-[#FF5800] hover:bg-[#E04D00] text-white text-[11px] font-bold"
                      >
                        {mode === "employee" ? "Approve & Sign →" : "Sign Link ↗"}
                      </Link>
                    )}
                    {mode === "admin" && o.id && (
                      <>
                        <button
                          type="button"
                          disabled={busyAction === `offer-admin_approve-${o.id}`}
                          onClick={() => handleOfferAction("admin_approve", o.id)}
                          className="px-2.5 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 text-[11px] font-bold"
                        >
                          Stamp Admin Sign
                        </button>
                        <button
                          type="button"
                          disabled={busyAction === `offer-resend-${o.id}`}
                          onClick={() => handleOfferAction("resend", o.id)}
                          className="px-2.5 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 text-[11px] font-bold"
                        >
                          Resend Email
                        </button>
                      </>
                    )}
                    <Link
                      href={`/verify?code=${encodeURIComponent(o.verificationCode)}`}
                      target="_blank"
                      className="px-2.5 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-[11px] font-bold"
                    >
                      Verify Seal
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 3. Warning Letters & Disciplinary Notices */}
      <div className="rounded-2xl border border-rose-200/80 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-xs sm:text-sm font-bold text-[#121214]">
              Warning Letters &amp; Formal Notices
            </h4>
            <p className="text-[11px] text-slate-500">
              Issued on official Droxcare Letterhead and automatically emailed with Digital Signature.
            </p>
          </div>
          {mode === "admin" && (
            <button
              type="button"
              onClick={() => setShowWarnForm((v) => !v)}
              className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition-colors"
            >
              {showWarnForm ? "Close Form" : "+ Issue Warning Letter"}
            </button>
          )}
        </div>

        {mode === "admin" && showWarnForm && (
          <form
            onSubmit={handleIssueWarning}
            className="rounded-xl border border-rose-200 bg-rose-50/50 p-4 space-y-3"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Warning Classification
                </label>
                <select
                  value={warnForm.warningLevel}
                  onChange={(e) =>
                    setWarnForm({ ...warnForm, warningLevel: e.target.value as WarningLevel })
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-rose-500"
                >
                  {WARNING_LEVELS.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {lvl}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Incident Date
                </label>
                <input
                  type="date"
                  required
                  value={warnForm.incidentDate}
                  onChange={(e) => setWarnForm({ ...warnForm, incidentDate: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs focus:outline-none focus:ring-2 focus:ring-rose-500"
                />
              </div>
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Subject <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                required
                value={warnForm.subject}
                onChange={(e) => setWarnForm({ ...warnForm, subject: e.target.value })}
                placeholder="e.g. Repeated Unauthorized Absence / Conduct Policy Breach"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs focus:outline-none focus:ring-2 focus:ring-rose-500"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Detailed Reason / Incident Description <span className="text-rose-500">*</span>
              </label>
              <textarea
                rows={3}
                required
                value={warnForm.reason}
                onChange={(e) => setWarnForm({ ...warnForm, reason: e.target.value })}
                placeholder="Describe the incident, dates, and policy reference..."
                className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs focus:outline-none focus:ring-2 focus:ring-rose-500"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Required Corrective Action (optional)
                </label>
                <input
                  type="text"
                  value={warnForm.correctiveAction}
                  onChange={(e) =>
                    setWarnForm({ ...warnForm, correctiveAction: e.target.value })
                  }
                  placeholder="e.g. Maintain punctual check-in and notify manager prior to absence"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs focus:outline-none focus:ring-2 focus:ring-rose-500"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Review Deadline (optional)
                </label>
                <input
                  type="date"
                  value={warnForm.deadlineDate}
                  onChange={(e) => setWarnForm({ ...warnForm, deadlineDate: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs focus:outline-none focus:ring-2 focus:ring-rose-500"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="submit"
                disabled={busyAction === "warn-issue"}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-bold"
              >
                {busyAction === "warn-issue"
                  ? "Sending Warning Email..."
                  : "Issue & Email Warning Letter"}
              </button>
            </div>
          </form>
        )}

        {warnings.length === 0 ? (
          <div className="text-xs text-slate-500 bg-slate-50 rounded-xl p-3">
            No warning letters on record.
          </div>
        ) : (
          <div className="space-y-2">
            {warnings.map((w) => (
              <div
                key={w.id}
                className="rounded-xl border border-rose-200 bg-rose-50/40 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 text-[10px] font-bold">
                      {w.warningLevel}
                    </span>
                    <span className="font-bold text-[#121214]">{w.subject}</span>
                    <span className="font-mono text-[11px] text-slate-500">
                      {w.verificationCode}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-600">
                    Incident: {w.incidentDate} • Issued: {w.issuedAt.slice(0, 10)}{" "}
                    {w.acknowledgedByEmployee
                      ? `• Acknowledged ${w.acknowledgedAt?.slice(0, 10)}`
                      : "• Pending acknowledgement"}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  {w.id && (
                    <>
                      <a
                        href={`/api/warnings/pdf?warningId=${encodeURIComponent(w.id)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2.5 py-1.5 rounded-lg bg-[#121214] hover:bg-[#FF5800] text-white text-[11px] font-bold"
                      >
                        View PDF
                      </a>
                      <a
                        href={`/api/warnings/pdf?warningId=${encodeURIComponent(w.id)}&download=1`}
                        className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-[11px] font-bold"
                      >
                        Download
                      </a>
                      {mode === "employee" && !w.acknowledgedByEmployee && (
                        <button
                          type="button"
                          disabled={busyAction === `ack-${w.id}`}
                          onClick={() => handleAckWarning(w.id!)}
                          className="px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold"
                        >
                          Acknowledge
                        </button>
                      )}
                    </>
                  )}
                  <Link
                    href={`/verify?code=${encodeURIComponent(w.verificationCode)}`}
                    target="_blank"
                    className="px-2.5 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-[11px] font-bold"
                  >
                    Verify Seal
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

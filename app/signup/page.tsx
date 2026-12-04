"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import AuthSplitShell from "@/app/components/AuthSplitShell";
import { SignaturePad } from "@/app/components/SignaturePad";
import type { OfferLetterRecord } from "@/lib/types";

type EmployeeType = "offer-onboarding" | "existing" | "new";
type SearchStep = "idle" | "enter-firstname" | "enter-lastname" | "confirmed";

interface AttendanceEmployee {
  employeeCode: string;
  employeeName: string;
}

export default function SignupPage() {
  const router = useRouter();

  const [employeeType, setEmployeeType] = useState<EmployeeType | "">("");
  const [searchStep, setSearchStep] = useState<SearchStep>("idle");
  const [searchFirstName, setSearchFirstName] = useState("");
  const [searchLastName, setSearchLastName] = useState("");
  const [matchedEmployee, setMatchedEmployee] = useState<AttendanceEmployee | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");

  // Offer Letter self-service onboarding states
  const [offerLookupQuery, setOfferLookupQuery] = useState("");
  const [lookingUpOffer, setLookingUpOffer] = useState(false);
  const [offerLookupError, setOfferLookupError] = useState("");
  const [offerNoNeedMsg, setOfferNoNeedMsg] = useState("");
  const [matchedOffer, setMatchedOffer] = useState<OfferLetterRecord | null>(null);
  const [offerSignedName, setOfferSignedName] = useState("");
  const [offerSignatureUrl, setOfferSignatureUrl] = useState("");
  const [offerApproved, setOfferApproved] = useState(false);
  const [signingOffer, setSigningOffer] = useState(false);
  const [offerSignMsg, setOfferSignMsg] = useState("");

  const [form, setForm] = useState({
    email: "",
    password: "",
    role: "employee" as "admin" | "employee",
    name: "",
    dateOfJoining: "",
    designation: "",
    department: "",
    bankAccount: "",
    ifscCode: "",
  });
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [redirecting, setRedirecting] = useState(false);

  function handleFormChange(e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) {
    setForm({ ...form, [e.target.name]: e.target.value });
  }

  async function handleOfferLookup() {
    if (!offerLookupQuery.trim()) {
      setOfferLookupError("Please enter your email address or Offer verification code.");
      return;
    }
    setLookingUpOffer(true);
    setOfferLookupError("");
    setOfferNoNeedMsg("");
    setMatchedOffer(null);
    setOfferSignMsg("");
    try {
      const res = await fetch(
        `/api/offers/lookup?query=${encodeURIComponent(offerLookupQuery.trim())}`
      );
      const data = await res.json().catch(() => ({}));
      if (data.noOfferNeeded) {
        setOfferNoNeedMsg(
          data.message ||
            "Existing employees do not need an Offer Letter. Please sign in or use Existing Employee signup."
        );
        return;
      }
      if (!res.ok || !data.offer) {
        setOfferLookupError(
          data.error || "No pending Offer Letter found for that email or code."
        );
        return;
      }
      setMatchedOffer(data.offer);
      setOfferSignedName(data.offer.employeeName || "");
      setOfferSignatureUrl("");
      setOfferApproved(false);
    } catch {
      setOfferLookupError("Failed to look up Offer Letter. Please try again.");
    } finally {
      setLookingUpOffer(false);
    }
  }

  async function handleOfferSignSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!matchedOffer?.signToken) return;
    setOfferLookupError("");
    setOfferSignMsg("");
    setSigningOffer(true);
    try {
      const res = await fetch("/api/offers/sign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: matchedOffer.signToken,
          signedName: offerSignedName.trim(),
          signatureDataUrl: offerSignatureUrl,
          approved: offerApproved,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setOfferLookupError(data.error || "Failed to approve and sign Offer Letter.");
        return;
      }
      if (data.offer) setMatchedOffer(data.offer);
      setOfferSignMsg(
        data.message ||
          `Done! Your Portal Login Email & Password have been emailed to ${matchedOffer.employeeEmail}.`
      );
    } catch {
      setOfferLookupError("Network error while signing Offer Letter.");
    } finally {
      setSigningOffer(false);
    }
  }

  async function handleFirstNameSearch() {
    if (!searchFirstName.trim()) {
      setSearchError("Please enter a first name.");
      return;
    }
    setSearching(true);
    setSearchError("");
    setMatchedEmployee(null);
    try {
      const res = await fetch(`/api/attendance-employees?firstName=${encodeURIComponent(searchFirstName.trim())}`);
      const data = await res.json();
      const results: AttendanceEmployee[] = data.employees ?? [];
      if (results.length === 0) {
        setSearchError("No employee found with that first name. Make sure the attendance file has been uploaded.");
      } else if (results.length === 1) {
        setMatchedEmployee(results[0]);
        setSearchStep("confirmed");
      } else {
        setSearchStep("enter-lastname");
      }
    } catch {
      setSearchError("Search failed. Please try again.");
    } finally {
      setSearching(false);
    }
  }

  async function handleLastNameSearch() {
    if (!searchLastName.trim()) {
      setSearchError("Please enter a last name.");
      return;
    }
    setSearching(true);
    setSearchError("");
    try {
      const res = await fetch(
        `/api/attendance-employees?firstName=${encodeURIComponent(searchFirstName.trim())}&lastName=${encodeURIComponent(searchLastName.trim())}`
      );
      const data = await res.json();
      const results: AttendanceEmployee[] = data.employees ?? [];
      if (results.length === 0) {
        setSearchError("No employee found with that name. Please check your spelling.");
      } else if (results.length === 1) {
        setMatchedEmployee(results[0]);
        setSearchStep("confirmed");
      } else {
        setSearchError("Multiple employees match that name. Please contact your HR admin.");
      }
    } catch {
      setSearchError("Search failed. Please try again.");
    } finally {
      setSearching(false);
    }
  }

  function resetSearch() {
    setSearchStep("enter-firstname");
    setSearchFirstName("");
    setSearchLastName("");
    setMatchedEmployee(null);
    setSearchError("");
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    const name = employeeType === "existing" && matchedEmployee ? matchedEmployee.employeeName : form.name;
    try {
      const res = await fetch("/api/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          employeeCode: employeeType === "existing" && matchedEmployee ? matchedEmployee.employeeCode : "",
          email: form.email,
          password: form.password,
          role: form.role,
          dateOfJoining: form.dateOfJoining,
          designation: form.designation,
          department: form.department,
          bankAccount: form.bankAccount,
          ifscCode: form.ifscCode,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Signup failed.");
        return;
      }
      setRedirecting(true);
      if (data.user.role === "admin") {
        router.push("/admin");
      } else {
        router.push("/employee");
      }
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  const inputCls =
    "w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-lg text-sm text-[#121214] placeholder:text-slate-400 focus:outline-none focus:border-[#FF5800] focus:ring-2 focus:ring-[#FF5800]/25 transition-all";
  const labelCls = "block text-xs sm:text-sm font-semibold text-[#121214] mb-1";
  const btnCls =
    "w-full bg-[#FF5800] hover:bg-[#E04D00] active:scale-[0.99] disabled:opacity-60 text-white font-semibold py-2.5 sm:py-3 rounded-lg shadow-lg shadow-[#FF5800]/30 transition-all text-sm sm:text-base cursor-pointer";
  const showAccountForm = employeeType === "new" || (employeeType === "existing" && searchStep === "confirmed");

  return (
    <AuthSplitShell
      title="Create Account & Onboarding"
      subtitle="Sign your HR Offer Letter to receive login details, or link your existing employee profile"
      variant="signup"
      loadingOverlay={{
        active: redirecting,
        label: "Creating Your Workspace...",
        sublabel: "Syncing your Droxcare profile and payroll view",
      }}
      footer={
        <>
          Already have an account?{" "}
          <Link href="/login" className="text-[#FF5800] hover:text-[#D94A00] font-semibold hover:underline">
            Sign In
          </Link>
        </>
      }
    >
      <div className="space-y-4 animate-enter">
        {/* Step 1: Employee onboarding category */}
        <div>
          <label className={labelCls}>I am a</label>
          <select
            value={employeeType}
            onChange={(e) => {
              const nextVal = e.target.value as EmployeeType | "";
              setEmployeeType(nextVal);
              setSearchStep(nextVal === "existing" ? "enter-firstname" : "idle");
              setSearchError("");
              setMatchedEmployee(null);
              setSearchFirstName("");
              setSearchLastName("");
              setMatchedOffer(null);
              setOfferLookupError("");
              setOfferNoNeedMsg("");
              setOfferSignMsg("");
            }}
            className={inputCls}
          >
            <option value="">— Select —</option>
            <option value="offer-onboarding">New Employee (Sign Offer Letter &amp; Receive Login Email/Password)</option>
            <option value="existing">Existing Employee (Already working — Offer Letter not needed)</option>
            <option value="new">New Self-Registration (Without HR Offer Letter)</option>
          </select>
        </div>

        {/* Option 1: New Employee Offer Letter Onboarding Flow */}
        {employeeType === "offer-onboarding" && (
          <div className="space-y-4 animate-fade">
            {!matchedOffer && (
              <div className="space-y-3 p-4 bg-[#FFF4EE]/70 rounded-xl border border-[#FFAC80]/70">
                <p className="text-xs text-[#121214] font-medium">
                  Enter the email address where HR sent your Offer Letter (or your Offer Code like <span className="font-mono font-bold">DXC-OFR-...</span>). Sign your Offer Letter and click <strong>Done</strong> to receive your Portal Login Email &amp; Password via email.
                </p>
                <div>
                  <label className={labelCls}>Registered Email or Offer Code</label>
                  <input
                    type="text"
                    value={offerLookupQuery}
                    onChange={(e) => setOfferLookupQuery(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handleOfferLookup()}
                    placeholder="e.g. yourname@company.com or DXC-OFR-..."
                    className={inputCls}
                  />
                </div>
                <button
                  type="button"
                  disabled={lookingUpOffer}
                  onClick={handleOfferLookup}
                  className={btnCls}
                >
                  {lookingUpOffer ? "Finding Offer Letter..." : "Find My Offer Letter"}
                </button>
                {offerLookupError && (
                  <p className="text-xs text-rose-600 bg-rose-50 rounded-lg px-3 py-2 border border-rose-200">
                    {offerLookupError}
                  </p>
                )}
                {offerNoNeedMsg && (
                  <div className="text-xs text-emerald-800 bg-emerald-50 rounded-lg px-3 py-2.5 border border-emerald-200 space-y-2">
                    <p>{offerNoNeedMsg}</p>
                    <Link
                      href="/login"
                      className="inline-block px-3 py-1.5 rounded-lg bg-[#121214] text-white font-bold"
                    >
                      Go to Sign In &rarr;
                    </Link>
                  </div>
                )}
              </div>
            )}

            {matchedOffer && (
              <div className="space-y-4">
                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-[11px] font-bold uppercase text-[#B83D00]">
                        {matchedOffer.employmentType === "intern" ? "Internship Offer Letter" : "Official Offer Letter"}
                      </div>
                      <h3 className="text-base font-extrabold text-[#121214]">{matchedOffer.employeeName}</h3>
                      <p className="text-xs text-slate-600">
                        {matchedOffer.designation} ({matchedOffer.department}) &bull; Code: {matchedOffer.employeeCode || "—"}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setMatchedOffer(null);
                        setOfferLookupError("");
                        setOfferSignMsg("");
                      }}
                      className="text-xs font-semibold text-slate-500 hover:text-[#FF5800] underline"
                    >
                      Change
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs pt-1">
                    <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                      <span className="text-slate-400 block text-[10px] uppercase font-bold">DOJ</span>
                      <span className="font-bold text-[#121214]">{matchedOffer.dateOfJoining}</span>
                    </div>
                    <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                      <span className="text-slate-400 block text-[10px] uppercase font-bold">
                        {matchedOffer.employmentType === "intern" ? "Monthly Stipend" : "Monthly Gross"}
                      </span>
                      <span className="font-extrabold text-[#FF5800]">
                        ₹{Math.round(matchedOffer.stipend ?? matchedOffer.grossSalary).toLocaleString("en-IN")}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2 pt-1">
                    <a
                      href={`/api/offers/pdf?token=${encodeURIComponent(matchedOffer.signToken)}&download=1`}
                      className="px-3 py-1.5 rounded-lg bg-[#121214] hover:bg-[#FF5800] text-white text-xs font-bold transition-colors"
                    >
                      Download Offer Letter PDF
                    </a>
                    <Link
                      href={`/offer/${encodeURIComponent(matchedOffer.signToken)}`}
                      className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 text-xs font-semibold hover:bg-slate-100"
                    >
                      Full Offer View
                    </Link>
                  </div>
                </div>

                {matchedOffer.status === "signed" && matchedOffer.employeeSignedAt ? (
                  <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 space-y-3">
                    <div className="text-sm font-extrabold text-emerald-900">
                      ✓ Done! Offer Letter Signed &amp; Account Activated
                    </div>
                    <p className="text-xs text-emerald-800 leading-relaxed">
                      {offerSignMsg ||
                        `Signed by ${matchedOffer.employeeSignatureName}. Your Portal Login Email (${matchedOffer.employeeEmail}) and Password have been sent to your email address.`}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Link
                        href="/login"
                        className="px-4 py-2 rounded-lg bg-[#FF5800] hover:bg-[#E04D00] text-white text-xs font-bold"
                      >
                        Go to Login &rarr;
                      </Link>
                      <a
                        href={`/api/offers/pdf?token=${encodeURIComponent(matchedOffer.signToken)}&download=1`}
                        className="px-4 py-2 rounded-lg bg-white border border-emerald-300 text-emerald-800 text-xs font-bold"
                      >
                        Download Signed PDF
                      </a>
                    </div>
                  </div>
                ) : (
                  <form onSubmit={handleOfferSignSubmit} className="space-y-3.5 p-4 rounded-xl border border-slate-200 bg-white">
                    <div>
                      <label className={labelCls}>Full Legal Name (Candidate Signature)</label>
                      <input
                        type="text"
                        required
                        value={offerSignedName}
                        onChange={(e) => setOfferSignedName(e.target.value)}
                        placeholder="Enter your full name"
                        className={inputCls}
                      />
                    </div>

                    <SignaturePad
                      value={offerSignatureUrl}
                      onChange={setOfferSignatureUrl}
                      defaultTypedName={offerSignedName}
                      label="Draw, Type, or Upload Digital Signature"
                    />

                    <label className="flex items-start gap-2 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg p-3 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={offerApproved}
                        onChange={(e) => setOfferApproved(e.target.checked)}
                        className="mt-0.5 rounded text-[#FF5800] focus:ring-[#FF5800]"
                      />
                      <span>
                        I accept this Offer Letter and understand my Portal Login Email &amp; Password will be emailed upon pressing Done.
                      </span>
                    </label>

                    {offerLookupError && (
                      <p className="text-xs text-rose-600 bg-rose-50 rounded-lg px-3 py-2 border border-rose-200">
                        {offerLookupError}
                      </p>
                    )}

                    <button
                      type="submit"
                      disabled={signingOffer || !offerApproved || !offerSignatureUrl || !offerSignedName.trim()}
                      className={btnCls}
                    >
                      {signingOffer ? "Signing & Sending Credentials..." : "Approve, Sign & Done"}
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>
        )}

        {/* Option 2: Existing employee: search panel (Offer Letter not needed) */}
        {employeeType === "existing" && searchStep !== "confirmed" && (
          <div className="space-y-3.5 p-4 bg-[#F4F5F7] rounded-xl border border-orange-200 animate-fade">
            <p className="text-xs text-[#121214] font-medium">
              Already an existing employee? Search your name in attendance records to link your account (no Offer Letter needed).
            </p>
            <div>
              <label className={labelCls}>First Name</label>
              <input
                type="text"
                value={searchFirstName}
                onChange={(e) => setSearchFirstName(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && searchStep === "enter-firstname" && handleFirstNameSearch()}
                placeholder="e.g. Vishal"
                className={inputCls}
              />
            </div>
            {searchStep === "enter-lastname" && (
              <>
                <p className="text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2 border border-amber-200">
                  Multiple employees share that first name. Enter your last name to narrow it down.
                </p>
                <div>
                  <label className={labelCls}>Last Name</label>
                  <input
                    type="text"
                    value={searchLastName}
                    onChange={(e) => setSearchLastName(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handleLastNameSearch()}
                    placeholder="e.g. Sahu"
                    className={inputCls}
                  />
                </div>
              </>
            )}
            <button
              type="button"
              disabled={searching}
              onClick={searchStep === "enter-lastname" ? handleLastNameSearch : handleFirstNameSearch}
              className={btnCls}
            >
              {searching ? "Searching..." : searchStep === "enter-lastname" ? "Refine Search" : "Find My Record"}
            </button>
            {searchError && (
              <p className="text-xs text-rose-600 bg-rose-50 rounded-lg px-3 py-2 border border-rose-200">{searchError}</p>
            )}
          </div>
        )}

        {/* Existing employee: matched confirmation */}
        {employeeType === "existing" && searchStep === "confirmed" && matchedEmployee && (
          <div className="p-3.5 bg-emerald-50 rounded-xl border border-emerald-200 flex items-start justify-between gap-3 animate-fade">
            <div>
              <p className="text-[11px] text-emerald-600 font-bold uppercase tracking-wide mb-0.5">Employee matched</p>
              <p className="text-sm font-bold text-emerald-900">{matchedEmployee.employeeName}</p>
              <p className="text-xs text-emerald-700 mt-0.5">Code: {matchedEmployee.employeeCode}</p>
            </div>
            <button
              type="button"
              onClick={resetSearch}
              className="text-xs text-emerald-700 underline mt-0.5 flex-shrink-0 hover:text-emerald-900"
            >
              Not me
            </button>
          </div>
        )}

        {/* Account details form */}
        {showAccountForm && (
          <form onSubmit={handleSubmit} className="space-y-3.5 animate-enter">
            {employeeType === "new" && (
              <>
                <div>
                  <label className={labelCls}>Full Name</label>
                  <input type="text" name="name" required value={form.name} onChange={handleFormChange} placeholder="John Doe" className={inputCls} />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className={labelCls}>Date of Joining</label>
                    <input type="date" name="dateOfJoining" required value={form.dateOfJoining} onChange={handleFormChange} className={inputCls} />
                  </div>
                  <div>
                    <label className={labelCls}>Designation</label>
                    <input type="text" name="designation" required value={form.designation} onChange={handleFormChange} placeholder="Software Engineer" className={inputCls} />
                  </div>
                </div>
                <div>
                  <label className={labelCls}>Department</label>
                  <input type="text" name="department" required value={form.department} onChange={handleFormChange} placeholder="Engineering" className={inputCls} />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className={labelCls}>Bank Account No</label>
                    <input type="text" name="bankAccount" required value={form.bankAccount} onChange={handleFormChange} placeholder="1234567890" className={inputCls} />
                  </div>
                  <div>
                    <label className={labelCls}>IFSC Code</label>
                    <input type="text" name="ifscCode" required value={form.ifscCode} onChange={handleFormChange} placeholder="SBIN0001234" className={inputCls} />
                  </div>
                </div>
              </>
            )}

            <div>
              <label className={labelCls}>E-mail</label>
              <input type="email" name="email" required value={form.email} onChange={handleFormChange} placeholder="yourmail@gmail.com" className={inputCls} />
            </div>

            <div>
              <label className={labelCls}>Password</label>
              <div className="relative">
                <input
                  type={showPassword ? "text" : "password"}
                  name="password"
                  required
                  minLength={6}
                  value={form.password}
                  onChange={handleFormChange}
                  placeholder="••••••••"
                  className={`${inputCls} pr-10`}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#FF5800] transition-colors"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    {showPassword ? (
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M3 3l18 18" />
                    ) : (
                      <>
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                      </>
                    )}
                  </svg>
                </button>
              </div>
            </div>

            {error && (
              <div className="bg-rose-50 border border-rose-200 text-rose-600 text-xs sm:text-sm rounded-lg px-3.5 py-2.5 animate-fade">
                {error}
              </div>
            )}

            <button type="submit" disabled={loading} className={btnCls}>
              {loading ? "Creating account..." : "Create Account"}
            </button>
          </form>
        )}
      </div>
    </AuthSplitShell>
  );
}

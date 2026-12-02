"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import AuthSplitShell from "@/app/components/AuthSplitShell";

type EmployeeType = "new" | "existing";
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
      title="Create Account"
      subtitle="Link your attendance profile or register as a new employee"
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
        {/* Step 1: Employee type */}
        <div>
          <label className={labelCls}>I am a</label>
          <select
            value={employeeType}
            onChange={(e) => {
              setEmployeeType(e.target.value as EmployeeType | "");
              setSearchStep(e.target.value === "existing" ? "enter-firstname" : "idle");
              setSearchError("");
              setMatchedEmployee(null);
              setSearchFirstName("");
              setSearchLastName("");
            }}
            className={inputCls}
          >
            <option value="">— Select —</option>
            <option value="new">New Employee</option>
            <option value="existing">Existing Employee (in attendance records)</option>
          </select>
        </div>

        {/* Existing employee: search panel */}
        {employeeType === "existing" && searchStep !== "confirmed" && (
          <div className="space-y-3.5 p-4 bg-[#F4F5F7] rounded-xl border border-orange-200 animate-fade">
            <p className="text-xs text-[#121214] font-medium">
              Search your name in the uploaded attendance records to link your account.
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

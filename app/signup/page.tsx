import React, { Suspense } from "react";
import OnboardingPortal from "@/app/components/OnboardingPortal";

export default function SignupOnboardingPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#F8F9FA] flex items-center justify-center text-sm text-slate-500">
          Loading Onboarding Portal...
        </div>
      }
    >
      <OnboardingPortal />
    </Suspense>
  );
}

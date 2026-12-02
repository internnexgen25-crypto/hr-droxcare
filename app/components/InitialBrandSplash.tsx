"use client";

import React, { useEffect, useState } from "react";
import DroxcareLoader from "@/app/components/DroxcareLoader";

/**
 * Full-screen landing splash displayed when the application document first loads.
 * Lives in the root layout so Next.js client-side route transitions do not re-trigger it.
 */
export default function InitialBrandSplash() {
  const [stage, setStage] = useState<"active" | "fading" | "done">("active");

  useEffect(() => {
    const fadeTimer = setTimeout(() => setStage("fading"), 1350);
    const doneTimer = setTimeout(() => setStage("done"), 1850);
    return () => {
      clearTimeout(fadeTimer);
      clearTimeout(doneTimer);
    };
  }, []);

  if (stage === "done") return null;

  return (
    <DroxcareLoader
      overlay
      isLanding
      fadingOut={stage === "fading"}
      label="Initializing Droxcare Workspace"
      sublabel="People, Attendance & Payroll Portal"
    />
  );
}

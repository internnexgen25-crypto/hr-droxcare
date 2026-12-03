"use client";

import React, { useEffect, useState } from "react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

declare global {
  interface Window {
    __hrPwaInstallPrompt?: BeforeInstallPromptEvent | null;
    __hrPwaInstalled?: boolean;
  }
}

/**
 * Ensures /sw.js is registered and keeps `beforeinstallprompt` synced globally
 * so clicking Download & Install in Settings triggers immediate installation.
 */
export function PwaRegistrar() {
  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      window.__hrPwaInstallPrompt = e as BeforeInstallPromptEvent;
      window.dispatchEvent(new CustomEvent("hr-pwa-prompt-ready"));
    };

    const handleInstalled = () => {
      window.__hrPwaInstallPrompt = null;
      window.__hrPwaInstalled = true;
      window.dispatchEvent(new CustomEvent("hr-pwa-installed"));
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstall);
    window.addEventListener("appinstalled", handleInstalled);

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .register("/sw.js", { scope: "/" })
        .catch(() => {
          // Non-fatal if browser blocks SW in private mode
        });
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstall);
      window.removeEventListener("appinstalled", handleInstalled);
    };
  }, []);

  return null;
}

async function waitForInstallPrompt(timeoutMs = 2500): Promise<BeforeInstallPromptEvent | null> {
  if (typeof window === "undefined") return null;
  if (window.__hrPwaInstallPrompt) return window.__hrPwaInstallPrompt;

  if ("serviceWorker" in navigator) {
    try {
      await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((resolve) => setTimeout(resolve, 1200)),
      ]);
    } catch {
      // Ignore registration error here; check prompt below
    }
  }

  if (window.__hrPwaInstallPrompt) return window.__hrPwaInstallPrompt;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (evt: BeforeInstallPromptEvent | null) => {
      if (settled) return;
      settled = true;
      window.removeEventListener("hr-pwa-prompt-ready", onReady);
      clearTimeout(timer);
      resolve(evt);
    };
    const onReady = () => finish(window.__hrPwaInstallPrompt || null);
    const timer = setTimeout(() => finish(window.__hrPwaInstallPrompt || null), timeoutMs);
    window.addEventListener("hr-pwa-prompt-ready", onReady);
  });
}

export function InstallAppButton({ compact = false }: { compact?: boolean }) {
  const [canPrompt, setCanPrompt] = useState(false);
  const [isInstalled, setIsInstalled] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [installing, setInstalling] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const checkStandalone = () => {
      const standalone =
        window.matchMedia?.("(display-mode: standalone)").matches ||
        (window.navigator as { standalone?: boolean }).standalone === true ||
        window.__hrPwaInstalled === true;
      setIsInstalled(Boolean(standalone));
    };

    checkStandalone();
    if (window.__hrPwaInstallPrompt) {
      setCanPrompt(true);
    }

    const onReady = () => {
      setCanPrompt(true);
      setStatusMsg("");
    };
    const onInstalled = () => {
      setCanPrompt(false);
      setIsInstalled(true);
      setStatusMsg("App downloaded and installed!");
    };

    window.addEventListener("hr-pwa-prompt-ready", onReady);
    window.addEventListener("hr-pwa-installed", onInstalled);
    return () => {
      window.removeEventListener("hr-pwa-prompt-ready", onReady);
      window.removeEventListener("hr-pwa-installed", onInstalled);
    };
  }, []);

  const handleInstallClick = async () => {
    setStatusMsg("");
    setInstalling(true);

    try {
      const promptEvt = await waitForInstallPrompt(2500);
      if (promptEvt) {
        await promptEvt.prompt();
        const choice = await promptEvt.userChoice;
        if (choice.outcome === "accepted") {
          window.__hrPwaInstallPrompt = null;
          setCanPrompt(false);
          setIsInstalled(true);
          setStatusMsg("App downloaded and installed on your device.");
        } else {
          setStatusMsg("Installation was cancelled. Click again anytime to install.");
        }
        return;
      }

      if (!window.isSecureContext) {
        setStatusMsg("Direct install requires HTTPS (open https://hrdroxcare.vercel.app).");
        return;
      }

      const ua = navigator.userAgent || "";
      const isIos = /iPhone|iPad|iPod/i.test(ua);
      if (isIos && typeof navigator.share === "function") {
        try {
          await navigator.share({
            title: "Droxcare — HRIS Portal",
            text: "Install Droxcare HRIS Portal App",
            url: window.location.origin,
          });
          return;
        } catch {
          // User closed iOS Share sheet
        }
      }

      // Check if browser already installed the PWA on this profile
      const navWithRelated = navigator as Navigator & {
        getInstalledRelatedApps?: () => Promise<unknown[]>;
      };
      if (typeof navWithRelated.getInstalledRelatedApps === "function") {
        const apps = await navWithRelated.getInstalledRelatedApps().catch(() => []);
        if (Array.isArray(apps) && apps.length > 0) {
          setIsInstalled(true);
          return;
        }
      }

      setStatusMsg(
        isIos
          ? "Use Safari Share → Add to Home Screen to install on iPhone/iPad."
          : "App is already installed on this device or your current browser does not allow one-click PWA install (open in Chrome / Edge)."
      );
    } finally {
      setInstalling(false);
    }
  };

  if (isInstalled) {
    return (
      <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-bold">
        <span>✓ App Installed</span>
      </div>
    );
  }

  return (
    <div className={compact ? "space-y-1.5" : "space-y-2"}>
      <button
        type="button"
        onClick={handleInstallClick}
        disabled={installing}
        className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-[#121214] hover:bg-[#FF5800] text-white text-xs font-bold shadow-sm transition-colors disabled:opacity-60"
      >
        <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M12 3v12m0 0l-4-4m4 4l4-4"
          />
        </svg>
        <span>
          {installing
            ? "Installing..."
            : canPrompt
            ? "Download & Install App"
            : "Download App"}
        </span>
      </button>
      {statusMsg && <p className="text-[11px] text-slate-600 leading-snug">{statusMsg}</p>}
    </div>
  );
}

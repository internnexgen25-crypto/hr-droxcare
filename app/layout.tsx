import type { Metadata, Viewport } from "next";
import Script from "next/script";
import "./globals.css";
import InitialBrandSplash from "@/app/components/InitialBrandSplash";
import { PwaRegistrar } from "@/app/components/PwaInstallControl";

export const metadata: Metadata = {
  title: "Droxcare — HR Management Portal",
  description: "Droxcare Attendance, Leave, WFH, Resignation & Payroll Management",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "HRIS Portal",
  },
  icons: {
    icon: [
      { url: "/pwa-icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/pwa-icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: "/pwa-icon-192.png",
  },
};

export const viewport: Viewport = {
  themeColor: "#121214",
};

const PWA_EARLY_CAPTURE_SCRIPT = `
(function() {
  if (typeof window === "undefined") return;
  window.__hrPwaInstallPrompt = window.__hrPwaInstallPrompt || null;
  window.__hrPwaInstalled = false;
  window.addEventListener("beforeinstallprompt", function(e) {
    e.preventDefault();
    window.__hrPwaInstallPrompt = e;
    window.dispatchEvent(new CustomEvent("hr-pwa-prompt-ready"));
  });
  window.addEventListener("appinstalled", function() {
    window.__hrPwaInstallPrompt = null;
    window.__hrPwaInstalled = true;
    window.dispatchEvent(new CustomEvent("hr-pwa-installed"));
  });
})();
`;

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="bg-[#F8F9FA] text-[#424242] antialiased">
        <Script id="pwa-install-capture" strategy="beforeInteractive">
          {PWA_EARLY_CAPTURE_SCRIPT}
        </Script>
        <PwaRegistrar />
        <InitialBrandSplash />
        {children}
      </body>
    </html>
  );
}

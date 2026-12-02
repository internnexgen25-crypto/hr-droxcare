import type { Metadata } from "next";
import "./globals.css";
import InitialBrandSplash from "@/app/components/InitialBrandSplash";

export const metadata: Metadata = {
  title: "Droxcare — HR Management Portal",
  description: "Droxcare Attendance, Leave, WFH & Payroll Management",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="bg-[#F8F9FA] text-[#424242] antialiased">
        <InitialBrandSplash />
        {children}
      </body>
    </html>
  );
}

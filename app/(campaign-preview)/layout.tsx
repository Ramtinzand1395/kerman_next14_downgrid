import type { Metadata } from "next";
import localFont from "next/font/local";
import "@/app/globals.css";
import AuthProvider from "@/app/AuthProvider";
import { NavigationProvider } from "@/app/components/navigation/NavigationFeedback";

const vazir = localFont({ src: "../Vazir.woff2", display: "swap" });
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="fa-IR" dir="rtl" className={vazir.className}>
    <body><AuthProvider><NavigationProvider>{children}</NavigationProvider></AuthProvider></body>
  </html>;
}

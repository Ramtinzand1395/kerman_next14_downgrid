import type { ReactNode } from "react";
import Sidebar from "./Sidebar";
import { PROFILE_STEPS, type ProfileSection } from "@/lib/profileRoutes";

export default function ProfilePanel({ section, children }: { section: ProfileSection; children: ReactNode }) {
  return (
    <div className="container mx-auto px-3 py-6 md:px-6 md:py-8">
      <div dir="rtl" className="grid min-w-0 grid-cols-1 gap-5 md:gap-6 lg:grid-cols-[240px_minmax(0,1fr)] lg:items-start">
        <Sidebar activeStep={PROFILE_STEPS[section]} />
        <section id="profile-section" className="min-h-[520px] min-w-0 scroll-mt-24 rounded-2xl border border-slate-200/80 bg-gradient-to-b from-white to-slate-50 p-3 shadow-sm md:p-5 lg:col-start-2 lg:row-start-1">
          {children}
        </section>
      </div>
    </div>
  );
}

import type { Metadata } from "next";
import MyAccounts from "./MyAccounts";
import ProfilePanel from "./ProfilePanel";
import ProfileContent from "./ProfileContent";
import { PROFILE_STEPS, type ProfileSection } from "@/lib/profileRoutes";

export const metadata: Metadata = {
  alternates: { canonical: "/my-profile" },
  robots: { index: false, follow: false },
};

type SearchParams = Record<string, string | string[] | undefined>;

export default function MyProfile({ searchParams }: { searchParams?: SearchParams }) {
  const step = Number(searchParams?.step ?? PROFILE_STEPS.profile);
  const section = (Object.keys(PROFILE_STEPS) as ProfileSection[]).find((key) => PROFILE_STEPS[key] === step) ?? "profile";
  const fulfillment = searchParams?.fulfillment;
  const initialFulfillment = fulfillment === "courier" || fulfillment === "in_store" ? fulfillment : null;
  return (
    <ProfilePanel section={section}>
      {section === "accounts" ? <MyAccounts /> : <ProfileContent section={section} initialFulfillment={initialFulfillment} />}
    </ProfilePanel>
  );
}

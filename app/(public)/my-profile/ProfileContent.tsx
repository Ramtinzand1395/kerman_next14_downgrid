"use client";

import type { ProfileSection } from "@/lib/profileRoutes";
import dynamic from "next/dynamic";
import { PageLoading } from "@/app/components/loading/LoadingSystem";

const loading = () => <PageLoading />;
const Profile = dynamic(() => import("./Profile"), { loading });
const Favorites = dynamic(() => import("./Favorites"), { loading });
const MyAddresses = dynamic(() => import("./MyAddresses"), { loading });
const MyComments = dynamic(() => import("./MyComments"), { loading });
const GameOrderSelector = dynamic(() => import("./GameOrderSelector"), { loading });
const MyWallet = dynamic(() => import("./MyWallet"), { loading });
const MyLoyalty = dynamic(() => import("./MyLoyalty"), { loading });
const SpinWheel = dynamic(() => import("./SpinWheel"), { loading });
const ConversationCenter = dynamic(
  () => import("@/app/components/notifications/ConversationCenter"),
  { loading },
);

export default function ProfileContent({
  section,
  initialFulfillment,
}: {
  section: ProfileSection;
  initialFulfillment: "courier" | "in_store" | null;
}) {
  switch (section) {
    case "profile": return <Profile />;
    case "favorites": return <Favorites />;
    case "addresses": return <MyAddresses />;
    case "comments": return <MyComments />;
    case "appointments": return <GameOrderSelector initialFulfillment={initialFulfillment} />;
    case "wallet": return <MyWallet />;
    case "loyalty": return <MyLoyalty />;
    case "spin": return <SpinWheel />;
    case "conversations": return <ConversationCenter />;
    default: return null;
  }
}

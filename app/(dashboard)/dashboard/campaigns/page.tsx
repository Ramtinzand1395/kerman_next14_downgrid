import { getServerSession } from "next-auth";
import { notFound } from "next/navigation";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import CampaignManager from "./CampaignManager";

export const dynamic = "force-dynamic";

export default async function Page() {
  const session = await getServerSession(authOptions);
  if (session?.user?.role !== "superadmin") notFound();
  return <CampaignManager />;
}

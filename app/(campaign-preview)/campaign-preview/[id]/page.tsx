import { getServerSession } from "next-auth";
import { notFound } from "next/navigation";
import { z } from "zod";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import dbConnect from "@/lib/mongodb";
import { getAdminCampaign } from "@/lib/campaigns/storefront";
import CampaignProvider from "@/app/components/campaigns/CampaignProvider";
import { CampaignTimerSlot, CampaignTopBar } from "@/app/components/campaigns/CampaignSurfaces";
import CampaignLanding, { CampaignArchive } from "@/app/components/campaigns/CampaignLanding";
import { objectId, phases, type CampaignRecord } from "@/validations/storefront-campaign";
import Navbar from "@/app/(public)/(navbar)/Navbar";
import Home from "@/app/(public)/page";
import Footer from "@/app/(public)/Footer";
import PromotionModalHost from "@/app/(public)/components/PromotionModalHost";

export const dynamic = "force-dynamic";
const options = z.object({ view: z.enum(["home", "landing"]), phase: z.enum(phases) });

export default async function Preview({ params, searchParams }: {
  params: { id: string }; searchParams: Record<string, unknown>;
}) {
  const session = await getServerSession(authOptions);
  if (session?.user?.role !== "superadmin" || !objectId.safeParse(params.id).success) notFound();
  const parsed = options.safeParse(searchParams);
  if (!parsed.success) notFound();
  await dbConnect();
  const saved = await getAdminCampaign(params.id);
  if (!saved) notFound();
  const day = 86_400_000;
  const start = saved.startsAt ? Date.parse(saved.startsAt) : Date.now() + 2 * day;
  const end = saved.endsAt ? Date.parse(saved.endsAt) : start + 7 * day;
  const advert = saved.advertAt ? Date.parse(saved.advertAt) : start - 2 * day;
  const { phase, view } = parsed.data;
  const now = phase === "before" ? start - Math.min(day, Math.max(1, start - advert)) : phase === "active" ? start : end;
  const iso = (time: number) => new Date(time).toISOString();
  const { audit: _audit, revision: _revision, ...record } = saved;
  const campaign: CampaignRecord = {
    ...record, state: "published", startsAt: iso(start), endsAt: iso(end),
    advertAt: iso(phase === "before" ? Math.min(advert, now) : advert),
  };
  return <CampaignProvider preview initial={{ serverNow: now, campaigns: [campaign], nextAt: null }}>
    <CampaignTopBar />
    <CampaignTimerSlot slot="above-header" />
    <Navbar />
    <CampaignTimerSlot slot="below-header" />
    <PromotionModalHost previewPath={view === "home" ? "/" : "/campaigns/" + campaign.slug} />
    <main>
      {view === "home" ? <Home /> : phase === "ended" ? <CampaignArchive campaign={campaign} preview /> :
        <CampaignLanding campaign={campaign} preview />}
    </main>
    <Footer />
  </CampaignProvider>;
}

import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { findLanding } from "@/lib/campaigns/storefront";
import { campaignStatus } from "@/lib/campaigns/policy";
import { slugSchema } from "@/validations/storefront-campaign";
import CampaignLanding, { CampaignArchive } from "@/app/components/campaigns/CampaignLanding";

export const dynamic = "force-dynamic";
type Props = { params: { slug: string } };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const item = await findLanding(params.slug);
  if (!item) return { robots: { index: false, follow: false } };
  const page = item.landing;
  const title = page.title || item.name;
  const url = page.canonical || "/campaigns/" + item.slug;
  return {
    title, description: page.description, alternates: { canonical: url },
    robots: { index: page.index, follow: page.index },
    openGraph: { title, description: page.description, url, images: page.ogImage ? [page.ogImage.url] : undefined },
  };
}

export default async function Page({ params }: Props) {
  if (!slugSchema.safeParse(params.slug).success) notFound();
  const item = await findLanding(params.slug);
  if (!item || (!item.mobile && !item.desktop)) notFound();
  if (campaignStatus(item, Date.now()) === "ended") {
    if (item.landing.archive === "redirect" && item.landing.redirect &&
      item.landing.redirect !== "/campaigns/" + item.slug) redirect(item.landing.redirect);
    return <CampaignArchive campaign={item} preview />;
  }
  return <CampaignLanding campaign={item} />;
}

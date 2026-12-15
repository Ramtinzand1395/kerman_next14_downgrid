"use client";

import { useEffect, useRef } from "react";
import { rememberStorefrontCampaign } from "@/lib/analytics/campaign-attribution";
import { trackEvent } from "@/lib/analytics/browser";
import { useCampaignClock } from "./CampaignProvider";

export type PromotionIdentity = {
  id: string;
  name: string;
  banner?: string;
  position: string;
};

const observed = new Set<string>();

export function campaignEvent(
  event: "view_promotion" | "select_promotion" | "campaign_landing_view" | "campaign_cta_click",
  identity: PromotionIdentity, preview: boolean, dedupe = true,
) {
  if (preview) return;
  const key = [window.location.pathname, event, identity.id, identity.banner, identity.position].join("|");
  if (dedupe && observed.has(key)) return;
  if (dedupe) observed.add(key);
  if (event !== "view_promotion") rememberStorefrontCampaign(identity.id);
  const url = new URL(window.location.href);
  const tags = Object.fromEntries([...url.searchParams].filter(([key]) =>
    ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "utm_id"].includes(key),
  ).map(([key, value]) => [key, value.slice(0, 100)]));
  let referrer = "";
  try { referrer = new URL(document.referrer).hostname; } catch { /* Direct visit. */ }
  trackEvent(event, {
    campaign_id: identity.id,
    storefront_campaign_id: identity.id,
    campaign_name: identity.name,
    promotion_id: identity.banner ?? identity.id,
    promotion_name: identity.name,
    creative_slot: identity.position,
    banner_id: identity.banner,
    banner_position: identity.position,
    traffic_source: tags.utm_source || referrer || "direct",
    ...tags,
    ...(event === "view_promotion" || event === "select_promotion" ? { items: [{
      item_id: identity.banner ?? identity.id, item_name: identity.name.slice(0, 100),
    }] } : {}),
  });
}

export function CampaignImpression({ identity, landing = false }: { identity: PromotionIdentity; landing?: boolean }) {
  const clock = useCampaignClock();
  const preview = clock?.preview ?? false;
  const target = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (preview || !target.current || !("IntersectionObserver" in window)) return;
    const node = target.current;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      campaignEvent(landing ? "campaign_landing_view" : "view_promotion", identity, preview);
      observer.disconnect();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [identity, landing, preview]);
  return <span ref={target} aria-hidden="true" className="pointer-events-none absolute start-1 top-1 h-px w-px" />;
}

export function CampaignLink({ href, identity, promotion, children, className }: {
  href: string; identity: PromotionIdentity; promotion?: boolean;
  children: React.ReactNode; className?: string;
}) {
  const preview = useCampaignClock()?.preview ?? false;
  return <a href={href} className={className} onClick={(event) => {
    if (preview) { event.preventDefault(); return; }
    campaignEvent(promotion ? "select_promotion" : "campaign_cta_click", identity, preview, false);
  }}>{children}</a>;
}

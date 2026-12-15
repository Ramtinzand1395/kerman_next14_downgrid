"use client";

import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { useCampaignClock } from "@/app/components/campaigns/CampaignProvider";
import { campaignHref } from "@/app/components/campaigns/CampaignSurfaces";
import { campaignStatus, eligibleCampaigns } from "@/lib/campaigns/policy";
import type { PromotionOffer } from "@/lib/promotions/policy";
import { createPromotionDisplayTracker } from "@/lib/promotions/session-display";

const PromotionDialog = dynamic(() => import("./PromotionDialog"), { ssr: false });

const campaignViews = new Map<string, number>();
const markFirstDisplay = createPromotionDisplayTracker(() => window.sessionStorage);

export default function PromotionModalHost({ previewPath }: { previewPath?: string } = {}) {
  const actualPath = usePathname();
  const pathname = previewPath ?? actualPath;
  const blocked = /^\/(auth|checkout|payment)(\/|$)/.test(pathname)
    || /^\/my-profile\/game-orders\/[^/]+\/checkout\/?$/.test(pathname);
  const clock = useCampaignClock();
  const [device, setDevice] = useState<"mobile" | "desktop">("desktop");
  const [campaignOffer, setCampaignOffer] = useState<PromotionOffer | null>(null);
  const campaign = clock && !blocked && eligibleCampaigns(clock.snapshot, clock.now, device).find((item) =>
    campaignStatus(item, clock.now) === "active" && item.popup.enabled && item.popup[device] &&
    (!item.popup.paths.length || item.popup.paths.includes(pathname)),
  );
  const preview = clock?.preview ?? false;
  const shown = useRef<string | null>(null);
  const [offer, setOffer] = useState<PromotionOffer | null>(null);
  const close = useCallback(() => setOffer(null), []);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 768px)");
    const update = () => setDevice(media.matches ? "desktop" : "mobile");
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    setCampaignOffer(null);
    if (!campaign) return;
    const { popup } = campaign;
    const key = "storefront-campaign-popup:" + campaign.id;
    const reveal = () => {
      let views = campaignViews.get(key) ?? 0;
      if (!preview) {
        try { views = Math.max(views, Number(sessionStorage.getItem(key)) || 0); } catch { /* Storage may be disabled. */ }
        if (views >= popup.views) return;
        campaignViews.set(key, views + 1);
        try { sessionStorage.setItem(key, String(views + 1)); } catch { /* Use the in-memory count. */ }
      }
      setCampaignOffer({
        id: key, title: popup.title, body: popup.body, image: popup.image ?? undefined,
        ctaHref: popup.href || campaignHref(campaign), ctaLabel: popup.button || "مشاهده پیشنهاد",
        campaign: { id: campaign.id, name: campaign.name, position: "popup" },
        expiresAt: campaign.endsAt, dismissLabel: "بستن", code: "", discountLabel: "", conditions: [],
      });
    };
    const timeout = window.setTimeout(reveal, preview ? 0 : popup.delayMs);
    return () => window.clearTimeout(timeout);
  }, [campaign, pathname, preview]);

  useEffect(() => {
    shown.current = null;
    setOffer(null);
    if (blocked || campaign || preview) return;
    const controller = new AbortController();
    let disposed = false;
    let requestNumber = 0;
    async function refresh() {
      const request = ++requestNumber;
      try {
        const response = await fetch("/api/promotions", { cache: "no-store", signal: controller.signal });
        const data = response.ok ? await response.json() : { promotion: null };
        const promotion: PromotionOffer | null = data.promotion ?? null;
        if (disposed || request !== requestNumber) return;
        if (!promotion || (promotion.expiresAt && Date.parse(promotion.expiresAt) <= Date.now())) {
          setOffer(null); return;
        }
        if (shown.current === promotion.id) {
          setOffer((current) => current?.id === promotion.id ? promotion : null); return;
        }
        if (!markFirstDisplay(promotion.id)) {
          setOffer(null);
          return;
        }
        shown.current = promotion.id;
        setOffer(promotion);
      } catch { if (!disposed && request === requestNumber) setOffer(null); }
    }
    const delay = window.setTimeout(() => { void refresh(); }, 800);
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) void refresh(); };
    window.addEventListener("pageshow", onPageShow);
    return () => {
      disposed = true; controller.abort(); window.clearTimeout(delay);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [blocked, campaign, preview]);

  useEffect(() => {
    if (!offer?.expiresAt) return;
    const remaining = Date.parse(offer.expiresAt) - Date.now();
    if (remaining <= 0) { close(); return; }
    const timeout = window.setTimeout(close, Math.min(remaining, 2147483647));
    return () => window.clearTimeout(timeout);
  }, [offer, close]);

  if (campaign) return campaignOffer?.campaign?.id === campaign.id
    ? <PromotionDialog key={campaign.id} offer={campaignOffer} onClose={() => setCampaignOffer(null)} preview={preview} />
    : null;
  return offer && !blocked && !preview ? <PromotionDialog offer={offer} onClose={close} /> : null;
}

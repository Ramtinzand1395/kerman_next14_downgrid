"use client";

import dynamic from "next/dynamic";
import { useSession } from "next-auth/react";
import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { useCampaignClock } from "@/app/components/campaigns/CampaignProvider";
import { campaignHref } from "@/app/components/campaigns/CampaignSurfaces";
import { campaignStatus, eligibleCampaigns } from "@/lib/campaigns/policy";
import type { PromotionOffer } from "@/lib/promotions/policy";
import { pageOf } from "@/lib/promotions/policy";
import PromotionSurface from "./PromotionSurface";
import { createPromotionDisplayTracker } from "@/lib/promotions/session-display";

const PromotionDialog = dynamic(() => import("./PromotionDialog"), { ssr: false });

const campaignViews = new Map<string, number>();
const markFirstDisplay = createPromotionDisplayTracker(() => window.sessionStorage);

export default function PromotionModalHost({ previewPath }: { previewPath?: string } = {}) {
  const actualPath = usePathname();
  const pathname = previewPath ?? actualPath;
  const { data: session, status } = useSession();
  const step = Number(useSearchParams().get("step"));
  const page = pageOf(pathname, step);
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


  if (campaign) return campaignOffer?.campaign?.id === campaign.id
    ? <PromotionDialog key={campaign.id} offer={campaignOffer} onClose={() => setCampaignOffer(null)} preview={preview} />
    : null;
  if (status === "loading" || preview || /^\/(auth|payment)/.test(pathname)) return null;
  const account = session?.user?.id ?? "guest";
  return <PageMessage key={pathname + page + step + account} path={pathname} step={step} page={page} device={device} account={account} />;
}

const seenByAccount = new Map<string, Set<string>>();

function send(offer: PromotionOffer, action: string) {
  return fetch("/api/promotions", {
    method: "POST", keepalive: true, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ticket: offer.ticket, action }),
  }).then(response => response.ok).catch(() => false);
}

function PageMessage({ path, step, page, device, account }: { path: string; step: number; page: string; device: string; account: string }) {
  const [offer, setOffer] = useState<PromotionOffer | null>(null);
  const active = useRef<PromotionOffer | null>(null);
  const pending = useRef<Promise<boolean> | null>(null);
  const viewed = useCallback(() => {
    if (!offer || pending.current || document.hidden) return;
    pending.current = send(offer, "view");
  }, [offer]);

  function finish(action: string) {
    if (!offer) return;
    viewed();
    void pending.current?.then(ok => { if (ok) return send(offer, action); });
    active.current = null;
    setOffer(null);
  }

  useEffect(() => {
    const seen = seenByAccount.get(account) ?? new Set<string>();
    seenByAccount.set(account, seen);
    const controller = new AbortController();
    let timer: number;
    let version = 0;
    async function refresh() {
      if (document.hidden) return;
      const request = ++version;
      window.clearTimeout(timer);
      const skip = Array.from(seen).filter(id => id !== active.current?.id).slice(-100);
      while (!controller.signal.aborted && request === version) {
        try {
          const params = new URLSearchParams({ path, step: String(Number.isInteger(step) && step > 0 && step <= 999 ? step : 0), page, device, skip: skip.join(",") });
          const response = await fetch("/api/promotions?" + params, { cache: "no-store", signal: controller.signal });
          const { promotion, retry }: { promotion: PromotionOffer | null; retry: number } = await response.json();
          if (controller.signal.aborted || request !== version) return;
          const schedule = (ms: number) => { timer = window.setTimeout(refresh, Math.max(1000, ms)); };
          if (!promotion) {
            active.current = null;
            setOffer(null);
            schedule(retry || 120000);
            return;
          }
          const remaining = promotion.expiresAt ? Date.parse(promotion.expiresAt) - Date.now() : Infinity;
          if (remaining <= 0) return;
          if (active.current?.id !== promotion.id) {
            if (!promotion.repeatMinutes && (seen.has(promotion.id) || !markFirstDisplay(account + ":" + promotion.id))) {
              if (skip.length >= 100) return;
              seen.add(promotion.id);
              skip.push(promotion.id);
              continue;
            }
            if (!promotion.repeatMinutes) seen.add(promotion.id);
            pending.current = null;
          }
          if (!pending.current) {
            active.current = promotion;
            setOffer(promotion);
          }
          schedule(Math.min(retry || 120000, remaining));
          return;
        } catch { return; }
      }
    }
    timer = window.setTimeout(refresh, 800);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("pageshow", refresh);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("pageshow", refresh);
    };
  }, [page, device, account, path, step]);

  useEffect(() => {
    if (!offer?.expiresAt) return;
    const remaining = Date.parse(offer.expiresAt) - Date.now();
    if (remaining > 2147483647) return;
    const timeout = window.setTimeout(() => {
      active.current = null;
      setOffer(null);
    }, remaining);
    return () => window.clearTimeout(timeout);
  }, [offer]);

  if (!offer) return null;
  return <PromotionSurface offer={offer} view={viewed} close={() => finish("close")} click={() => finish("click")} />;
}

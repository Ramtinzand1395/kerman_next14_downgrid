"use client";

import Image, { getImageProps } from "next/image";
import { Gift, Megaphone, Sparkles } from "lucide-react";
import { Fragment, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import {
  eligibleCampaigns, selectBanners, countdownTarget, campaignStatus, type DisplayCampaign,
} from "@/lib/campaigns/policy";
import type { CampaignBanner } from "@/validations/storefront-campaign";
import { useCampaignClock } from "./CampaignProvider";
import { CampaignImpression, CampaignLink } from "./analytics";

const number = new Intl.NumberFormat("fa-IR", { minimumIntegerDigits: 2, useGrouping: false });
const icons = { gift: Gift, megaphone: Megaphone, sparkles: Sparkles, none: null };
const units = [
  ["days", "روز", 86400], ["hours", "ساعت", 3600], ["minutes", "دقیقه", 60], ["seconds", "ثانیه", 1],
] as const;

export const campaignHref = (campaign: DisplayCampaign) =>
  campaign.href || (campaign.landing.enabled ? "/campaigns/" + campaign.slug : "");

function Responsive({ mobile, desktop, same }: {
  mobile: ReactNode; desktop: ReactNode; same: boolean;
}) {
  if (same) return <>{desktop}</>;
  return <>{mobile && <div className="md:hidden">{mobile}</div>}
    {desktop && <div className="hidden md:block">{desktop}</div>}</>;
}

function assetUrl(url: string) {
  return url.replace("/image/upload/", "/image/upload/f_auto,q_auto/");
}

export function CampaignBannerImage({ banner, priority = false, fill = false }: {
  banner: CampaignBanner; priority?: boolean; fill?: boolean;
}) {
  const image = banner.desktop ?? banner.mobile;
  if (!image) return null;
  const dimensions = fill ? { fill: true } : { width: image.width, height: image.height };
  const shared = { alt: banner.alt || banner.title, sizes: "(max-width: 768px) 100vw, 1320px", priority };
  if (!banner.desktop || !banner.mobile || banner.desktop.url === banner.mobile.url) {
    return <Image {...shared} {...dimensions} alt={shared.alt} src={assetUrl(image.url)} className={fill ? "object-cover" : "h-auto w-full"} />;
  }
  const { props: mobile } = getImageProps({ ...shared, src: assetUrl(banner.mobile.url), width: banner.mobile.width, height: banner.mobile.height });
  const { props: desktop } = getImageProps({ ...shared, src: assetUrl(image.url), width: image.width, height: image.height });
  return (
    <picture>
      <source media="(max-width: 767px)" srcSet={mobile.srcSet} sizes={mobile.sizes} width={mobile.width} height={mobile.height} />
      {/* getImageProps applies the Next.js optimizer to both responsive sources. */}
      {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text */}
      <img {...desktop} alt={desktop.alt} className={fill ? "absolute inset-0 h-full w-full object-cover" : "h-auto w-full"} />
    </picture>
  );
}

export function CampaignBannerCard({ campaign, banner }: { campaign: DisplayCampaign; banner: CampaignBanner }) {
  const identity = { id: campaign.id, name: campaign.name, banner: banner.id, position: banner.slot };
  const href = banner.href || campaignHref(campaign);
  const caption = (banner.description || banner.textColor || banner.mobileBackground) && banner.title;
  const hasPanel = banner.description || caption || (banner.mobileBackground && banner.button && href);
  const cta = banner.button && href && <span
    className={`${hasPanel ? "" : "absolute bottom-3 start-3 "}rounded-lg bg-white px-4 py-2 text-sm font-bold text-slate-950`}
    style={{ backgroundColor: banner.ctaBackground, color: banner.ctaTextColor }}>{banner.button}</span>;
  const content = <><CampaignBannerImage banner={banner} />
    {hasPanel ?
      <div className={`grid min-w-0 justify-items-start gap-2 bg-[var(--banner-panel)] p-3 md:absolute md:bottom-3 md:start-3 md:bg-transparent md:p-0 ${banner.description ? "md:max-w-[min(17rem,30%)]" : ""}`}
        style={{ "--banner-panel": banner.mobileBackground ?? campaign.colors.background, color: banner.textColor ?? campaign.colors.text } as CSSProperties}>
        {caption && <span className={banner.textColor || banner.description ? "text-sm font-bold" : "text-sm font-bold md:hidden"}>{caption}</span>}
        {banner.description && <p className="max-w-full whitespace-pre-line [overflow-wrap:anywhere] text-sm leading-6">{banner.description}</p>}
        {cta}
      </div> : cta}
  </>;
  return <figure className="relative my-3 overflow-hidden rounded-2xl">
    <CampaignImpression identity={identity} />
    {href ? <CampaignLink href={href} identity={identity} promotion className="block">{content}</CampaignLink> : content}
  </figure>;
}

export function CampaignBannerSlot({ slot, category, children }: {
  slot: CampaignBanner["slot"]; category?: string; children?: ReactNode;
}) {
  const clock = useCampaignClock();
  if (!clock) return <>{children}</>;
  const mobile = selectBanners(eligibleCampaigns(clock.snapshot, clock.now, "mobile").filter((item) => slot !== "landing" || item.slug === category), slot, clock.now, category);
  const desktop = slot === "mobile" ? null : selectBanners(eligibleCampaigns(clock.snapshot, clock.now, "desktop").filter((item) => slot !== "landing" || item.slug === category), slot, clock.now, category);
  const render = (choice: typeof mobile) => {
    if (!choice) return children;
    if (choice.mode === "hide") return null;
    return <>{choice.mode === "replace" ? null : children}
      {choice.banners.map((banner) => <CampaignBannerCard key={banner.id} banner={banner} campaign={choice.campaign} />)}
    </>;
  };
  if (!mobile && !desktop) return <>{children}</>;
  return <Responsive same={mobile?.campaign.id === desktop?.campaign.id} mobile={render(mobile)} desktop={render(desktop)} />;
}

export function CampaignCountdown({ campaign, inline = false }: { campaign: DisplayCampaign; inline?: boolean }) {
  const clock = useCampaignClock();
  const target = clock && countdownTarget(campaign, clock.now);
  const [tick, setTick] = useState<number | null>(null);
  useEffect(() => {
    if (!clock || !target || clock.preview) return;
    const interval = setInterval(() => setTick(clock.readNow()), 1000);
    return () => clearInterval(interval);
  }, [clock, target]);
  if (!clock || !target) return null;
  let remaining = Math.max(0, Math.ceil((target - Math.max(tick ?? clock.now, clock.now)) / 1000));
  const digits = units.filter(([key]) => campaign.timer.units.includes(key)).map(([key, label, size]) => {
    const value = Math.floor(remaining / size);
    remaining %= size;
    return <span key={key} className="inline-flex items-baseline gap-1">
      <b className="min-w-[2ch] text-center tabular-nums" style={{ color: inline ? undefined : campaign.timer.numberColor }}>{number.format(value)}</b>
      <span className="text-xs">{label}</span>
    </span>;
  });
  const timer = <span className="inline-flex flex-wrap gap-2 whitespace-nowrap">{digits}</span>;
  if (inline) return timer;
  const href = campaign.timer.href || campaignHref(campaign);
  return (
    <div className="flex min-h-12 flex-wrap items-center justify-center gap-x-4 gap-y-2 px-4 py-3 text-center text-sm font-bold"
      style={{ backgroundColor: campaign.timer.background, color: campaign.timer.textColor }}>
      <span>{campaignStatus(campaign, clock.now) === "before" ? campaign.timer.beforeText : campaign.timer.activeText}</span>
      {timer}
      {href && campaign.timer.button && <CampaignLink href={href} identity={{ id: campaign.id, name: campaign.name, position: campaign.timer.slot }} className="rounded-lg border px-3 py-1">{campaign.timer.button}</CampaignLink>}
    </div>
  );
}

export function CampaignTimerSlot({ slot, campaignId }: { slot: DisplayCampaign["timer"]["slot"]; campaignId?: string }) {
  const clock = useCampaignClock();
  if (!clock) return null;
  const choose = (device: "mobile" | "desktop") => eligibleCampaigns(clock.snapshot, clock.now, device)
    .find((campaign) => (!campaignId || campaign.id === campaignId) &&
      campaign.timer.slot === slot && campaign.timer[device] && countdownTarget(campaign, clock.now));
  const mobile = choose("mobile");
  const desktop = choose("desktop");
  return <Responsive same={mobile?.id === desktop?.id} mobile={mobile && <CampaignCountdown campaign={mobile} />} desktop={desktop && <CampaignCountdown campaign={desktop} />} />;
}

function TopBar({ campaign, device }: { campaign: DisplayCampaign; device?: "mobile" | "desktop" }) {
  const [closed, setClosed] = useState(false);
  const { topBar } = campaign;
  const Icon = icons[topBar.icon];
  const href = topBar.href || campaignHref(campaign);
  if (closed) return null;
  const text = <span className={topBar.animated ? "motion-safe:animate-pulse" : undefined}>{topBar.text}</span>;
  const timer = topBar.timer && (device ? campaign.timer[device] : campaign.timer.mobile && campaign.timer.desktop);
  return <aside className="flex min-h-10 flex-wrap items-center justify-center gap-2 px-4 py-1 text-center text-sm font-bold"
    style={{ backgroundColor: topBar.background, color: topBar.foreground }}>
    {Icon && <Icon size={16} aria-hidden="true" />}
    {href ? <CampaignLink href={href} identity={{ id: campaign.id, name: campaign.name, position: "top-bar" }}>{text}</CampaignLink> : text}
    {timer && <CampaignCountdown campaign={campaign} inline />}
    {topBar.dismissible && <button type="button" className="px-2 py-1" aria-label="بستن نوار تبلیغاتی" onClick={() => setClosed(true)}>×</button>}
  </aside>;
}

export function CampaignTopBar({ children }: { children?: ReactNode }) {
  const clock = useCampaignClock();
  if (!clock) return <>{children}</>;
  const choose = (device: "mobile" | "desktop") => eligibleCampaigns(clock.snapshot, clock.now, device)
    .find((campaign) => campaign.topBar.enabled && campaign.topBar[device] &&
      (campaignStatus(campaign, clock.now) === "before" ? campaign.topBar.before : campaign.topBar.active));
  const mobile = choose("mobile");
  const desktop = choose("desktop");
  const same = mobile?.id === desktop?.id && (!mobile?.topBar.timer || mobile.timer.mobile === mobile.timer.desktop);
  return <Responsive same={same} mobile={mobile ? <TopBar key={mobile.id} campaign={mobile} device="mobile" /> : children}
    desktop={desktop ? <TopBar key={desktop.id} campaign={desktop} device="desktop" /> : children} />;
}

export function CampaignLandingGate({ campaign, children, archive }: {
  campaign: DisplayCampaign; children: ReactNode; archive: ReactNode;
}) {
  const clock = useCampaignClock();
  if (!clock) return null;
  if (clock.now >= Date.parse(campaign.endsAt ?? "")) return <>{archive}</>;
  const snapshot = clock.snapshot.confirmedAt === null ? { ...clock.snapshot, campaigns: [campaign] } : clock.snapshot;
  const latest = clock.preview ? snapshot.campaigns.find(({ id }) => id === campaign.id)
    : eligibleCampaigns(snapshot, clock.now, "mobile").find(({ id }) => id === campaign.id)
      ?? eligibleCampaigns(snapshot, clock.now, "desktop").find(({ id }) => id === campaign.id);
  if (!latest || !latest.landing.enabled) return null;
  const classes = latest.mobile && latest.desktop ? undefined : latest.mobile ? "md:hidden" : "hidden md:block";
  return <Fragment key={campaign.id}><div className={classes}>{children}</div></Fragment>;
}

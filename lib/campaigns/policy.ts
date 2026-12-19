import type { CampaignBanner, CampaignRecord, CampaignInput } from "@/validations/storefront-campaign";

export type DisplayCampaign = Omit<CampaignRecord, "description" | "landing"> & {
  landing: Pick<CampaignRecord["landing"], "enabled">;
};
export type CampaignSnapshot = {
  serverNow: number;
  campaigns: DisplayCampaign[];
  nextAt: number | null;
  confirmedAt?: number | null;
};
export const SNAPSHOT_MAX_AGE = 5 * 60_000;
export const SNAPSHOT_POLL_INTERVAL = 60_000;

export function mergeSnapshot(previous: CampaignSnapshot, incoming: CampaignSnapshot) {
  const confirmedAt = incoming.confirmedAt;
  if (confirmedAt == null || confirmedAt <= (previous.confirmedAt ?? -Infinity)) return previous;
  return {
    ...incoming,
    campaigns: JSON.stringify(previous.campaigns) === JSON.stringify(incoming.campaigns)
      ? previous.campaigns : incoming.campaigns,
  };
}

export function snapshotExpiresAt(snapshot: CampaignSnapshot) {
  return snapshot.confirmedAt === undefined ? Infinity : (snapshot.confirmedAt ?? snapshot.serverNow) + SNAPSHOT_MAX_AGE;
}

export function nextDisplayBoundary(snapshot: CampaignSnapshot, now: number) {
  return Math.min(...snapshot.campaigns.flatMap(boundaries).filter((time) => time > now),
    snapshotExpiresAt(snapshot) > now ? snapshotExpiresAt(snapshot) : Infinity);
}
export type Device = "mobile" | "desktop";
export const timestamp = (value: string | null) => value ? Date.parse(value) : null;

export function campaignStatus(campaign: Pick<CampaignRecord, "state" | "startsAt" | "endsAt" | "advertAt">, now: number) {
  if (campaign.state !== "published") return campaign.state;
  if (now >= (timestamp(campaign.endsAt) ?? Infinity)) return "ended";
  if (now >= (timestamp(campaign.startsAt) ?? Infinity)) return "active";
  return now >= (timestamp(campaign.advertAt ?? campaign.startsAt) ?? Infinity) ? "before" : "ready";
}

export function visibleOn(settings: { mobile: boolean; desktop: boolean }, device: Device) {
  return settings[device];
}

export function eligibleCampaigns(snapshot: CampaignSnapshot, now: number, device: Device) {
  if (now >= snapshotExpiresAt(snapshot)) return [];
  return snapshot.campaigns.filter((campaign) => {
    const status = campaignStatus(campaign, now);
    return visibleOn(campaign, device) && (status === "before" || status === "active");
  });
}

export function selectBanners(
  campaigns: DisplayCampaign[], slot: CampaignBanner["slot"], now: number, category = "",
) {
  for (const campaign of campaigns) {
    const banners = campaign.banners.filter((banner) =>
      banner.enabled && banner.slot === slot &&
      (slot !== "category" || !banner.category || banner.category === category) &&
      (banner.mode === "hide" || Boolean(banner.desktop || banner.mobile)) &&
      now >= (timestamp(banner.startsAt) ?? -Infinity) &&
      now < (timestamp(banner.endsAt) ?? Infinity),
    ).sort((a, b) => b.priority - a.priority || a.order - b.order);
    if (!banners.length) continue;
    const mode = banners[0].mode;
    return { campaign, mode, banners: banners.filter((banner) => banner.mode === mode).sort((a, b) => a.order - b.order) };
  }
  return null;
}

export function countdownTarget(campaign: DisplayCampaign, now: number) {
  const { timer } = campaign;
  if (!timer.enabled || now < (timestamp(timer.startsAt) ?? -Infinity)) return null;
  const status = campaignStatus(campaign, now);
  if (status === "before" && timer.untilStart) return timestamp(campaign.startsAt);
  if (status === "active" && timer.untilEnd) return timestamp(campaign.endsAt);
  return null;
}

export function boundaries(campaign: DisplayCampaign) {
  return [campaign.advertAt, campaign.startsAt, campaign.endsAt, campaign.timer.startsAt,
    ...campaign.banners.flatMap(({ startsAt, endsAt }) => [startsAt, endsAt])]
    .map(timestamp).filter((time): time is number => time !== null);
}

type Surface = { key: string; category?: string; start: number; end: number; mobile: boolean; desktop: boolean };

function surfaces(campaign: CampaignInput): Surface[] {
  const start = timestamp(campaign.advertAt ?? campaign.startsAt);
  const active = timestamp(campaign.startsAt);
  const end = timestamp(campaign.endsAt);
  if (start === null || active === null || end === null) return [];
  const result: Surface[] = [];
  const add = (key: string, from: number, to: number, visibility: { mobile: boolean; desktop: boolean } = campaign, category?: string) => {
    if (from < to) result.push({
      key, category, start: from, end: to,
      mobile: campaign.mobile && visibility.mobile,
      desktop: campaign.desktop && visibility.desktop,
    });
  };
  if (campaign.timer.enabled && campaign.timer.slot !== "landing") {
    const from = Math.max(start, timestamp(campaign.timer.startsAt) ?? start);
    if (campaign.timer.untilStart) add(campaign.timer.slot, from, active, campaign.timer);
    if (campaign.timer.untilEnd) add(campaign.timer.slot, Math.max(from, active), end, campaign.timer);
  }
  if (campaign.topBar.enabled) {
    if (campaign.topBar.before) add("top-bar", start, active, campaign.topBar);
    if (campaign.topBar.active) add("top-bar", active, end, campaign.topBar);
  }
  if (campaign.popup.enabled) {
    for (const path of campaign.popup.paths.length ? campaign.popup.paths : [""]) {
      add("popup", active, end, campaign.popup, path);
    }
  }
  campaign.banners.forEach((banner) => {
    if (banner.enabled && banner.slot !== "landing") {
      add(banner.slot, timestamp(banner.startsAt) ?? start, timestamp(banner.endsAt) ?? end,
        banner.slot === "mobile" ? { mobile: true, desktop: false } : campaign, banner.category);
    }
  });
  return result;
}

export function conflictingSlots(a: CampaignInput, b: CampaignInput) {
  const other = surfaces(b);
  return [...new Set(surfaces(a).filter((left) => other.some((right) =>
    left.key === right.key && left.start < right.end && right.start < left.end &&
    (!left.category || !right.category || left.category === right.category) &&
    ((left.mobile && right.mobile) || (left.desktop && right.desktop)),
  )).map(({ key }) => key))];
}

import type { AnalyticsSession } from "./ecommerce";

const storageKey = "kerman:storefront-campaign";

export function rememberStorefrontCampaign(campaignId: string) {
  if (!/^[a-f\d]{24}$/i.test(campaignId)) return;
  try {
    window.sessionStorage.setItem(storageKey, JSON.stringify({ campaignId, at: Date.now() }));
  } catch { /* Analytics storage can be disabled. */ }
}

export function readStorefrontCampaign(): AnalyticsSession["storefrontCampaignId"] {
  try {
    const raw = window.sessionStorage.getItem(storageKey);
    if (!raw) return;
    const { campaignId, at } = JSON.parse(raw);
    if (typeof campaignId === "string" && /^[a-f\d]{24}$/i.test(campaignId) &&
      typeof at === "number" && at <= Date.now() && Date.now() - at <= 30 * 60_000) return campaignId;
  } catch { /* Analytics storage can be disabled. */ }
}

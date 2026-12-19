import { fail, requireAdmin } from "@/lib/loyalty/api";
import StorefrontCampaign from "@/model/StorefrontCampaign";
import { objectId, type CampaignInput } from "@/validations/storefront-campaign";
import { conflictingSlots } from "./policy";
import { getAdminCampaign, invalidateCampaignSnapshot, listAdminCampaigns } from "./storefront";

export async function withCampaignAdmin(
  id: string | null, handler: (actor: string) => Promise<Response>,
) {
  try {
    const auth = await requireAdmin();
    if ("error" in auth) return auth.error!;
    if (id !== null && !objectId.safeParse(id).success) return fail("شناسه کمپین نامعتبر است", 400);
    await StorefrontCampaign.init();
    return await handler(auth.userId);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === 11000) {
      return fail("این اسلاگ قبلاً استفاده شده است", 409);
    }
    console.error("Storefront campaign administration unavailable");
    return fail("سرویس مدیریت کمپین در دسترس نیست", 503);
  }
}

export function audit(actor: string, action: string) {
  return { actor, action, at: new Date() };
}

export async function warningsFor(input: CampaignInput, id: string) {
  if (!input.startsAt || !input.endsAt) return [];
  return (await listAdminCampaigns()).flatMap((record) => {
    if (record.id === id || record.state !== "published") return [];
    const slots = conflictingSlots(input, record);
    return slots.length ? [{ name: record.name, slots }] : [];
  });
}

export function readyToPublish(input: CampaignInput, archive = false) {
  return Boolean(input.startsAt && input.endsAt && (archive || Date.parse(input.endsAt) > Date.now()) &&
    (input.mobile || input.desktop) &&
    input.banners.every((banner) => !banner.enabled || banner.mode === "hide" || Boolean(banner.mobile || banner.desktop)) &&
    (!input.topBar.enabled || input.topBar.text) &&
    (!input.popup.enabled || input.popup.title) &&
    (!input.landing.enabled || input.landing.archive !== "redirect" || input.landing.redirect));
}

export async function mutateCampaign(
  id: string, revision: number, actor: string, action: string, values: Record<string, unknown>,
) {
  const changed = await StorefrontCampaign.updateOne({ _id: id, revision, deletedAt: null }, {
    $set: values,
    $inc: { revision: 1 },
    $push: { audit: audit(actor, action) },
  });
  if (!changed.modifiedCount) return undefined;
  invalidateCampaignSnapshot();
  return getAdminCampaign(id);
}

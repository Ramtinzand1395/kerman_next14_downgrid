import { randomUUID } from "node:crypto";
import { fail, ok, parseBody } from "@/lib/loyalty/api";
import { audit, mutateCampaign, readyToPublish, warningsFor, withCampaignAdmin } from "@/lib/campaigns/admin";
import { getAdminCampaign, pack } from "@/lib/campaigns/storefront";
import StorefrontCampaign from "@/model/StorefrontCampaign";
import { actionSchema, campaignSchema, editSchema } from "@/validations/storefront-campaign";

type Context = { params: { id: string } };
const missing = () => fail("کمپین یافت نشد", 404);
const stale = () => fail("کمپین هم‌زمان تغییر کرده است. صفحه را تازه‌سازی کنید.", 409);

export function GET(_: Request, { params: { id } }: Context) {
  return withCampaignAdmin(id, async () => {
    const item = await getAdminCampaign(id);
    return item ? ok({ item, warnings: await warningsFor(item, id) }) : missing();
  });
}

export function PATCH(request: Request, { params: { id } }: Context) {
  return withCampaignAdmin(id, async (actor) => {
    const { data, error } = await parseBody(request, editSchema);
    if (error || !data) return error!;
    const current = await getAdminCampaign(id);
    if (!current) return missing();
    if (current.revision !== data.revision) return stale();
    const archive = current.endsAt === data.campaign.endsAt && Date.parse(current.endsAt ?? "") <= Date.now();
    if (current.state === "published" && !readyToPublish(data.campaign, archive)) {
      return fail("زمان‌بندی یا محتوای لازم برای انتشار کامل نیست", 422);
    }
    const warnings = await warningsFor(data.campaign, id);
    const item = await mutateCampaign(id, data.revision, actor, "edit", pack(data.campaign));
    return item ? ok({ item, warnings }) : stale();
  });
}

export function POST(request: Request, { params: { id } }: Context) {
  return withCampaignAdmin(id, async (actor) => {
    const { data, error } = await parseBody(request, actionSchema);
    if (error || !data) return error!;
    const current = await getAdminCampaign(id);
    if (!current) return missing();
    if (current.revision !== data.revision) return stale();
    const input = campaignSchema.parse(current);
    if (data.action === "copy") {
      const slug = current.slug.slice(0, 63).replace(/-+$/, "") + "-" + randomUUID().slice(0, 8);
      const copy = { ...input, slug, name: current.name.slice(0, 132) + " (کپی)" };
      const row = await StorefrontCampaign.create({ ...pack(copy), state: "draft", audit: [audit(actor, "copy:" + id)] });
      return ok({ item: { ...copy, id: String(row._id), revision: 0, state: "draft" }, warnings: [] }, 201);
    }
    if (data.action === "delete") {
      if (current.state !== "draft") return fail("فقط پیش‌نویس قابل حذف است", 409);
      const changed = await StorefrontCampaign.updateOne({ _id: id, state: "draft", revision: data.revision, deletedAt: null }, {
        $set: { deletedAt: new Date() },
        $inc: { revision: 1 },
        $push: { audit: audit(actor, "delete") },
      });
      return changed.modifiedCount ? ok({ deleted: true }) : stale();
    }
    if (data.action === "pause") {
      if (current.state !== "published" || Date.parse(current.endsAt ?? "") <= Date.now()) {
        return fail("کمپین منتشرشده و معتبر نیست", 409);
      }
      const item = await mutateCampaign(id, data.revision, actor, "pause", { state: "paused" });
      return item ? ok({ item, warnings: [] }) : stale();
    }
    if (data.action === "start") {
      input.startsAt = new Date().toISOString();
      if (!input.advertAt || Date.parse(input.advertAt) > Date.parse(input.startsAt)) input.advertAt = input.startsAt;
    }
    if (!campaignSchema.safeParse(input).success || !readyToPublish(input)) {
      return fail("زمان‌بندی، تصاویر بنر و محتوای بخش‌های فعال را بررسی کنید", 422);
    }
    const warnings = await warningsFor(input, id);
    const item = await mutateCampaign(id, data.revision, actor, data.action, { ...pack(input), state: "published" });
    return item ? ok({ item, warnings }) : stale();
  });
}

import { fail, ok, withRateLimit } from "@/lib/loyalty/api";
import { withCampaignAdmin } from "@/lib/campaigns/admin";
import { getAdminCampaign } from "@/lib/campaigns/storefront";
import { uploadCloudinaryImage } from "@/lib/cloudinary";
import CampaignAsset from "@/model/CampaignAsset";
import { z } from "zod";

// Next uses this decoder for image dimensions as well.
const { imageSize } = require("next/dist/compiled/image-size") as {
  imageSize: (buffer: Buffer) => { width?: number; height?: number; type?: string };
};
const devices = z.enum(["mobile", "desktop"]);
const maximumBytes = 8 * 1024 * 1024;
type Context = { params: { id: string } };

export function GET(_: Request, { params: { id } }: Context) {
  return withCampaignAdmin(id, async () => {
    if (!await getAdminCampaign(id)) return fail("کمپین یافت نشد", 404);
    return ok(await CampaignAsset.find({}, "url publicId width height device -_id").sort({ createdAt: -1 }).limit(80).lean());
  });
}

export function POST(request: Request, { params: { id } }: Context) {
  return withCampaignAdmin(id, async (actor) => {
    const limited = withRateLimit("campaign-asset:" + actor, { limit: 30, windowMs: 60_000 });
    if (limited) return limited;
    if (!await getAdminCampaign(id)) return fail("کمپین یافت نشد", 404);
    if (Number(request.headers.get("content-length")) > maximumBytes + 65536) return fail("تصویر بزرگ‌تر از ۸ مگابایت است", 413);
    const form = await request.formData().catch(() => null);
    const file = form?.get("file");
    const device = devices.safeParse(form?.get("device"));
    if (!(file instanceof File) || !device.success || !["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      return fail("تصویر JPG، PNG یا WebP انتخاب کنید", 422);
    }
    if (!file.size || file.size > maximumBytes) return fail("حجم تصویر باید حداکثر ۸ مگابایت باشد", 413);
    const buffer = Buffer.from(await file.arrayBuffer());
    try {
      const { width, height, type } = imageSize(buffer);
      if (!width || !height || Math.min(width, height) < 64 || Math.max(width, height) > 8000 ||
          width * height > 32_000_000 || !["jpg", "png", "webp"].includes(type ?? "")) {
        return fail("ابعاد یا محتوای فایل تصویر معتبر نیست", 422);
      }
    } catch { return fail("خواندن فایل تصویر ممکن نیست", 422); }
    const asset = await uploadCloudinaryImage(buffer, {
      folder: "kermanatari/campaigns/" + id + "/" + device.data,
      allowed_formats: ["jpg", "png", "webp"], overwrite: false, timeout: 20_000,
    });
    await CampaignAsset.create({ ...asset, campaignId: id, device: device.data, actor });
    return ok(asset, 201);
  });
}

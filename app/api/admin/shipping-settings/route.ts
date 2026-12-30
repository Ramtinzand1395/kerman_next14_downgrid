import { z } from "zod";
import { requireAdmin, ok, fail } from "@/lib/loyalty/api";
import StoreShippingSettings from "@/model/StoreShippingSettings";
import { isValidIranDestination, SHIPPING_CLOCK_PATTERN } from "@/lib/shipping";
import { getStoreShippingSettings, normalizeShippingSettings } from "@/lib/shippingSettings";

import { shippingFee } from "@/validations/shippingFee";

const text = z.string().trim().min(2).max(500);
const schema = z.object({
  localDelivery: z.object({
    dispatchTime: z.string().regex(SHIPPING_CLOCK_PATTERN, "ساعت حرکت پیک معتبر نیست.").optional(),
    enabled: z.boolean(),
    feeToman: shippingFee,
    title: text.max(100),
    description: z.string().trim().max(500).optional(),
  }),
  nationalCollect: z.object({
    enabled: z.boolean(),
    availableForLocalAddresses: z.boolean(),
    title: text.max(100),
    description: text,
  }),
  tipax: z.object({
    enabled: z.boolean(),
    title: text.max(100),
    description: text,
  }),
  postPishtaz: z.object({
    enabled: z.boolean(),
    title: text.max(100),
    description: text,
  }),
  coverage: z.object({
    province: z.string().trim().min(2).max(100),
    cities: z.array(z.string().trim().min(2).max(100)).min(1).max(50),
    postalCodePrefixes: z.array(z.string().regex(/^\d{1,10}$/)).max(100),
  }),
});

export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  return ok(await getStoreShippingSettings());
}

export async function PATCH(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail(parsed.error.issues[0]?.message || "تنظیمات ارسال نامعتبر است.", 422);
  if (!parsed.data.localDelivery.enabled) {
    return fail("روش ارسال ثابت شهرستان کرمان باید فعال بماند.", 422);
  }
  const invalidCity = parsed.data.coverage.cities.find(
    (city) => !isValidIranDestination({ province: parsed.data.coverage.province, city }),
  );
  if (invalidCity) return fail(`شهر «${invalidCity}» متعلق به استان انتخاب‌شده نیست.`, 422);

  const { localDelivery, ...normalized } = normalizeShippingSettings(parsed.data);
  const localUpdate = parsed.data.localDelivery.dispatchTime
    ? { localDelivery }
    : Object.fromEntries(Object.entries(localDelivery).filter(([key]) => key !== "dispatchTime")
      .map(([key, value]) => [`localDelivery.${key}`, value]));
  const updated = await StoreShippingSettings.findOneAndUpdate(
    { key: "global" },
    { $set: { ...normalized, ...localUpdate, version: 1, updatedBy: auth.userId } },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true, runValidators: true },
  );
  return ok(normalizeShippingSettings(updated));
}

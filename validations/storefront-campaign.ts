import { z } from "zod";

export const timerSlots = ["above-header", "below-header", "above-slider", "below-slider", "home-section", "landing"] as const;
export const bannerSlots = ["slider", "home-main", "home-middle", "mobile", "category", "landing"] as const;
export const phases = ["before", "active", "ended"] as const;

const text = (max: number) => z.string().trim().max(max);
const date = z.iso.datetime({ offset: true }).transform((value) => new Date(value).toISOString());
export const objectId = z.string().regex(/^[a-f\d]{24}$/i);
const key = z.string().regex(/^[a-zA-Z0-9-]{1,64}$/);
export const slugSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(80);
const color = z.string().regex(/^#[0-9a-f]{6}$/i);
const href = text(500).refine((value) => !value || (
  !/[\u0000-\u0020\\]/.test(value) &&
  (/^\/(?!\/)/.test(value) || /^https:\/\/[^/?#]+/i.test(value))
), "لینک باید با / یا https:// شروع شود");
const path = href.refine((value) => /^\/(?!\/)/.test(value) && !/[?#]/.test(value), "مسیر داخلی وارد کنید");
const image = z.object({
  publicId: text(300).min(1),
  url: z.url().refine((value) => {
    const url = new URL(value);
    return url.origin === "https://res.cloudinary.com" && /^\/[^/]+\/image\/upload\//.test(url.pathname);
  }),
  width: z.number().int().min(64).max(8000),
  height: z.number().int().min(64).max(8000),
});
const visibility = { mobile: z.boolean(), desktop: z.boolean() };

export const bannerSchema = z.object({
  id: key,
  enabled: z.boolean(),
  title: text(140),
  alt: text(240),
  description: text(240).optional(),
  href,
  button: text(80),
  textColor: color.optional(),
  ctaBackground: color.optional(),
  ctaTextColor: color.optional(),
  mobileBackground: color.optional(),
  slot: z.enum(bannerSlots),
  mode: z.enum(["replace", "append", "alongside", "hide"]),
  priority: z.number().int().min(0).max(1000),
  order: z.number().int().min(0).max(999),
  startsAt: date.nullable(),
  endsAt: date.nullable(),
  category: text(150).refine((value) => !/[\/\\?#]/.test(value)),
  desktop: image.nullable(),
  mobile: image.nullable(),
}).refine((banner) => banner.mode !== "append" || banner.slot === "slider", "الحاق فقط در اسلایدر قابل استفاده است");

const blockSchema = z.object({
  id: key,
  enabled: z.boolean(),
  type: z.enum(["hero", "timer", "text", "image", "services", "categories", "products", "order", "signup", "courier", "terms", "faq"]),
  title: text(160),
  body: text(5000),
  href,
  image: image.nullable(),
  products: z.array(objectId).max(24),
  links: z.array(z.object({ title: text(180).min(1), href, answer: text(1200).optional() })).max(24),
});

export const campaignSchema = z.object({
  name: text(140).min(1),
  slug: slugSchema,
  description: text(1000),
  startsAt: date.nullable(),
  endsAt: date.nullable(),
  advertAt: date.nullable(),
  priority: z.number().int().min(0).max(1000),
  href,
  colors: z.object({ accent: color, background: color, text: color }),
  ...visibility,
  timer: z.object({
    enabled: z.boolean(), startsAt: date.nullable(), slot: z.enum(timerSlots),
    untilStart: z.boolean(), untilEnd: z.boolean(),
    beforeText: text(160), activeText: text(160), button: text(80), href,
    numberColor: color, background: color, textColor: color,
    units: z.array(z.enum(["days", "hours", "minutes", "seconds"])).min(1).max(4),
    ...visibility,
  }),
  banners: z.array(bannerSchema).max(30),
  topBar: z.object({
    enabled: z.boolean(), text: text(180), foreground: color, background: color, href,
    icon: z.enum(["none", "sparkles", "megaphone", "gift"]),
    dismissible: z.boolean(), timer: z.boolean(), before: z.boolean(), active: z.boolean(),
    animated: z.boolean(), ...visibility,
  }),
  popup: z.object({
    enabled: z.boolean(), title: text(140), body: text(1000), image: image.nullable(),
    button: text(80), href, delayMs: z.number().int().min(0).max(60000),
    views: z.number().int().min(1).max(10), paths: z.array(path).max(20), ...visibility,
  }),
  landing: z.object({
    enabled: z.boolean(), title: text(140), description: text(320),
    ogImage: image.nullable(), canonical: href, index: z.boolean(),
    archive: z.enum(["message", "redirect"]), archiveText: text(600), redirect: href,
    blocks: z.array(blockSchema).max(24),
  }),
}).superRefine((value, ctx) => {
  function issue(path: (string | number)[], message: string) {
    ctx.addIssue({ code: "custom", path, message });
  }
  const instant = (input: string | null) => input ? Date.parse(input) : null;
  const start = instant(value.startsAt);
  const end = instant(value.endsAt);
  const advert = instant(value.advertAt);
  const timer = instant(value.timer.startsAt);
  if (start !== null && end !== null && start >= end) issue(["endsAt"], "پایان باید پس از شروع باشد");
  if (advert !== null && start !== null && advert > start) issue(["advertAt"], "شروع تبلیغات باید پیش از شروع کمپین باشد");
  if (timer !== null && end !== null && timer >= end) issue(["timer", "startsAt"], "شروع تایمر باید پیش از پایان کمپین باشد");
  if (timer !== null && advert !== null && timer < advert) issue(["timer", "startsAt"], "شروع تایمر نباید پیش از شروع تبلیغات باشد");
  if (new Set(value.banners.map(({ id }) => id)).size !== value.banners.length) issue(["banners"], "شناسه بنرها باید یکتا باشد");
  if (new Set(value.landing.blocks.map(({ id }) => id)).size !== value.landing.blocks.length) issue(["landing", "blocks"], "شناسه بلوک‌ها باید یکتا باشد");
  value.banners.forEach((banner, index) => {
    const first = instant(banner.startsAt);
    const last = instant(banner.endsAt);
    const floor = advert ?? start;
    if ((first !== null && floor !== null && first < floor) ||
        (last !== null && end !== null && last > end) ||
        ((first ?? floor) !== null && (last ?? end) !== null && (first ?? floor)! >= (last ?? end)!)) {
      issue(["banners", index], "زمان بنر باید در بازه نمایش کمپین باشد");
    }
  });
});

export type CampaignInput = z.infer<typeof campaignSchema>;
export type CampaignBanner = CampaignInput["banners"][number];
export type CampaignImage = z.infer<typeof image>;
export type CampaignPhase = typeof phases[number];
export type CampaignRecord = CampaignInput & {
  id: string;
  state: "draft" | "published" | "paused";
};
export const campaignSnapshotSchema = z.object({
  serverNow: z.number().int().positive(),
  confirmedAt: z.number().int().positive(),
  nextAt: z.number().int().positive().nullable(),
  campaigns: z.array(z.object({
    ...campaignSchema.shape,
    id: z.string().min(1),
    state: z.literal("published"),
    landing: z.object({ enabled: z.boolean() }),
  }).omit({ description: true })),
}).refine(({ confirmedAt, serverNow, nextAt }) =>
  confirmedAt === serverNow && (nextAt === null || nextAt > serverNow));
export const editSchema = z.object({ campaign: campaignSchema, revision: z.number().int().nonnegative() });
export const actionSchema = z.object({
  action: z.enum(["publish", "start", "pause", "copy", "delete"]),
  revision: z.number().int().nonnegative(),
});

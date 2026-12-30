import { z } from "zod";

export const promotionSchema = z.object({
  name: z.string().trim().min(1, "نام داخلی را وارد کنید").max(80),
  title: z.string().trim().min(1, "عنوان را وارد کنید").max(100),
  body: z.string().trim().min(1, "متن پیام را وارد کنید").max(800),
  ctaLabel: z.string().trim().min(1).max(50),
  ctaHref: z.string().trim().max(300).refine(
    (value) => /^\/(?!\/)/.test(value) && !/[\\\u0000-\u0020]/.test(value),
    "آدرس دکمه باید یک مسیر داخلی سایت باشد، مثل /category/gaming-wall-art",
  ),
  dismissLabel: z.string().trim().min(1).max(40),
  pages: z.array(z.string().trim().max(350).refine(value =>
    /^(?:home|shop|product|category|cart|checkout|services|service|club|profile|blog|other)$/.test(value) ||
    (/^\/(?!\/)[^\\\s?#*]*(?:\?step=\d{1,3}|\*)?$/.test(value)
      && (!value.endsWith("*") || value.endsWith("/*")) && !value.includes("//")),
    "مسیر داخلی وارد کنید، مثل /products یا /product/*",
  ).transform(value => value.replace(/\/+$/, "") || "/")).min(1).max(50).optional(),
  format: z.enum(["popup","bar","float"]).optional(),
  strip: z.object({
    background: z.string().regex(/^#[a-f0-9]{6}$/i),
    foreground: z.string().regex(/^#[a-f0-9]{6}$/i),
    accent: z.string().regex(/^#[a-f0-9]{6}$/i).optional(),
    radius: z.number().int().min(0).max(32).optional(),
    side: z.enum(["left", "right"]).optional(),
    panelWidth: z.number().int().min(260).max(640).optional(),
    panelHeight: z.number().int().min(160).max(800).optional(),
    height: z.number().int().min(32).max(56),
    fontSize: z.number().int().min(12).max(18),
    motion: z.enum(["scroll","fade","still"]),
    seconds: z.number().int().min(5).max(90),
  }).strict().optional(),
  kind: z.enum(["ad","info","warning","discount","special"]).optional(),
  audience: z.enum(["all","guest","member","new","customer","selected"]).optional(),
  targets: z.array(z.string().regex(/^[a-f0-9]{24}$/i)).max(500).optional(),
  startsAt: z.string().datetime().nullish(),
  endsAt: z.string().datetime().nullish(),
  banner: z.string().max(500).regex(/^(?:$|\/(?!\/)[^\s\\?#]+|https:\/\/[^\s\\]+)$/).optional(),
  maxViews: z.number().int().min(0).max(10000).optional(),
  repeatMinutes: z.number().int().min(0).max(525600).optional(),
  dismissible: z.boolean().optional(),
  coupon: z.string().regex(/^[a-f\d]{24}$/i, "یک کد از باشگاه مشتریان انتخاب کنید").or(z.literal("")).transform(value => value || null),
  isActive: z.boolean(),
  priority: z.number().int().min(0).max(100),
}).strict().refine(v => !v.startsAt || !v.endsAt || Date.parse(v.startsAt) < Date.parse(v.endsAt), "پایان باید بعد از شروع باشد")
  .refine(v => v.audience !== "selected" || !!v.targets?.length, "شناسه کاربران را وارد کنید");

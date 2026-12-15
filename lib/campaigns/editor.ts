import type { CampaignBanner, CampaignInput } from "@/validations/storefront-campaign";

export const slotLabels = {
  "above-header": "بالای هدر",
  "below-header": "زیر هدر",
  "above-slider": "بالای اسلایدر",
  "below-slider": "پایین اسلایدر",
  "home-section": "بخش اختصاصی صفحه اصلی",
  landing: "لندینگ",
  slider: "اسلایدر اصلی",
  "home-main": "بنر اصلی صفحه اول",
  "home-middle": "میانه صفحه اول",
  mobile: "بنر اختصاصی موبایل",
  category: "صفحه دسته‌بندی",
  "top-bar": "نوار بالای سایت",
  popup: "پاپ‌آپ",
};

export const blockLabels = {
  hero: "بنر اصلی", timer: "تایمر", text: "عنوان و توضیحات", image: "تصویر تبلیغاتی",
  services: "خدمات منتخب", categories: "دسته‌بندی‌های منتخب", products: "محصولات منتخب",
  order: "دکمه ثبت سفارش", signup: "دکمه ثبت‌نام", courier: "نصب بازی با پیک",
  terms: "شرایط کمپین", faq: "سوالات متداول",
};

export function blankBlock(type: CampaignInput["landing"]["blocks"][number]["type"], id: string) {
  return { type, id, enabled: true, title: "", body: "", href: "", image: null, products: [], links: [] };
}

export function blankBanner(id: string): CampaignBanner {
  return {
    id, enabled: false, title: "", alt: "", button: "", href: "", slot: "slider", mode: "replace",
    category: "", desktop: null, mobile: null, priority: 0, order: 0, startsAt: null, endsAt: null,
  };
}

export function blankCampaign(): CampaignInput {
  return {
    name: "", slug: "", description: "", startsAt: null, endsAt: null, advertAt: null, priority: 0,
    href: "", mobile: true, desktop: true,
    colors: { accent: "#60a5fa", background: "#ffffff", text: "#0f172a" },
    timer: {
      enabled: false, startsAt: null, slot: "below-header", untilStart: true, untilEnd: true,
      beforeText: "زمان باقی‌مانده تا شروع", activeText: "زمان باقی‌مانده تا پایان",
      button: "", href: "", numberColor: "#0f766e", background: "#f0fdfa",
      textColor: "#134e4a", units: ["days", "hours", "minutes", "seconds"], mobile: true, desktop: true,
    },
    banners: [],
    topBar: { enabled: false, text: "", foreground: "#ffffff", background: "#0f766e", href: "", icon: "none",
      dismissible: true, timer: false, before: true, active: true, animated: false, mobile: true, desktop: true },
    popup: { enabled: false, title: "", body: "", button: "", href: "", image: null, paths: [],
      delayMs: 1200, views: 1, mobile: true, desktop: true },
    landing: { enabled: false, title: "", description: "", ogImage: null, canonical: "", index: false,
      archive: "message", archiveText: "", redirect: "", blocks: [] },
  };
}

export function yaldaDraft(): CampaignInput {
  const base = blankCampaign();
  return {
    ...base, name: "کمپین شب یلدا کرمان آتاری", slug: "yalda",
    description: "پیش‌نویس یک‌هفته‌ای. تاریخ شروع و پایان را تعیین کنید و شروع تبلیغات را دو روز پیش از شروع قرار دهید.",
    colors: { accent: "#f9a8b5", background: "#500724", text: "#fff1f2" },
    timer: { ...base.timer, enabled: true, button: "مشاهده کمپین", background: "#fff1f2", textColor: "#500724", numberColor: "#9f1239" },
    banners: [{ ...blankBanner("yalda-main"), title: "پیک رایگان در کرمان", alt: "پیک رایگان در کرمان", button: "مشاهده کمپین" }],
    topBar: { ...base.topBar, enabled: true, text: "پیک رایگان در کرمان", background: "#881337", icon: "gift" },
    landing: { ...base.landing, enabled: true, title: "پیک رایگان در کرمان", description: "تخفیف نصب بازی برای کنسول نو", blocks: [
      { ...blankBlock("hero", "hero"), body: "تخفیف نصب بازی برای کنسول نو" },
      { ...blankBlock("courier", "courier"), title: "نصب بازی با پیک", href: "/my-profile?step=6&fulfillment=courier" },
      { ...blankBlock("products", "products"), title: "محصولات منتخب", enabled: false },
      { ...blankBlock("categories", "categories"), title: "تابلوهای گیمینگ", links: [{ href: "/category/gaming-wall-art", title: "مشاهده تابلوهای گیمینگ" }] },
      { ...blankBlock("terms", "terms"), title: "شرایط کمپین", enabled: false },
    ] },
  };
}

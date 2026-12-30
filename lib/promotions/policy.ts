export type CouponAudience = {
  isActive: boolean;
  scope: string;
  perUserLimit: number;
  allowedUsers: string[];
  usedCount: number;
  usageLimit?: number | null;
  startsAt?: string | Date | null;
  expiresAt?: string | Date | null;
};

export function canShowCoupon(
  coupon: CouponAudience,
  userId: string | null,
  alreadyUsed: boolean,
  now = Date.now(),
) {
  if (!coupon.isActive || coupon.perUserLimit !== 1 || alreadyUsed) return false;
  if (coupon.scope === "private" && (!userId || !coupon.allowedUsers.includes(userId))) return false;
  if (coupon.usageLimit && coupon.usedCount >= coupon.usageLimit) return false;
  const start = coupon.startsAt == null ? null : new Date(coupon.startsAt).getTime();
  const end = coupon.expiresAt == null ? null : new Date(coupon.expiresAt).getTime();
  if (start !== null && (!Number.isFinite(start) || start > now)) return false;
  if (end !== null && (!Number.isFinite(end) || end <= now)) return false;
  return true;
}

export const pages = {
  home: "صفحه اصلی", shop: "فروشگاه", product: "جزئیات محصول", category: "دسته‌بندی",
  cart: "سبد خرید", checkout: "پرداخت", services: "خدمات", service: "جزئیات خدمات",
  club: "باشگاه مشتریان", profile: "پروفایل", blog: "وبلاگ", other: "سایر صفحات",
};
export const formats = { popup: "پاپ‌آپ", bar: "نوار کمپین", float: "شناور" };
export const motions = { scroll: "حرکت پیوسته", fade: "محو شدن", still: "ثابت" };
export const defaultStrip = {
  background: "#071827", foreground: "#67e8f9", height: 40, fontSize: 14,
  panelWidth: 448, panelHeight: 540,
  accent: undefined as string | undefined, radius: 22, side: "left" as "left" | "right",
  motion: "scroll" as keyof typeof motions, seconds: 18,
};

export function currentFormat(format?: string): keyof typeof formats {
  return format === "bar" || format === "float" ? format : "popup";
}

// Keep the original page keys readable for campaigns saved before manual targeting.
export function pathTargets(path: string, step: number) {
  const clean = path.replace(/\/+$/, "") || "/";
  const targets = new Set([clean, "/*"]);
  // Next can expose encoded Persian slugs, while editors paste the readable path.
  for (const candidate of [clean, safeDecode(clean)]) {
    if (step > 0) targets.add(candidate + "?step=" + step);
    targets.add(candidate);
    const parts = candidate.split("/").filter(Boolean);
    for (let depth = 1; depth < parts.length; depth++) {
      targets.add("/" + parts.slice(0, depth).join("/") + "/*");
    }
  }
  return Array.from(targets);
}

function safeDecode(path: string) {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

export const kinds = { ad: "تبلیغاتی", discount: "تخفیف", info: "اطلاع‌رسانی", warning: "هشدار", special: "پیشنهاد ویژه" };
export const audiences = { all: "همه", guest: "مهمان", member: "واردشده", new: "عضو بدون خرید موفق", customer: "مشتری قبلی", selected: "کاربران خاص" };

export function pageOf(path: string, step: number) {
  if (path === "/") return "home";
  if (path === "/products") return "shop";
  if (path.startsWith("/product/")) return "product";
  if (path === "/categories" || path.startsWith("/category/")) return "category";
  if (path === "/cart") return step === 3 ? "checkout" : "cart";
  if (path === "/checkout" || path.endsWith("/checkout")) return "checkout";
  if (path === "/services") return "services";
  if (path.startsWith("/services/")) return "service";
  if (path === "/my-profile" && step === 9) return "club";
  if (/^\/my-profile(\/|$)/.test(path)) return "profile";
  if (/^\/blog(\/|$)/.test(path)) return "blog";
  return "other";
}

export function running(start?: Date | string | null, end?: Date | string | null, now = Date.now()) {
  return (!start || +new Date(start) <= now) && (!end || +new Date(end) > now);
}

export function matchesAudience(group: string, user: string | null, ids: string[], paid: boolean) {
  switch (group) {
    case "all": return true;
    case "guest": return !user;
    case "member": return !!user;
    case "new": return !!user && !paid;
    case "customer": return !!user && paid;
    case "selected": return !!user && ids.includes(user);
    default: return false;
  }
}

export type PromotionOffer = {
  format?: keyof typeof formats;
  strip?: typeof defaultStrip;
  kind?: keyof typeof kinds;
  ticket?: string;
  page?: string;
  repeatMinutes?: number;
  dismissible?: boolean;
  banner?: string;
  id: string;
  title: string;
  body: string;
  ctaLabel: string;
  ctaHref: string;
  dismissLabel: string;
  code: string;
  discountLabel: string;
  conditions: string[];
  expiresAt: string | null;
  image?: { url: string; width: number; height: number };
  campaign?: { id: string; name: string; position: string };
};

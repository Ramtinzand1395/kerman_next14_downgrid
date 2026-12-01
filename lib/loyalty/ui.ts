// lib/loyalty/ui.ts
// ثابت‌ها و کمک‌توابع نمایشی مشترک UI باشگاه مشتریان (سمت کاربر و ادمین)
import {
  WalletTxStatus,
  WalletTxType,
  XpReason,
  SpinPrizeType,
} from "@/types/loyalty";

/** قالب‌بندی مبلغ به تومان با جداکننده فارسی */
export function toman(amount?: number | null): string {
  if (amount === null || amount === undefined || Number.isNaN(amount)) return "—";
  return `${Number(amount).toLocaleString("fa-IR")} تومان`;
}

/** قالب‌بندی عدد ساده فارسی */
export function faNum(n?: number | null): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  return Number(n).toLocaleString("fa-IR");
}

export const WALLET_TX_TYPE_FA: Record<WalletTxType, string> = {
  charge: "شارژ کیف پول",
  payment: "پرداخت سفارش",
  refund: "بازگشت وجه",
  cashback: "کش‌بک",
  gift: "هدیه",
  referral_reward: "پاداش معرفی",
  spin_reward: "جایزه گردونه",
  mission_reward: "پاداش ماموریت",
  expire: "انقضای اعتبار",
  reward_reversal: "بازپس‌گیری پاداش",
  admin_adjust: "تعدیل مدیر",
};

export const WALLET_TX_STATUS_FA: Record<WalletTxStatus, string> = {
  pending: "در انتظار",
  completed: "موفق",
  failed: "ناموفق",
  cancelled: "لغوشده",
};

/** رنگ وضعیت تراکنش برای Badge */
export const WALLET_TX_STATUS_CLASS: Record<WalletTxStatus, string> = {
  pending: "bg-amber-50 text-amber-700 border-amber-200",
  completed: "bg-emerald-50 text-emerald-700 border-emerald-200",
  failed: "bg-rose-50 text-rose-700 border-rose-200",
  cancelled: "bg-slate-100 text-slate-600 border-slate-200",
};

export const XP_REASON_FA: Record<XpReason, string> = {
  signup: "ثبت‌نام",
  first_purchase: "اولین خرید",
  purchase: "خرید",
  review: "ثبت نظر",
  consecutive_purchase: "خرید متوالی",
  referral: "دعوت دوستان",
  daily_login: "ورود روزانه",
  campaign: "کمپین",
  mission: "ماموریت",
  spin: "گردونه شانس",
  reward_reversal: "برگشت امتیاز پاداش",
  admin_grant: "اعطای مدیر",
};

export const SPIN_PRIZE_TYPE_FA: Record<SpinPrizeType, string> = {
  wallet_credit: "اعتبار کیف پول",
  xp: "امتیاز (XP)",
  coupon: "کد تخفیف",
  free_shipping: "ارسال رایگان",
  special_gift: "هدیه ویژه",
  nothing: "پوچ",
};

/** رنگ‌های ثابت بخش‌های گردونه شانس */
export const SPIN_SEGMENT_COLORS = [
  "#6366f1", "#f59e0b", "#10b981", "#ec4899",
  "#8b5cf6", "#06b6d4", "#f97316", "#14b8a6",
  "#e11d48", "#84cc16",
];

/** شکل پاسخ استاندارد API پروژه */
export type ApiResult<T> = {
  ok: boolean;
  data?: T;
  error?: string;
  status?: number;
  code?: string;
  retryable?: boolean;
  errorKind?: "network" | "server" | "request";
};

/** fetch با پاسخ استاندارد { ok, data, error } */
export async function apiFetch<T>(
  path: string,
  init?: RequestInit,
): Promise<ApiResult<T>> {
  const headers = new Headers(init?.headers);
  if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  let res: Response;
  try {
    res = await fetch(path, { ...init, headers });
  } catch {
    return { ok: false, errorKind: "network", retryable: true, error: "خطای شبکه؛ اتصال اینترنت را بررسی کنید." };
  }

  const json = await res.json().catch(() => null) as ApiResult<T> | null;
  if (!res.ok || json?.ok !== true) {
    return {
      ok: false,
      status: res.status,
      code: json?.code,
      retryable: json?.retryable,
      errorKind: res.status >= 500 || res.ok ? "server" : "request",
      error: json?.error ?? "پاسخ سرور نامعتبر است؛ دوباره تلاش کنید.",
    };
  }
  return { ok: true, data: json.data };
}

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pages: number;
}

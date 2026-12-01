"use client";

import { useEffect, useState } from "react";
import { toast } from "react-toastify";

const kinds: Record<string, string> = {
  cashback: "کش‌بک", xp: "امتیاز خرید", referral: "معرفی دوستان", mission: "ماموریت",
  qualifying_totals: "جمع خرید و رتبه ویژه", refund_source: "منبع وجه قابل بازپرداخت",
};
const reasons: Record<string, string> = {
  missing_attribution: "مدرک کافی برای انتساب وجود ندارد",
  unrecoverable: "تمام یا بخشی از پاداش قابل بازیافت نیست",
  expired: "اعتبار منقضی شده است",
};
type Item = { kind: string; reason: string; awarded?: number; recovered?: number; unit?: string; source?: string };
type Review = { _id: string; trackingCode?: string; loyaltyReversal: { items: Item[] } };
const url = "/api/admin/order/loyalty-reversals";

export default function LoyaltyReversalReview({ refresh }: { refresh: number }) {
  const [reviews, setReviews] = useState<Review[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { signal: controller.signal }).then(async (response) => {
      if (response.status === 403) return;
      if (!response.ok) throw new Error();
      setReviews((await response.json()).items ?? []);
      setUnavailable(false);
    }).catch(() => { if (!controller.signal.aborted) setUnavailable(true); });
    return () => controller.abort();
  }, [refresh, reload]);

  async function markReviewed(id: string) {
    setBusy(id);
    try {
      const response = await fetch(url, { method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }) });
      if (!response.ok) throw new Error();
      setReviews((items) => items.filter((item) => item._id !== id));
      setReload((value) => value + 1);
      toast.success("بررسی اداری ثبت شد.");
    } catch {
      toast.error("ثبت بررسی انجام نشد.");
    } finally { setBusy(null); }
  }

  if (!reviews.length && !unavailable) return null;
  return (
    <section dir="rtl" className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-slate-900">
      <h2 className="font-bold">بررسی پاداش سفارش‌های لغوشده</h2>
      {unavailable && <button className="text-sm underline" onClick={() => setReload((value) => value + 1)}>تلاش دوباره برای دریافت فهرست</button>}
      {reviews.length > 0 && <p className="text-sm">پس از بررسی مدارک، نتیجه را ثبت کنید. این دکمه فقط پرونده بررسی را می‌بندد.</p>}
      {reviews.map((review) => (
        <article className="space-y-2 rounded-lg bg-white p-3 text-sm" key={review._id}>
          <h3 className="break-all font-semibold">سفارش <bdi>{review.trackingCode ?? review._id}</bdi></h3>
          <ul className="list-disc space-y-1 pr-5">
            {review.loyaltyReversal.items.map((item, index) => (
              <li key={index}>
                {kinds[item.kind]} · {reasons[item.reason]}
                {item.awarded !== undefined && <> · مبلغ یا امتیاز اولیه {item.awarded.toLocaleString("fa-IR")} {item.unit === "xp" ? "امتیاز" : "تومان"}</>}
                {item.recovered !== undefined && <> · بازیافت‌شده {item.recovered.toLocaleString("fa-IR")}</>}
                {item.source && <div className="break-all text-xs">مرجع سابقه <bdi>{item.source}</bdi></div>}
              </li>
            ))}
          </ul>
          <button type="button" disabled={busy !== null} onClick={() => void markReviewed(review._id)}
            className="rounded bg-amber-800 px-3 py-2 text-white disabled:opacity-50">ثبت بررسی</button>
        </article>
      ))}
    </section>
  );
}

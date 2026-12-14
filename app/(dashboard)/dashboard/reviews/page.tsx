"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "react-toastify";
import { deliveryCriteria, deliveryKinds, reviewStatusLabels, reviewStatuses, type DeliveryKind, type DeliveryRatings, type DeliverySource, type ReviewKind, type ReviewStatus } from "@/lib/review-status";

type Tab = ReviewKind;
type Review = {
  _id: string;
  status: ReviewStatus;
  rating: number;
  text: string;
  createdAt: string;
  updatedAt?: string;
  rejectionReason?: string;
  user?: { username?: string };
  customerName?: string;
  courierName?: string;
  orderNumber?: string;
  source?: DeliverySource;
  target?: string;
  kind?: DeliveryKind;
  criteria?: DeliveryRatings;
  quality?: number;
  courierRating?: number;
  appointment?: { _id: string; trackingCode?: string } | null;
  product?: { title: string; slug: string };
  order?: { _id: string; trackingCode?: string; invoiceNumber?: string };
};
type Stats = { count: number; satisfied: number; low: number; average: number } & Partial<Record<keyof typeof deliveryCriteria, number | null>>;
type ReviewList = { rows: Review[]; total: number; limit: number; pending: Record<Tab, number>; stats?: { official: Stats | null; raw: Stats | null } };
const labels = { product: "نظرات محصولات", delivery: "نظرات پیک", service: "نظرات خدمات" };
const input = "mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-2";
const button = "rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold disabled:opacity-50";
const number = (value: number) => value.toLocaleString("fa-IR", { maximumFractionDigits: 2 });
const date = (value: string) => new Date(value).toLocaleDateString("fa-IR", { timeZone: "Asia/Tehran" });
const score = (value?: number | null) => value == null ? "—" : number(value);

function CourierStats({ title, stats }: { title: string; stats: Stats | null }) {
  const values = [
    ["میانگین امتیاز پیک", score(stats?.average)],
    ["تعداد نظرات", number(stats?.count ?? 0)],
    ["مشتریان راضی (۴ و ۵ ستاره)", stats?.count ? `${number(stats.satisfied / stats.count * 100)}٪` : "—"],
    ["نظرات با امتیاز پایین", number(stats?.low ?? 0)],
    ...Object.entries(deliveryCriteria).map(([key, label]) => [label, score(stats?.[key as keyof typeof deliveryCriteria])]),
  ];
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4">
      <h2 className="mb-3 font-black">{title}</h2>
      <dl className="grid grid-cols-2 gap-3">
        {values.map(([label, value]) => <div key={label} className="rounded-lg bg-slate-50 p-2"><dt className="text-xs text-slate-600">{label}</dt><dd className="mt-1 font-bold">{value}</dd></div>)}
      </dl>
    </section>
  );
}

export default function ReviewsPage() {
  const [tab, setTab] = useState<Tab>("product");
  const [filters, setFilters] = useState({ status: "", from: "", to: "", rating: "", kind: "" });
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ReviewList>();
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [working, setWorking] = useState<string>();
  const [reject, setReject] = useState<string>();
  const [reason, setReason] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ tab, page: String(page) });
    Object.entries(filters).forEach(([key, value]) => { if (value && (key !== "kind" || tab !== "product")) params.set(key, value); });
    setData(undefined);
    setError("");
    void (async () => {
      try {
        const response = await fetch(`/api/admin/reviews?${params}`, { signal: controller.signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        if (!controller.signal.aborted) setData(result);
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "دریافت نظرات ناموفق بود.");
      }
    })();
    return () => controller.abort();
  }, [tab, filters, page, refresh]);

  const filter = (key: keyof typeof filters, value: string) => {
    setFilters((previous) => ({ ...previous, [key]: value }));
    setPage(1);
  };

  const moderate = async (review: Review, status: ReviewStatus) => {
    setWorking(review._id);
    try {
      const response = await fetch("/api/admin/reviews", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: tab, id: review._id, status, revision: review.updatedAt, reason: status === "rejected" ? reason : undefined }),
      });
      const result = await response.json();
      if (response.status === 409) setRefresh((value) => value + 1);
      if (!response.ok) throw new Error(result.error);
      toast.success("وضعیت نظر به‌روز شد.");
      setReject(undefined);
      setRefresh((value) => value + 1);
      window.dispatchEvent(new Event("review-count-changed"));
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : "به‌روزرسانی ناموفق بود.");
    } finally {
      setWorking(undefined);
    }
  };

  return (
    <main dir="rtl" className="mx-auto max-w-6xl space-y-4 text-slate-900">
      <h1 className="text-2xl font-black">مدیریت نظرات</h1>
      <div className="flex flex-wrap gap-2" aria-label="نوع نظر">
        {(Object.keys(labels) as Tab[]).map((value) => <button key={value} type="button" aria-pressed={tab === value}
          className={`${button} ${tab === value ? "bg-teal-700 text-white" : "bg-white"}`}
          onClick={() => { setTab(value); setFilters((previous) => ({ ...previous, kind: "" })); setPage(1); setReject(undefined); }}>
          {labels[value]} {data && `(${number(data.pending[value])} در انتظار بررسی)`}
        </button>)}
      </div>
      <div className="grid grid-cols-2 gap-3 rounded-2xl border border-slate-200 bg-white p-4 text-sm lg:grid-cols-5">
        <label>وضعیت<select className={input} value={filters.status} onChange={(event) => filter("status", event.target.value)}>
          <option value="">همه</option>{reviewStatuses.map((status) => <option key={status} value={status}>{reviewStatusLabels[status]}</option>)}
        </select></label>
        <label>از تاریخ<input type="date" className={input} value={filters.from} onChange={(event) => filter("from", event.target.value)} /></label>
        <label>تا تاریخ<input type="date" className={input} value={filters.to} onChange={(event) => filter("to", event.target.value)} /></label>
        <label>امتیاز<select className={input} value={filters.rating} onChange={(event) => filter("rating", event.target.value)}>
          <option value="">همه</option>{[1, 2, 3, 4, 5].map((rating) => <option key={rating} value={rating}>{number(rating)}</option>)}
        </select></label>
        {tab !== "product" && <label>نوع سفارش<select className={input} value={filters.kind} onChange={(event) => filter("kind", event.target.value)}>
          <option value="">همه</option>{Object.entries(deliveryKinds).filter(([key]) => tab !== "service" || key !== "product").map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>}
      </div>
      {tab === "delivery" && data?.stats && (
        <div className="grid gap-3 md:grid-cols-2">
          <CourierStats title="آمار رسمی نظرات تأییدشده" stats={data.stats.official} />
          <CourierStats title="آمار خام همهٔ نظرات" stats={data.stats.raw} />
          <p className="text-xs text-slate-600 md:col-span-2">بازهٔ تاریخ و نوع سفارش روی آمار اثر دارند.</p>
        </div>
      )}
      {error && <p role="alert" className="text-rose-700">{error}</p>}
      {!data && !error && <p role="status">در حال دریافت نظرات…</p>}
      {data && !data.rows.length && <p>نظری برای نمایش وجود ندارد.</p>}
      {data?.rows.map((review) => {
        const source = review.source ?? (tab === "service" ? "appointment" : "order");
        const target = review.target ?? review.appointment?._id ?? review.order?._id;
        const orderNumber = review.orderNumber ?? review.appointment?.trackingCode ?? review.order?.trackingCode ?? review.order?.invoiceNumber ?? target;
        const low = tab === "delivery" && review.rating <= 2;
        return (
          <article key={review._id} className={`space-y-3 rounded-2xl border bg-white p-4 ${low ? "border-rose-300" : "border-slate-200"}`}>
            <header className="flex flex-wrap items-center gap-2 text-sm">
              <strong>{review.customerName || review.user?.username || "کاربر"}</strong>
              <span>{date(review.createdAt)}</span><span>{number(review.rating)} از ۵ ستاره</span>
              <span className="rounded-full bg-slate-100 px-2 py-1">{reviewStatusLabels[review.status]}</span>
              {low && <span className="rounded-full bg-rose-100 px-2 py-1 font-bold text-rose-800">امتیاز پایین</span>}
            </header>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {review.kind && <span>{deliveryKinds[review.kind]}</span>}
              {review.courierName && <span>پیک {review.courierName}</span>}
              {target && <Link className="font-bold text-teal-800 underline" href={`/dashboard/reviews/order?source=${source}&id=${target}`}>مشاهدهٔ سفارش <bdi>{orderNumber}</bdi></Link>}
              {review.product && <Link className="font-bold text-teal-800 underline" href={`/product/${review.product.slug}`}>{review.product.title}</Link>}
            </div>
            {review.criteria && <dl className="flex flex-wrap gap-3 text-xs">{Object.entries(deliveryCriteria).map(([key, label]) =>
              <div key={key}><dt className="inline">{label} </dt><dd className="inline font-bold">{score(review.criteria?.[key as keyof DeliveryRatings])}</dd></div>)}</dl>}
            {typeof review.quality === "number" && <p className="text-sm">کیفیت خدمات {score(review.quality)} از ۵{review.courierRating ? ` · عملکرد پیک ${score(review.courierRating)} از ۵` : ""}</p>}
            {review.text && <p className="whitespace-pre-wrap break-words leading-7">{review.text}</p>}
            {review.rejectionReason && <p className="whitespace-pre-wrap break-words text-sm text-rose-800"><strong>دلیل رد </strong>{review.rejectionReason}</p>}
            <div className="flex flex-wrap gap-2">
              {review.status !== "approved" && <button className={button} disabled={Boolean(working)} onClick={() => void moderate(review, "approved")}>تأیید نظر</button>}
              {review.status !== "rejected" && <button className={button} disabled={Boolean(working)} onClick={() => { setReject(review._id); setReason(""); }}>رد نظر</button>}
              {review.status === "approved" && <button className={button} disabled={Boolean(working)} onClick={() => void moderate(review, "pending")}>لغو تأیید</button>}
            </div>
            {reject === review._id && <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); void moderate(review, "rejected"); }}>
              <textarea aria-label="دلیل رد نظر" placeholder="دلیل رد (اختیاری)" maxLength={500} className="block w-full max-w-lg rounded-lg border p-2" value={reason} onChange={(event) => setReason(event.target.value)} />
              <div className="flex gap-2"><button type="submit" className={button} disabled={Boolean(working)}>ثبت رد نظر</button>
                <button type="button" className={button} onClick={() => setReject(undefined)}>انصراف</button></div>
            </form>}
          </article>
        );
      })}
      {data && (page > 1 || data.total > data.limit) && <nav aria-label="صفحه‌بندی نظرات" className="flex items-center gap-3">
        <button className={button} disabled={page === 1} onClick={() => setPage(page - 1)}>قبلی</button>
        <span>صفحهٔ {number(page)}</span>
        <button className={button} disabled={page * data.limit >= data.total} onClick={() => setPage(page + 1)}>بعدی</button>
      </nav>}
    </main>
  );
}

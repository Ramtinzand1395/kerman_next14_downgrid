"use client";

import { useEffect, useState } from "react";

const labels: Record<string, string> = {
  pending: "در انتظار ارسال", sent: "پذیرفته‌شده توسط سرویس", delivered: "تحویل‌شده",
  failed: "ناموفق", unknown: "نامشخص", sending: "در حال ارسال",
};
const types: Record<string, string> = {
  OTP: "کد تأیید ورود و ثبت‌نام", PRODUCT_ORDER_CREATED: "ثبت سفارش محصول",
  PRODUCT_ORDER_PAID: "پرداخت سفارش محصول", APPOINTMENT_PAYMENT_READY: "آماده‌سازی پرداخت نوبت",
  APPOINTMENT_STORE_ORDER_CREATED: "ثبت سفارش نوبت", STORE_ORDER_CREATED: "ثبت سفارش حضوری",
  STORE_ORDER_READY: "آماده تحویل سفارش", STORE_ORDER_DELIVERED: "تحویل سفارش",
};
const errors: Record<string, string> = {
  PROVIDER_NOT_CONFIGURED: "پیکربندی سرویس کامل نیست", PROVIDER_REJECTED: "درخواست توسط سرویس رد شد",
  PROVIDER_UNREACHABLE: "ارتباط با سرویس برقرار نشد", PROVIDER_UNCERTAIN: "نتیجه ارسال قابل تأیید نیست",
  TEMPLATE_NOT_CONFIGURED: "الگوی پیامک تنظیم نشده است", PROVIDER_UNAVAILABLE: "سرویس در دسترس نبود",
};
const date = (value?: string | null) => value ? new Date(value).toLocaleString("fa-IR", { timeZone: "Asia/Tehran" }) : "—";
const errorText = (code?: string | null) => code ? errors[code] || code : "—";
const typeText = (type: string) => types[type] || type;

type Attempt = {
  number: number; startedAt: string; finishedAt?: string; status: string;
  providerId?: string; errorCode?: string; providerStatus?: number;
  deliveryStatus?: string; deliveryCheckedAt?: string; deliveredAt?: string;
};
type Sms = {
  id: string; mobile: string; name: string; type: string; template: number | null;
  entity: string; entityId: string; status: string; attempts: number; createdAt: string;
  sentAt?: string; attemptedAt?: string; providerId?: string; providerStatus?: number;
  errorCode?: string; deliveredAt?: string; deliveryCheckedAt?: string; history: Attempt[];
  hasOriginalPayload: boolean; canRetry: boolean;
};
type Report = {
  items: Sms[]; page: number; pages: number; total: number; successful: number; failed: number;
  types: string[]; deliveryAvailable: boolean;
};
const inputClass = "min-h-10 rounded-xl border border-slate-300 bg-white px-3 text-sm";

export default function SmsManagement() {
  const [filters, setFilters] = useState({ mobile: "", status: "", type: "", from: "", to: "" });
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [report, setReport] = useState<Report>();
  const [active, setActive] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    const timer = setTimeout(async () => {
      try {
        const query = new URLSearchParams({ ...filters, page: String(page) });
        const response = await fetch(`/api/admin/notifications/sms?${query}`, { signal: controller.signal, cache: "no-store" });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "گزارش دریافت نشد.");
        if (!controller.signal.aborted) setReport(body.data);
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "گزارش دریافت نشد.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [filters, page, revision]);

  function changeFilter(key: keyof typeof filters, value: string) {
    setFilters(previous => ({ ...previous, [key]: value }));
    setPage(1);
    setActive(undefined);
  }

  async function act(item: Sms, retry: boolean) {
    if (busy) return;
    if (retry) {
      const duplicateNotice = ["sent", "delivered", "unknown"].includes(item.status)
        ? "\nممکن است گیرنده این پیامک را قبلاً دریافت کرده باشد." : "";
      if (!window.confirm(`همان پیامک قبلی دوباره به ${item.mobile} ارسال شود؟${duplicateNotice}`)) return;
    }
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/admin/notifications/sms/${item.id}`, {
        method: retry ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        ...(retry && { body: JSON.stringify({ action: "retry", confirm: true, attempts: item.attempts }) }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "عملیات انجام نشد.");
      setRevision(value => value + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "عملیات انجام نشد.");
    } finally { setBusy(false); }
  }

  return <section dir="rtl" className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-xl font-black text-slate-900">مدیریت پیامک‌ها</h2>
      <button type="button" className="rounded-xl border px-3 py-2 text-sm font-bold" onClick={() => setRevision(value => value + 1)}>به‌روزرسانی</button>
    </header>
    <div className="grid gap-3 sm:grid-cols-3">
      <div className="rounded-xl bg-slate-50 p-4">تعداد نتایج <strong className="block text-xl">{report?.total.toLocaleString("fa-IR") ?? "—"}</strong></div>
      <div className="rounded-xl bg-emerald-50 p-4 text-emerald-900">ارسال موفق <strong className="block text-xl">{report?.successful.toLocaleString("fa-IR") ?? "—"}</strong></div>
      <div className="rounded-xl bg-rose-50 p-4 text-rose-900">ناموفق <strong className="block text-xl">{report?.failed.toLocaleString("fa-IR") ?? "—"}</strong></div>
    </div>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
      <label className="grid gap-1 text-xs font-bold">شماره موبایل<input className={inputClass} dir="ltr" type="tel" value={filters.mobile} onChange={event => changeFilter("mobile", event.target.value)} placeholder="09..." /></label>
      <label className="grid gap-1 text-xs font-bold">وضعیت<select className={inputClass} value={filters.status} onChange={event => changeFilter("status", event.target.value)}>
        <option value="">همه</option>{Object.entries(labels).filter(([key]) => key !== "sending").map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label className="grid gap-1 text-xs font-bold">نوع پیامک<select className={inputClass} value={filters.type} onChange={event => changeFilter("type", event.target.value)}>
        <option value="">همه</option>{report?.types.map(type => <option key={type} value={type}>{typeText(type)}</option>)}
      </select></label>
      <label className="grid gap-1 text-xs font-bold">از تاریخ<input type="date" className={inputClass} value={filters.from} onChange={event => changeFilter("from", event.target.value)} /></label>
      <label className="grid gap-1 text-xs font-bold">تا تاریخ<input type="date" className={inputClass} value={filters.to} onChange={event => changeFilter("to", event.target.value)} /></label>
    </div>
    {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
    {loading && <p role="status" className="text-sm text-slate-500">در حال دریافت گزارش…</p>}
    {!loading && report?.items.length === 0 && <p className="p-4 text-center text-sm text-slate-500">پیامکی پیدا نشد.</p>}
    <div className="space-y-2" aria-busy={loading}>
      {report?.items.map(item => <article key={item.id} className="rounded-xl border border-slate-200 p-3">
        <button type="button" aria-expanded={active === item.id} onClick={() => setActive(active === item.id ? undefined : item.id)}
          className="grid w-full gap-2 text-right text-sm sm:grid-cols-2 lg:grid-cols-4">
          <span><bdi className="font-bold">{item.mobile}</bdi> {item.name}</span>
          <span>{typeText(item.type)}</span>
          <span>{date(item.createdAt)}</span>
          <span className={item.status === "failed" ? "font-bold text-rose-700" : "font-bold text-slate-700"}>{labels[item.status] || item.status} · {item.attempts.toLocaleString("fa-IR")} تلاش</span>
        </button>
        {item.hasOriginalPayload && <div className="mt-3 flex justify-end">
          <button type="button" disabled={busy || loading || !item.canRetry} onClick={() => void act(item, true)} className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">ارسال مجدد</button>
        </div>}
        {active === item.id && <div className="mt-3 space-y-3 border-t pt-3 text-sm">
          <dl className="grid gap-2 sm:grid-cols-2">
            <div>الگو: {item.type === "OTP" ? "کد تأیید (محرمانه)" : item.template ?? "—"}</div>
            <div>رویداد: <bdi>{item.entity} {item.entityId}</bdi></div>
            <div>زمان ارسال: {date(item.sentAt)}</div><div>آخرین تلاش: {date(item.attemptedAt)}</div>
            <div>شناسه سرویس: <bdi>{item.providerId || "—"}</bdi></div>
            <div>پاسخ HTTP: {item.providerStatus ?? "—"}</div>
            <div>آخرین استعلام: {date(item.deliveryCheckedAt)}</div>
            <div>تأیید تحویل: {date(item.deliveredAt)}</div>
            <div className="text-rose-700">خطا: {errorText(item.errorCode)}</div>
          </dl>
          {item.history.length > 0 && <div className="space-y-1 rounded-xl bg-slate-50 p-3">
            <h3 className="mb-2 font-bold">تاریخچه تلاش‌ها</h3>
            {item.history.map(attempt => <p key={attempt.number}>تلاش {attempt.number.toLocaleString("fa-IR")} · {date(attempt.startedAt)} · {labels[attempt.status] || attempt.status}
              {attempt.finishedAt && ` · ${date(attempt.finishedAt)}`}{attempt.providerId && ` · ${attempt.providerId}`}{attempt.errorCode && ` · ${errorText(attempt.errorCode)}`}
              {attempt.deliveryStatus && ` · استعلام: ${labels[attempt.deliveryStatus] || attempt.deliveryStatus}`}{attempt.deliveryCheckedAt && ` · ${date(attempt.deliveryCheckedAt)}`}</p>)}
          </div>}
          <div className="flex flex-wrap gap-2">
            {item.providerId && report.deliveryAvailable && ["sent", "unknown"].includes(item.status) && <button type="button" disabled={busy || loading} onClick={() => void act(item, false)} className="rounded-xl border px-4 py-2 font-bold disabled:opacity-50">استعلام وضعیت تحویل</button>}
          </div>
          {item.status === "unknown" && <p className="text-amber-800">نتیجه ارسال قبلی نامشخص است و گیرنده ممکن است پیامک را دریافت کرده باشد.</p>}
          {!item.hasOriginalPayload && <p className="text-slate-500">{item.type === "OTP" ? "ارسال مجدد کد تأیید قدیمی غیرفعال است." : "اطلاعات لازم برای ارسال دوباره همان پیامک موجود نیست."}</p>}
        </div>}
      </article>)}
    </div>
    {report && <nav aria-label="صفحه‌بندی پیامک‌ها" className="flex items-center justify-between">
      <button type="button" disabled={page <= 1 || loading} onClick={() => setPage(value => value - 1)} className="rounded-xl border px-4 py-2 disabled:opacity-40">قبلی</button>
      <span className="text-sm">{page.toLocaleString("fa-IR")} از {report.pages.toLocaleString("fa-IR")}</span>
      <button type="button" disabled={page >= report.pages || loading} onClick={() => setPage(value => value + 1)} className="rounded-xl border px-4 py-2 disabled:opacity-40">بعدی</button>
    </nav>}
  </section>;
}

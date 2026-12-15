"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarClock, Megaphone, Monitor, Plus, Smartphone } from "lucide-react";
import { campaignStatus } from "@/lib/campaigns/policy";
import { blankCampaign, slotLabels, yaldaDraft } from "@/lib/campaigns/editor";
import { formatTehran } from "@/lib/campaigns/tehran";
import type { AdminCampaign } from "@/lib/campaigns/storefront";
import type { CampaignInput, CampaignPhase } from "@/validations/storefront-campaign";
import CampaignEditor from "./CampaignEditor";
import { buttonClass, primaryClass, Select, type Asset } from "./Fields";

const base = "/api/admin/campaigns";
const status = {
  draft: ["پیش‌نویس", "bg-slate-100 text-slate-800"], ready: ["آماده شروع", "bg-sky-100 text-sky-900"],
  before: ["شمارش معکوس تا شروع", "bg-amber-100 text-amber-900"], active: ["فعال", "bg-emerald-100 text-emerald-900"],
  paused: ["متوقف‌شده", "bg-rose-100 text-rose-900"], ended: ["پایان‌یافته", "bg-slate-200 text-slate-800"],
};
const paths = (id: string) => base + "/" + id;
type Warning = { name: string; slots: string[] };
type Catalog = { products: { id: string; title: string }[]; categories: { slug: string; title: string }[] };
const metricLabels = { impressions: "نمایش بنر", clicks: "کلیک بنر", ctr: "نرخ کلیک", landings: "ورود به لندینگ", signups: "ثبت‌نام منتسب", orders: "سفارش منتسب", sales: "فروش منتسب (تومان)" };
type Metrics = Partial<Record<keyof typeof metricLabels, number>>;
type Result = { item: AdminCampaign; warnings: Warning[] };

async function request<T>(url: string, method = "GET", data?: unknown): Promise<T> {
  const response = await fetch(url, {
    method, cache: "no-store", headers: data ? { "Content-Type": "application/json" } : undefined,
    body: data ? JSON.stringify(data) : undefined,
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.error || "ارتباط با سرویس کمپین برقرار نشد.");
  return result.data;
}

export default function CampaignManager() {
  const [items, setItems] = useState<AdminCampaign[]>([]);
  const [current, setCurrent] = useState<AdminCampaign | null>(null);
  const [value, setValue] = useState<CampaignInput | null>(null);
  const [serverNow, setServerNow] = useState(0);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [catalog, setCatalog] = useState<Catalog>({ products: [], categories: [] });
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [metricsLoading, setMetricsLoading] = useState(false);
  const [warnings, setWarnings] = useState<Warning[]>([]);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [template, setTemplate] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [formKey, setFormKey] = useState(0);
  const [preview, setPreview] = useState(false);
  const [device, setDevice] = useState("desktop");
  const [phase, setPhase] = useState<CampaignPhase>("before");
  const [view, setView] = useState<"home" | "landing">("home");
  const [deletePending, setDeletePending] = useState(false);
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const data = await request<{ items: AdminCampaign[]; serverNow: number }>(base);
    setItems(data.items); setServerNow(data.serverNow);
  }, []);
  const search = useCallback(async (query: string) => {
    try { setCatalog(await request<Catalog>(base + "/catalog?q=" + encodeURIComponent(query))); }
    catch (issue) { setError((issue as Error).message); }
  }, []);
  useEffect(() => {
    void refresh().catch((issue) => setError(issue.message));
    void search("");
    const timer = setInterval(() => setServerNow((now) => now + 1000), 1000);
    return () => clearInterval(timer);
  }, [refresh, search]);

  function select(item: AdminCampaign | null, template = false) {
    const number = ++generation.current;
    setCurrent(item);
    setValue(item ?? (template ? yaldaDraft() : blankCampaign()));
    setWarnings([]); setAssets([]); setMetrics(null); setMetricsLoading(false); setDirty(!item); setTemplate(template);
    setError(""); setMessage(""); setPreview(false); setDeletePending(false);
    setFormKey((key) => key + 1);
    if (!item) return;
    void request<Result>(paths(item.id)).then((result) => {
      if (number === generation.current) { setCurrent(result.item); setWarnings(result.warnings); }
    }).catch((issue) => { if (number === generation.current) setError(issue.message); });
    void request<Asset[]>(paths(item.id) + "/assets").then((result) => {
      if (number === generation.current) setAssets(result);
    }).catch((issue) => { if (number === generation.current) setError(issue.message); });
  }

  function apply(result: Result, notice: string) {
    setCurrent(result.item); setValue(result.item); setWarnings(result.warnings);
    setDirty(false); setMessage(notice); setDeletePending(false);
  }

  async function save() {
    if (!value || busy) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const result = current
        ? await request<Result>(paths(current.id), "PATCH", { revision: current.revision, campaign: value })
        : await request<Result>(base, "POST", value);
      apply(result, "کمپین ذخیره شد.");
      if (!current) {
        setTemplate(false);
        void request<Asset[]>(paths(result.item.id) + "/assets").then(setAssets).catch(() => undefined);
      }
      await refresh();
    } catch (issue) { setError((issue as Error).message); }
    finally { setBusy(false); }
  }

  async function act(action: "publish" | "start" | "pause" | "copy" | "delete") {
    if (!current || busy) return;
    if (action === "delete" && !deletePending) { setDeletePending(true); return; }
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await request<Result & { deleted?: boolean }>(paths(current.id), "POST", { revision: current.revision, action });
      if (result.deleted) { select(null); setValue(null); setMessage("پیش‌نویس حذف شد."); }
      else {
        if (action === "copy") select(result.item);
        if (action === "start") setFormKey((key) => key + 1);
        apply(result, { publish: "زمان‌بندی منتشر شد.", start: "کمپین فعال شد.", pause: "کمپین متوقف شد.", copy: "پیش‌نویس کپی شد.", delete: "" }[action]);
      }
      await refresh();
    } catch (issue) { setError((issue as Error).message); }
    finally { setBusy(false); }
  }

  async function loadMetrics(id: string) {
    const number = generation.current;
    setMetricsLoading(true);
    try {
      const result = await request<{ metrics: Metrics | null }>(paths(id) + "/metrics");
      if (number === generation.current) setMetrics(result.metrics);
    } catch (issue) { if (number === generation.current) setError((issue as Error).message); }
    finally { if (number === generation.current) setMetricsLoading(false); }
  }

  const previewSrc = current ? "/campaign-preview/" + current.id + "?phase=" + phase + "&view=" + view + "&revision=" + current.revision : "";
  return <section className="mx-auto grid max-w-[1440px] gap-5">
    <header className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 md:p-6">
      <div className="flex items-center gap-3"><Megaphone className="text-teal-700" aria-hidden="true" />
        <h1 className="text-xl font-black text-slate-950 md:text-2xl">مدیریت کمپین‌ها</h1>
      </div>
      <div className="flex flex-wrap gap-2">
        {!items.some((item) => item.slug === "yalda") && <button className={buttonClass} type="button" disabled={busy} onClick={() => select(null, true)}>قالب پیش‌نویس شب یلدا</button>}
        <button className={primaryClass + " gap-2"} type="button" disabled={busy} onClick={() => select(null)}><Plus size={16} /> کمپین جدید</button>
      </div>
    </header>
    {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
    {message && <p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900">{message}</p>}
    <div className="grid items-start gap-4 xl:grid-cols-[270px_minmax(0,1fr)]">
      <aside className="rounded-2xl border border-slate-200 bg-white p-3">
        <h2 className="mb-3 flex items-center gap-2 px-2 text-sm font-bold text-slate-700"><CalendarClock size={17} /> فهرست کمپین‌ها</h2>
        {!items.length && <p className="px-2 py-4 text-sm text-slate-500">{serverNow ? "کمپینی ذخیره نشده است." : "در حال دریافت کمپین‌ها…"}</p>}
        <ul className="grid gap-2">
          {items.map((item) => {
            const [label, classes] = status[campaignStatus(item, serverNow)];
            return <li key={item.id}><button type="button" disabled={busy} onClick={() => select(item)}
              aria-current={current?.id === item.id ? "true" : undefined}
              className={"grid w-full gap-2 rounded-xl border p-3 text-start " + (current?.id === item.id ? "border-teal-500 bg-teal-50" : "border-slate-100 hover:border-teal-200")}>
              <b className="break-words text-sm text-slate-900">{item.name}</b>
              <span className={"w-fit rounded-full px-2.5 py-1 text-xs font-bold " + classes}>{label}</span>
              {item.startsAt && <span className="text-xs text-slate-600">شروع {formatTehran(item.startsAt)}</span>}
            </button></li>;
          })}
        </ul>
      </aside>
      {value ? <div className="grid min-w-0 gap-4">
        <div className="rounded-2xl border bg-white p-4">
          <h2 className="mb-3 break-words text-lg font-black">{current?.name || "پیش‌نویس جدید"}</h2>
          <div className="flex flex-wrap gap-2">
            {current && <>
              <button type="button" className={buttonClass} disabled={busy || dirty} onClick={() => setPreview(!preview)}>{preview ? "بستن پیش‌نمایش" : "پیش‌نمایش"}</button>
              <button type="button" className={buttonClass} disabled={busy || dirty} onClick={() => act("copy")}>کپی</button>
              {current.state === "draft" && <button type="button" className={buttonClass + " text-rose-800"} disabled={busy}
                onClick={() => act("delete")}>{deletePending ? "تأیید حذف پیش‌نویس" : "حذف پیش‌نویس"}</button>}
              {current.state !== "published" && <button type="button" className={buttonClass} disabled={busy || dirty} onClick={() => act("publish")}>انتشار زمان‌بندی</button>}
              {campaignStatus(current, serverNow) !== "active" && <button type="button" className={buttonClass} disabled={busy || dirty} onClick={() => act("start")}>شروع فوری</button>}
              {current.state === "published" && campaignStatus(current, serverNow) !== "ended" && <button type="button" className={buttonClass + " text-rose-800"} disabled={busy} onClick={() => act("pause")}>توقف اضطراری</button>}
            </>}
            <button type="submit" form="campaign-form" className={primaryClass} disabled={busy || !dirty}>ذخیره کمپین</button>
          </div>
          {current && dirty && <p className="mt-2 text-xs text-slate-600">برای مشاهده پیش‌نمایش و انتشار، تغییرات را ذخیره کنید.</p>}
        </div>
        {warnings.length > 0 && <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <b>تداخل موقعیت‌های نمایش</b>
          <ul className="mt-2 list-inside list-disc">{warnings.map(({ name, slots }, index) => <li key={index}>{name} — {slots.map((slot) => slotLabels[slot as keyof typeof slotLabels] ?? slot).join("، ")}</li>)}</ul>
          <p className="mt-2">در هر موقعیت و نمایشگر، کمپین با اولویت بالاتر نمایش داده می‌شود.</p>
        </div>}
        {preview && current && <section className="grid gap-3 rounded-2xl border bg-white p-3">
          <div className="flex flex-wrap items-end gap-3">
            <Select label="صفحه پیش‌نمایش" value={view} options={[["home", "صفحه اصلی"], ["landing", "لندینگ"]]} set={setView} />
            <Select label="وضعیت شبیه‌سازی" value={phase} options={[["before", "قبل از شروع"], ["active", "فعال"], ["ended", "پایان‌یافته"]]} set={setPhase} />
            <button type="button" className={buttonClass} onClick={() => setDevice("mobile")} aria-pressed={device === "mobile"}><Smartphone size={16} /> موبایل</button>
            <button type="button" className={buttonClass} onClick={() => setDevice("desktop")} aria-pressed={device === "desktop"}><Monitor size={16} /> دسکتاپ</button>
            <a className={buttonClass} href={previewSrc} target="_blank" rel="noopener noreferrer">باز کردن پیش‌نمایش</a>
          </div>
          <iframe title="پیش‌نمایش کمپین" sandbox="allow-scripts allow-same-origin" className="mx-auto h-[680px] w-full rounded-xl border"
            style={{ maxWidth: device === "mobile" ? 390 : undefined }} src={previewSrc} />
        </section>}
        <form id="campaign-form" className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <fieldset disabled={busy} className="grid min-w-0 gap-3">
            <CampaignEditor key={formKey} value={value} onChange={(v) => { setValue(v); setDirty(true); }} id={current?.id}
              assets={assets} catalog={catalog} search={search} template={template}
              onUpload={(asset) => setAssets((items) => [asset, ...items])} />
          </fieldset>
        </form>
        {current && <details key={current.id} className="rounded-xl border bg-white p-4" onToggle={(event) => {
          if (event.currentTarget.open) void loadMetrics(current.id);
        }}>
          <summary className="cursor-pointer font-bold">آمار و تاریخچه کمپین</summary>
          {metricsLoading ? <p className="my-3 text-sm text-slate-600">در حال دریافت آمار…</p> : metrics ? <dl className="my-3 grid gap-2 sm:grid-cols-3">
            {(Object.keys(metricLabels) as (keyof Metrics)[]).map((key) => metrics[key] !== undefined && <div key={key} className="rounded-xl bg-slate-50 p-3">
              <dt className="text-sm text-slate-600">{metricLabels[key]}</dt>
              <dd className="font-bold">{metrics[key].toLocaleString("fa-IR", { maximumFractionDigits: 2 })}{key === "ctr" && "٪"}</dd>
            </div>)}
          </dl> : <p className="my-3 text-sm text-slate-600">داده قابل نمایش از GA4 برای این کمپین در دسترس نیست.</p>}
          <ul className="grid gap-2 text-sm text-slate-700">
            {current.audit?.slice(-10).reverse().map((entry, i) => <li key={i}>{formatTehran(String(entry.at))} — {entry.action}</li>)}
          </ul>
        </details>}
      </div> : <div className="rounded-2xl border bg-white px-5 py-12 text-center text-slate-600">برای شروع یک کمپین بسازید یا از فهرست انتخاب کنید.</div>}
    </div>
  </section>;
}

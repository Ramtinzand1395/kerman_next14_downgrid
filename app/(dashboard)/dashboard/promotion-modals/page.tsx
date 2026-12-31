"use client";

import Link from "@/app/components/navigation/NavigationFeedback";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { toast } from "react-toastify";
import { apiFetch } from "@/lib/loyalty/ui";
import { PRODUCT_IMAGE_ACCEPT, uploadCloudinaryImage } from "@/helpers/uploadCloudinaryImage";
import { ImagePlus, Eye, X } from "lucide-react";
import { AppearanceEditor, LivePreview, TemplatePicker } from "./PromotionDesigner";
import PromotionSurface from "@/app/(public)/components/PromotionSurface";
import type { PromotionOffer } from "@/lib/promotions/policy";

type CouponOption = {
  _id: string; code: string; title?: string; type: "percent" | "fixed"; value: number;
  minPurchaseAmount?: number; maxDiscountAmount?: number; products?: string[];
  categories?: string[]; expiresAt?: string; isActive?: boolean;
};
import { pages, formats, kinds, audiences, defaultStrip, currentFormat } from "@/lib/promotions/policy";

type Options = {
  pages?: string[];
  strip?: typeof defaultStrip;
  format?: keyof typeof formats;
  kind?: keyof typeof kinds;
  audience?: keyof typeof audiences;
  targets?: string[];
  startsAt?: string | null;
  endsAt?: string | null;
  maxViews?: number;
  repeatMinutes?: number;
  banner?: string;
  dismissible?: boolean;
};

type Form = Options & {
  name: string; title: string; body: string; ctaLabel: string; ctaHref: string;
  dismissLabel: string; coupon: string; isActive: boolean; priority: number;
};
type Item = Omit<Form, "coupon"> & { _id: string; coupon: CouponOption | null;
  stats?: { views: number; viewers: number; clicks: number; closes: number;
    mobile: number; mobileClicks: number; mobileCloses: number; pages: Record<string, number> } };
const empty: Form = {
  pages: ["/"], strip: defaultStrip, format: "popup", kind: "ad", audience: "all", dismissible: true,
  name: "", title: "یه تغییر کوچیک برای اتاقت", body: "",
  ctaLabel: "تابلوها رو ببین", ctaHref: "/category/gaming-wall-art",
  dismissLabel: "فعلاً نه", coupon: "", isActive: false, priority: 0,
};
const input = "w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100";

function formOf(item: Item): Form {
  return {
    pages: item.pages, strip: { ...defaultStrip, ...item.strip }, format: currentFormat(item.format), kind: item.kind, startsAt: item.startsAt, endsAt: item.endsAt,
    audience: item.audience, targets: item.targets, banner: item.banner,
    maxViews: item.maxViews, repeatMinutes: item.repeatMinutes, dismissible: item.dismissible,
    name: item.name, title: item.title, body: item.body, ctaLabel: item.ctaLabel,
    ctaHref: item.ctaHref, dismissLabel: item.dismissLabel, coupon: item.coupon?._id ?? "",
    isActive: item.isActive, priority: item.priority };
}

export default function PromotionModalsPage() {
  const [tab, setTab] = useState(0);
  const [status, setStatus] = useState("");
  const [kind, setKind] = useState("");
  const [date, setDate] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const [coupons, setCoupons] = useState<CouponOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [form, setForm] = useState<Form>(empty);
  const [editing, setEditing] = useState<Item | null>(null);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [preview, setPreview] = useState<PromotionOffer | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const result = await apiFetch<{ items: Item[]; coupons: CouponOption[] }>("/api/admin/promotion-modals");
    if (result.ok && result.data) {
      setItems(result.data.items); setCoupons(result.data.coupons); setLoadError("");
    } else setLoadError(result.error || "پیام‌ها دریافت نشدند. دوباره تلاش کن.");
    setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const strip = { ...defaultStrip, ...form.strip };
  const isBar = form.format === "bar";
  function changeStrip(values: Partial<typeof defaultStrip>) {
    setForm({ ...form, strip: { ...strip, ...values } });
  }

  async function uploadBanner(file?: File) {
    if (!file || uploading) return;
    setUploading(true);
    try {
      const url = await uploadCloudinaryImage(file);
      setForm(previous => ({ ...previous, banner:url }));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "بارگذاری تصویر ناموفق بود.");
    } finally {
      setUploading(false);
    }
  }

  function openEditor() {
    setTab(0);
    document.getElementById("promotion-editor")?.scrollIntoView({block:"start"});
  }

  function reset() { setTab(0); setEditing(null); setForm({ ...empty }); }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || uploading) return;
    const editor = event.currentTarget as HTMLFormElement;
    if (!editor.checkValidity()) {
      requestAnimationFrame(() => editor.reportValidity());
      return;
    }
    if (form.pages && !form.pages.some(path => path.trim())) { setTab(2); toast.error("حداقل یک مسیر وارد کنید."); return; }
    if (form.startsAt && form.endsAt && Date.parse(form.startsAt) >= Date.parse(form.endsAt)) {
      setTab(2);
      toast.error("پایان نمایش باید بعد از شروع باشد.");
      return;
    }
    if (!isBar && form.banner && !/^(?:https:\/\/[^\s\\]+|\/(?!\/)[^\s\\?#]+)$/.test(form.banner)) {
      setTab(0);
      toast.error("نشانی تصویر باید مسیر داخلی یا لینک HTTPS باشد.");
      return;
    }
    setSaving(true);
    const result = await apiFetch(`/api/admin/promotion-modals${editing ? `/${editing._id}` : ""}`, {
      method: editing ? "PATCH" : "POST", body: JSON.stringify({ ...form, banner: isBar ? "" : form.banner, pages: form.pages?.map(path => path.trim()).filter(Boolean) }),
    });
    if (result.ok) { toast.success("پیام ذخیره شد."); reset(); await load(); }
    else toast.error(result.error || "ذخیره نشد. دوباره تلاش کن.");
    setSaving(false);
  }
  async function toggle(item: Item) {
    if (busyId) return;
    setBusyId(item._id);
    const result = await apiFetch(`/api/admin/promotion-modals/${item._id}`, {
      method: "PATCH", body: JSON.stringify({ ...formOf(item), isActive: !item.isActive }),
    });
    if (result.ok) { await load(); if (editing?._id === item._id) reset(); }
    else toast.error(result.error || "وضعیت تغییر نکرد.");
    setBusyId(null);
  }
  async function remove(item: Item) {
    if (busyId) return;
    setBusyId(item._id);
    const result = await apiFetch(`/api/admin/promotion-modals/${item._id}`, { method: "DELETE" });
    if (result.ok) { if (editing?._id === item._id) reset(); setDeleteId(null); await load(); }
    else toast.error(result.error || "پیام حذف نشد.");
    setBusyId(null);
  }
  const selectedCoupon = coupons.find((coupon) => coupon._id === form.coupon)
    ?? (editing?.coupon?._id === form.coupon ? editing.coupon : null);

  function showPreview() {
    if (!form.title.trim() || !form.body.trim()) {
      setTab(0);
      toast.info("عنوان و متن را کامل کن."); return;
    }
    if (!/^\/(?!\/)/.test(form.ctaHref) || /[\\\u0000-\u0020]/.test(form.ctaHref)) {
      toast.error("آدرس دکمه باید یک مسیر داخلی سایت باشد."); return;
    }
    setPreview({ ...draft, banner: isBar ? undefined : liveOffer.banner });
  }

  function buildPreview(): PromotionOffer {
    const conditions = ["کد رو کپی کن و موقع پرداخت، تخفیفت رو بگیر."];
    if (selectedCoupon?.minPurchaseAmount) conditions.push(`حداقل خرید: ${selectedCoupon.minPurchaseAmount.toLocaleString("fa-IR")} تومان.`);
    if (selectedCoupon?.maxDiscountAmount) conditions.push(`سقف تخفیف: ${selectedCoupon.maxDiscountAmount.toLocaleString("fa-IR")} تومان.`);
    return { id: "preview", title: form.title, body: form.body, code: selectedCoupon?.code ?? "", format: form.format, strip, kind: form.kind, banner: form.banner, dismissible: form.dismissible,
      ctaLabel: form.ctaLabel, ctaHref: form.ctaHref, dismissLabel: form.dismissLabel,
      discountLabel: !selectedCoupon ? "" : selectedCoupon.type === "percent" ? `${selectedCoupon.value.toLocaleString("fa-IR")}٪ تخفیف` : `${selectedCoupon.value.toLocaleString("fa-IR")} تومان تخفیف`,
      conditions: selectedCoupon ? conditions : [], expiresAt: null };
  }

  const draft = buildPreview();
  const liveOffer = {
    ...draft,
    title: form.title || "عنوان پیام",
    body: form.body || "متن پیام شما اینجا نمایش داده می‌شود.",
    ctaLabel: form.ctaLabel || "مشاهده",
    ctaHref: "/",
    banner: form.banner && /^(?:https:\/\/|\/(?!\/))/.test(form.banner) ? form.banner : undefined,
  };

  return (
    <div className="space-y-6 p-4 text-slate-900 md:p-6" dir="rtl">
      <header id="promotion-editor" className="flex scroll-mt-20 flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-black tracking-tight">پیام‌های تبلیغاتی</h1>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <Link href="/dashboard/loyalty" className="text-slate-600 hover:text-blue-700">کدهای باشگاه مشتریان</Link>
          <a href="#messages" className="rounded-xl border border-slate-200 bg-white px-4 py-2 font-bold">همه پیام‌ها · {items.length.toLocaleString("fa-IR")}</a>
        </div>
      </header>
      {loadError && <div role="alert" className="rounded-xl bg-red-50 p-4 text-sm text-red-800">{loadError}<button onClick={() => { void load(); }} className="mr-3 underline">تلاش دوباره</button></div>}
      <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(380px,0.86fr)_minmax(0,1.14fr)]">
        <form onSubmit={save} noValidate className="min-w-0 space-y-5 rounded-3xl border border-slate-200 bg-white p-4 shadow-sm md:p-5" onInvalidCapture={event => {
          const field = event.target as HTMLInputElement;
          if (field !== field.form?.querySelector(":invalid")) return;
          const part = field.closest<HTMLElement>("[data-part]")?.dataset.part;
          if (part != null) setTab(Number(part));
        }}>
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-black">{editing ? "ویرایش پیام" : "ساخت پیام"}</h2>
            <span className={"rounded-full px-3 py-1 text-xs " + (form.isActive ? "bg-emerald-50 text-emerald-800" : "bg-slate-100 text-slate-600")}>{form.isActive ? "فعال" : "پیش‌نویس"}</span>
          </div>
          <TemplatePicker format={form.format ?? "popup"} choose={format => {
            if (form.format === format) return;
            const size = format === "float" ? { panelWidth:352, panelHeight:280 } : { panelWidth:448, panelHeight:540 };
            setForm({...form,format,strip:{...strip,...size}});
          }} />
          <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1 text-sm font-bold text-slate-500">
            {["محتوا","طراحی","انتشار"].map((label,index) => <button key={label} type="button" aria-pressed={tab === index}
              className="min-h-10 rounded-lg transition aria-pressed:bg-white aria-pressed:text-blue-800 aria-pressed:shadow-sm"
              onClick={() => setTab(index)}>{label}</button>)}
          </div>
          <div hidden={tab !== 0} data-part="0" className="space-y-4">
          <label className="block space-y-1 text-sm">نام داخلی<input required maxLength={80} className={input} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /><span className="text-xs text-slate-500">فقط در پنل نمایش داده می‌شود.</span></label>
          <label className="block space-y-1 text-sm">عنوان پیام<input required maxLength={100} className={input} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
          <label className="block space-y-1 text-sm">متن پیام<span className="float-left text-xs tabular-nums text-slate-500">{form.body.length.toLocaleString("fa-IR")} / ۸۰۰</span><textarea required maxLength={800} rows={3} className={input} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} /></label>
          <label className="block space-y-1 text-sm">کد باشگاه مشتریان<select className={input} value={form.coupon} onChange={(e) => setForm({ ...form, coupon: e.target.value })}>
            <option value="">بدون کد تخفیف</option>
            {editing?.coupon && !coupons.some((c) => c._id === editing.coupon?._id) && <option value={editing.coupon._id}>{editing.coupon.code} — کد فعلی</option>}
            {coupons.map((coupon) => <option key={coupon._id} value={coupon._id}>{coupon.code}{coupon.title ? ` — ${coupon.title}` : ""}</option>)}
          </select><span className="text-xs leading-6 text-slate-500">فقط کدهایی که سقف استفاده هر کاربرشان ۱ است قابل انتخاب‌اند. مبلغ، شرایط و اعتبار از خود کد خوانده می‌شود.</span></label>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-sm">متن دکمه<input required maxLength={50} className={input} value={form.ctaLabel} onChange={(e) => setForm({ ...form, ctaLabel: e.target.value })} /></label>
            {form.format === "popup" && <label className="block space-y-1 text-sm">متن بستن<input required maxLength={40} className={input} value={form.dismissLabel} onChange={(e) => setForm({ ...form, dismissLabel: e.target.value })} /></label>}
          </div>
          <label className="block space-y-1 text-sm">صفحه مقصد دکمه<input required maxLength={300} dir="ltr" className={input} value={form.ctaHref} onChange={(e) => setForm({ ...form, ctaHref: e.target.value })} /></label>

            {!isBar && <div className="space-y-2 rounded-xl border border-dashed border-slate-300 p-3 text-sm">
              <div className="flex items-center justify-between gap-3">
                <label className="relative flex min-h-11 cursor-pointer items-center gap-2 rounded-lg bg-blue-50 px-3 font-bold text-blue-800 focus-within:ring-2">
                  <ImagePlus size={18}/>{uploading ? "در حال بارگذاری…" : form.banner ? "تغییر تصویر" : "افزودن تصویر"}
                  <input aria-label="انتخاب تصویر پیام" type="file" accept={PRODUCT_IMAGE_ACCEPT} disabled={uploading || saving}
                    className="absolute inset-0 w-full cursor-pointer opacity-0" onChange={event => {
                      void uploadBanner(event.target.files?.[0]);
                      event.target.value="";
                    }} />
                </label>
                {form.banner && <button type="button" disabled={uploading} className="flex items-center gap-1 text-xs text-red-700" onClick={() => setForm({...form,banner:""})}><X size={15}/>حذف تصویر</button>}
              </div>
              <details><summary className="cursor-pointer text-xs leading-7 text-slate-600">استفاده از نشانی تصویر</summary>
                <input dir="ltr" aria-label="نشانی تصویر" disabled={uploading} className={input} value={form.banner ?? ""} placeholder="https://"
                  onChange={e => setForm({...form,banner:e.target.value.trim()})} />
              </details>
            </div>}
          </div>
          <div hidden={tab !== 1} data-part="1">
            <AppearanceEditor format={form.format ?? "popup"} value={strip} change={changeStrip} />
          </div>
          <div hidden={tab !== 2} data-part="2" className="space-y-4 text-sm">
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              {([["kind","نوع پیام",kinds],["audience","مخاطب",audiences]] as const).map(([field,label,choices]) =>
                <label key={field}>{label}<select className={input} value={form[field] ?? Object.keys(choices)[0]} onChange={event => setForm({...form,[field]:event.target.value})}>
                  {Object.entries(choices).map(([key,title]) => <option key={key} value={key}>{title}</option>)}
                </select></label>)}
            </div>
            {form.audience === "selected" && <label>شناسه کاربران، با ویرگول
              <input dir="ltr" required className={input} value={form.targets?.join(",") ?? ""}
                onChange={event => setForm({...form, targets:event.target.value.split(/[,،]/).map(id => id.trim())})} /></label>}
            <label className="block font-bold">مسیر صفحات هدف
              <textarea dir="ltr" rows={3} className={input + " mt-2 font-mono"} placeholder={"/products\n/product/*\n/cart?step=3"}
                value={form.pages?.join("\n") ?? ""}
                onChange={event => setForm({...form,pages:event.target.value.split(/[\n,،]/)})} />
            </label>
            <p className="text-xs leading-6 text-slate-600">هر مسیر را در یک خط بنویسید. برای صفحه اصلی <bdi dir="ltr">/</bdi>، برای همه محصولات <bdi dir="ltr">{"/product/*"}</bdi> و برای همه صفحات مجاز <bdi dir="ltr">{"/*"}</bdi> وارد کنید.</p>


            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              {(["startsAt","endsAt"] as const).map(key => <label key={key}>{key === "startsAt" ? "شروع" : "پایان"} به وقت دستگاه
                <input type="datetime-local" className={input} value={localTime(form[key])}
                  onChange={e => setForm({...form,[key]:e.target.value ? new Date(e.target.value).toISOString() : null})} /></label>)}
              {(["maxViews","repeatMinutes"] as const).map(key => <label key={key}>{key === "maxViews" ? "سقف نمایش هر نفر (۰ نامحدود)" : "فاصله به دقیقه (۰ یک‌بار در نشست)"}
                <input type="number" min={0} required className={input} value={form[key] ?? 0}
                  onChange={e => setForm({...form,[key]:Number(e.target.value)})} /></label>)}
            </div>
            {form.format !== "popup" && <label className="flex gap-2"><input type="checkbox" checked={form.dismissible ?? true} onChange={e => setForm({...form,dismissible:e.target.checked})} />کاربر بتواند پیام را ببندد</label>}
          <label className="block space-y-1 text-sm">اولویت نمایش<input type="number" min={0} max={100} required className={input} value={form.priority} onChange={(e) => setForm({ ...form, priority: Number(e.target.value) })} /><span className="text-xs text-slate-500">اگر چند پیشنهاد معتبر باشد، عدد بزرگ‌تر زودتر نمایش داده می‌شود.</span></label>
          <label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} />نمایش در سایت فعال باشد</label>
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
            <button type="submit" disabled={saving || uploading || loading || !!loadError} className="min-h-11 flex-1 rounded-xl bg-blue-700 px-5 text-sm font-bold text-white disabled:opacity-50">{saving ? "در حال ذخیره…" : "ذخیره پیام"}</button>
            <button type="button" onClick={() => document.getElementById("design-preview")?.scrollIntoView({block:"start"})}
              className="flex min-h-11 items-center gap-1 rounded-xl border px-3 text-sm lg:hidden"><Eye size={16}/>مشاهده</button>
            {tab < 2 && <button type="button" className="min-h-11 rounded-xl border border-slate-200 px-4 text-sm font-bold" onClick={() => setTab(tab+1)}>{tab === 0 ? "طراحی پیام" : "تنظیم انتشار"}</button>}
            {editing && <button type="button" disabled={uploading || saving} onClick={reset} className="min-h-11 px-3 text-sm">انصراف</button>}
          </div>
        </form>
        <LivePreview offer={liveOffer} expand={showPreview} />
      </div>
        <section id="messages" className="scroll-mt-20 space-y-3" aria-label="فهرست پیام‌ها">
          <h2 className="text-lg font-bold">پیام‌های ساخته‌شده</h2>
          <div className="grid gap-2 sm:grid-cols-3">
            <select className={input} aria-label="وضعیت" value={status} onChange={e => setStatus(e.target.value)}>
              <option value="">همه وضعیت‌ها</option>{["در حال اجرا","زمان‌بندی‌شده","پایان‌یافته","غیرفعال"].map(value => <option key={value}>{value}</option>)}
            </select>
            <select className={input} aria-label="نوع" value={kind} onChange={e => setKind(e.target.value)}>
              <option value="">همه انواع</option>{Object.entries(kinds).map(([key,title]) => <option key={key} value={key}>{title}</option>)}
            </select>
            <input aria-label="تاریخ نمایش" type="date" className={input} value={date} onChange={e => setDate(e.target.value)} />
          </div>
          {loading ? <p role="status" className="p-4 text-sm">در حال دریافت پیام‌ها…</p> : !items.length && !loadError ? <p className="rounded-xl bg-white p-5 text-sm text-slate-500">هنوز پیامی ساخته نشده.</p> : null}
          {items.filter(item => (!status || stateOf(item) === status) && (!kind || (item.kind ?? "ad") === kind)
            && (!date || (localTime(item.startsAt).slice(0,10) <= date && (!item.endsAt || localTime(item.endsAt).slice(0,10) >= date)))).map((item) => <article key={item._id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-bold">{item.name}</h3><span className={`rounded-full px-3 py-1 text-xs ${item.isActive ? "bg-emerald-50 text-emerald-800" : "bg-slate-100 text-slate-600"}`}>{stateOf(item)}</span></div>
            <p className="mt-3 text-sm font-semibold">{item.title}</p><p className="mt-1 whitespace-pre-line text-sm leading-7 text-slate-600">{item.body}</p>
            <p className="my-2 break-words text-sm text-blue-800">{kinds[item.kind ?? "ad"]} · {formats[currentFormat(item.format)]} · {item.pages?.map(key => pages[key as keyof typeof pages] ?? key).join("، ") ?? "عمومی"}</p>
            <details className="rounded-xl bg-slate-50 p-3 text-sm leading-7">
              <summary className="cursor-pointer">گزارش عملکرد · {item.stats?.views ?? 0} نمایش</summary>
              {item.stats ? <>
                <p>{item.stats.viewers} بیننده · {item.stats.clicks} کلیک · {item.stats.closes} بستن · نرخ کلیک {((100 * item.stats.clicks) / item.stats.views).toFixed(2)}٪</p>
                <p>موبایل (نمایش، کلیک، بستن) {item.stats.mobile}، {item.stats.mobileClicks}، {item.stats.mobileCloses}</p>
                <p>دسکتاپ (نمایش، کلیک، بستن) {item.stats.views-item.stats.mobile}، {item.stats.clicks-item.stats.mobileClicks}، {item.stats.closes-item.stats.mobileCloses}</p>
                {Object.entries(item.stats.pages).map(([key,count]) => <p key={key}>{pages[key as keyof typeof pages]} · {count} نمایش</p>)}
              </> : "هنوز نمایشی ثبت نشده است."}
            </details>
            <button type="button" className="my-2 rounded-xl bg-cyan-50 p-3 text-sm text-cyan-900" onClick={() => {
              if (uploading || saving) return;
              setEditing(null);
              setForm({...formOf(item),name:item.name.slice(0,74)+" (کپی)",isActive:false});
              openEditor();
            }}>ساخت کپی</button>
            <p className="mt-3 text-xs text-slate-500">کد: <span dir="ltr">{item.coupon?.code ?? "بدون کد"}</span> · اولویت: {item.priority.toLocaleString("fa-IR")}</p>
            <div className="mt-4 flex flex-wrap gap-2 text-sm">
              <button disabled={!!busyId || uploading} onClick={() => { setEditing(item); setForm(formOf(item)); openEditor(); }} className="min-h-11 rounded-lg border px-3">ویرایش</button>
              <button disabled={!!busyId || uploading} onClick={() => { void toggle(item); }} className="min-h-11 rounded-lg border px-3">{item.isActive ? "غیرفعال کن" : "فعال کن"}</button>
              {deleteId === item._id ? <><button disabled={!!busyId || uploading} onClick={() => { void remove(item); }} className="min-h-11 rounded-lg bg-red-50 px-3 text-red-700">حذف این پیام</button><button onClick={() => setDeleteId(null)} className="min-h-11 px-3">انصراف</button></> : <button disabled={!!busyId || uploading} onClick={() => setDeleteId(item._id)} className="min-h-11 px-3 text-red-700">حذف</button>}
            </div>
          </article>)}
        </section>
      {preview?.format === "bar" && <div className="fixed inset-x-0 top-0 z-[100] bg-white shadow-lg">
        <PromotionSurface offer={preview} preview click={() => setPreview(null)} close={() => setPreview(null)} />
        <button type="button" className="m-2 p-2 text-sm" onClick={() => setPreview(null)}>پایان پیش‌نمایش</button>
      </div>}
      {preview?.format === "float" && <button type="button" onClick={() => setPreview(null)} className="fixed inset-x-0 top-0 z-[100] bg-slate-950 p-3 text-center text-sm text-white">پایان پیش‌نمایش ×</button>}
      {preview && preview.format !== "bar" && <PromotionSurface offer={preview} preview click={() => setPreview(null)} close={() => setPreview(null)} />}
    </div>
  );
}

function localTime(value?: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0,16);
}

function stateOf(item: Item) {
  if (!item.isActive) return "غیرفعال";
  if (item.endsAt && Date.parse(item.endsAt) <= Date.now()) return "پایان‌یافته";
  if (item.startsAt && Date.parse(item.startsAt) > Date.now()) return "زمان‌بندی‌شده";
  return "در حال اجرا";
}

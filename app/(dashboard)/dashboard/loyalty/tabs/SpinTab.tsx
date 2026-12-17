"use client";
// app/(dashboard)/dashboard/loyalty/tabs/SpinTab.tsx
// مدیریت جوایز گردونه شانس: عنوان، نوع، مقدار و وزن احتمال
import ProductImage from "@/app/components/ProductImage";
import { PRODUCT_IMAGE_ACCEPT, uploadCloudinaryImage } from "@/helpers/uploadCloudinaryImage";
import { formatTehran, parseTehran } from "@/lib/campaigns/tehran";
import MoneyInput from "@/app/components/forms/MoneyInput";
import { useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import { Plus } from "lucide-react";
import { apiFetch, faNum, SPIN_PRIZE_TYPE_FA } from "@/lib/loyalty/ui";
import { SpinPrizeType, SPIN_PRIZE_TYPES } from "@/types/loyalty";
import {
  AdminTable,
  Field,
  inputCls,
  Modal,
  RowActions,
  SubmitButton,
  Td,
  Toggle,
} from "../components";

interface Prize {
  _id: string;
  title: string;
  type: SpinPrizeType;
  value: number;
  weight: number;
  order: number;
  isActive: boolean;
  coupon?: string | null;
  winText?: string;
  expiryHours?: number;
  expiresAt?: string | null;
}

type SpinSettings = { enabled: boolean; banner: { url: string | null; enabled: boolean } };
type CouponOption = { _id: string; code: string; title?: string; isActive: boolean };

function CouponSelect({ id, onChange }: { id: string | null; onChange: (id: string | null) => void }) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<{ items: CouponOption[]; pages: number }>();
  const [selected, setSelected] = useState<CouponOption>();
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const params = new URLSearchParams({ search, page: String(page) });
      const response = await apiFetch<{ items: CouponOption[]; pages: number }>(
        "/api/admin/loyalty/coupons?" + params, { signal: controller.signal },
      );
      if (!controller.signal.aborted) {
        setResult(response.data);
        if (!response.ok) toast.error(response.error);
      }
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [page, search]);

  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    void apiFetch<CouponOption>("/api/admin/loyalty/coupons/" + id, { signal: controller.signal }).then(response => {
      if (!controller.signal.aborted && response.ok) setSelected(response.data);
    });
    return () => controller.abort();
  }, [id]);

  return <>
    <Field label="جست‌وجوی کد تخفیف">
      <input className={inputCls} value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} />
    </Field>
    <Field label="کد تخفیف">
      <select className={inputCls} value={id ?? ""} onChange={event => onChange(event.target.value || null)}>
        <option value="">انتخاب کنید</option>
        {id && !result?.items.some(item => item._id === id) &&
          <option value={id}>{selected?._id === id ? selected.code : "کد فعلی"}</option>}
        {result?.items.map(item => <option key={item._id} value={item._id}>
          {item.code} {item.title} {item.isActive ? "" : "(غیرفعال)"}
        </option>)}
      </select>
    </Field>
    {!!result && result.pages > 1 && <div className="flex items-center gap-3 text-sm text-indigo-700">
      <button type="button" disabled={page <= 1} className="disabled:opacity-40" onClick={() => setPage(page - 1)}>قبلی</button>
      {faNum(page)}
      <button type="button" disabled={page >= result.pages} className="disabled:opacity-40" onClick={() => setPage(page + 1)}>بعدی</button>
    </div>}
  </>;
}

const emptyForm = {
  title: "",
  type: "wallet_credit" as SpinPrizeType,
  value: 0,
  weight: 10,
  order: 0,
  isActive: true,
  coupon: null as string | null,
  winText: "",
  expiryUnit: "days" as "days" | "hours" | "date",
  duration: 7,
  expiryDate: "",
};

export default function SpinTab() {
  const [items, setItems] = useState<Prize[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState<null | { id?: string }>(null);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [settings, setSettings] = useState<SpinSettings>();
  const [savingSettings, setSavingSettings] = useState(false);
  const [uploading, setUploading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await apiFetch<Prize[]>("/api/admin/loyalty/spin");
    if (res.ok && res.data) setItems(res.data);
    else if (res.error) toast.error(res.error);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
    void apiFetch<{ spin: SpinSettings }>("/api/admin/loyalty/settings").then(response => {
      if (response.ok && response.data) {
        const { spin } = response.data;
        setSettings({ enabled: spin.enabled, banner: spin.banner ?? { url: null, enabled: false } });
      } else toast.error(response.error);
    });
  }, [load]);

  async function saveSettings(event: React.FormEvent) {
    event.preventDefault();
    if (!settings || savingSettings || uploading) return;
    setSavingSettings(true);
    const response = await apiFetch("/api/admin/loyalty/settings", {
      method: "PATCH", body: JSON.stringify({ spin: settings }),
    });
    setSavingSettings(false);
    if (response.ok) toast.success("تنظیمات گردونه ذخیره شد");
    else toast.error(response.error);
  }

  async function upload(file?: File) {
    if (!file || uploading) return;
    setUploading(true);
    try {
      const url = await uploadCloudinaryImage(file);
      setSettings(current => current && ({ ...current, banner: { ...current.banner, url } }));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "بارگذاری بنر انجام نشد");
    } finally {
      setUploading(false);
    }
  }

  const totalWeight = (items ?? [])
    .filter((p) => p.isActive)
    .reduce((s, p) => s + p.weight, 0);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    let expiresAt: string | null = null;
    if (form.type === "wallet_credit" && form.expiryUnit === "date") {
      try {
        expiresAt = parseTehran(form.expiryDate);
        if (!expiresAt) throw new Error("تاریخ انقضا را وارد کنید");
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "تاریخ انقضا نامعتبر است");
        return;
      }
    }
    setSaving(true);
    const payload = {
      title: form.title,
      type: form.type,
      value: Number(form.value) || 0,
      weight: Number(form.weight),
      order: Number(form.order) || 0,
      isActive: form.isActive,
      coupon: form.type === "coupon" ? form.coupon : null,
      winText: form.winText,
      expiresAt,
      expiryHours: form.type === "wallet_credit" && !expiresAt
        ? form.duration * (form.expiryUnit === "days" ? 24 : 1) : undefined,
    };
    const res = modal?.id
      ? await apiFetch(`/api/admin/loyalty/spin/${modal.id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        })
      : await apiFetch("/api/admin/loyalty/spin", {
          method: "POST",
          body: JSON.stringify(payload),
        });
    setSaving(false);
    if (res.ok) {
      toast.success("جایزه گردونه ذخیره شد.");
      setModal(null);
      load();
    } else toast.error(res.error ?? "جایزه گردونه ذخیره نشد؛ دوباره تلاش کنید.");
  };

  const remove = async (id: string) => {
    if (!confirm("جایزه حذف شود؟")) return;
    const res = await apiFetch(`/api/admin/loyalty/spin/${id}`, { method: "DELETE" });
    if (res.ok) {
      toast.success("جایزه از گردونه حذف شد.");
      load();
    } else toast.error(res.error ?? "جایزه حذف نشد؛ دوباره تلاش کنید.");
  };

  return (
    <div className="space-y-4">
      {settings && <form onSubmit={saveSettings} className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
        <Toggle label="گردونه شانس فعال" checked={settings.enabled}
          onChange={enabled => setSettings({ ...settings, enabled })} />
        <fieldset disabled={savingSettings || uploading} className="space-y-3 border-t border-slate-100 pt-3">
          <legend className="font-bold text-slate-800">بنر گردونه شانس</legend>
          <Field label="نشانی تصویر موجود در Cloudinary">
            <input type="url" dir="ltr" className={inputCls} value={settings.banner.url ?? ""}
              onChange={event => setSettings({ ...settings, banner: {
                url: event.target.value || null, enabled: !!event.target.value && settings.banner.enabled,
              } })} />
          </Field>
          <Field label="بارگذاری تصویر بنر">
            <input type="file" accept={PRODUCT_IMAGE_ACCEPT} onChange={event => {
              void upload(event.currentTarget.files?.[0]);
              event.currentTarget.value = "";
            }} />
          </Field>
          {settings.banner.url?.startsWith("https://res.cloudinary.com/") &&
            <ProductImage src={settings.banner.url} alt="پیش‌نمایش بنر گردونه" width={720} height={260}
              className="h-auto max-h-56 w-full rounded-lg object-contain" />}
          <div className="flex flex-wrap items-center gap-4">
            <Toggle label="نمایش بنر" checked={settings.banner.enabled}
              onChange={enabled => {
                if (enabled && !settings.banner.url) { toast.error("ابتدا تصویر بنر را انتخاب کنید"); return; }
                setSettings({ ...settings, banner: { ...settings.banner, enabled } });
              }} />
            {settings.banner.url && <button type="button" className="text-sm text-rose-700"
              onClick={() => setSettings({ ...settings, banner: { url: null, enabled: false } })}>حذف بنر</button>}
          </div>
        </fieldset>
        <SubmitButton loading={savingSettings || uploading} label="ذخیره تنظیمات گردونه" />
      </form>}
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={() => {
            setForm(emptyForm);
            setModal({});
          }}
          className="flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-sm text-white hover:bg-indigo-700"
        >
          <Plus className="h-4 w-4" /> جایزه جدید
        </button>
        <p className="text-xs text-slate-500">
          مجموع وزن فعال: {faNum(totalWeight)} — احتمال هر جایزه = وزن ÷ مجموع وزن
        </p>
      </div>

      <AdminTable
        headers={["عنوان", "نوع", "مقدار", "وزن", "احتمال تقریبی", "ترتیب", "وضعیت", "عملیات"]}
        loading={loading}
        empty={!items || items.length === 0}
      >
        {items?.map((p) => (
          <tr key={p._id}>
            <Td className="font-medium text-slate-800">{p.title}</Td>
            <Td>{SPIN_PRIZE_TYPE_FA[p.type]}</Td>
            <Td>{p.value ? faNum(p.value) : "—"}</Td>
            <Td>{faNum(p.weight)}</Td>
            <Td className="text-xs text-indigo-600">
              {p.isActive && totalWeight > 0
                ? `${((p.weight / totalWeight) * 100).toFixed(1)}٪`
                : "—"}
            </Td>
            <Td>{faNum(p.order)}</Td>
            <Td>
              <span
                className={`rounded-full px-2 py-0.5 text-xs ${
                  p.isActive ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-500"
                }`}
              >
                {p.isActive ? "فعال" : "غیرفعال"}
              </span>
            </Td>
            <Td>
              <RowActions
                onEdit={() => {
                  const hours = p.expiryHours ?? 168;
                  setForm({
                    ...emptyForm, ...p,
                    coupon: p.coupon ?? null, winText: p.winText ?? "",
                    expiryUnit: p.expiresAt ? "date" : hours % 24 === 0 ? "days" : "hours",
                    duration: hours % 24 === 0 ? hours / 24 : hours,
                    expiryDate: formatTehran(p.expiresAt ?? null),
                  });
                  setModal({ id: p._id });
                }}
                onDelete={() => remove(p._id)}
              />
            </Td>
          </tr>
        ))}
      </AdminTable>

      {modal && (
        <Modal title={modal.id ? "ویرایش جایزه" : "جایزه جدید"} onClose={() => setModal(null)}>
          <form onSubmit={submit} className="space-y-3">
            <Field label="عنوان جایزه">
              <input
                required
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                className={inputCls}
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="نوع">
                <select
                  value={form.type}
                  onChange={(e) => setForm({ ...form, type: e.target.value as SpinPrizeType })}
                  className={inputCls}
                >
                  {SPIN_PRIZE_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {SPIN_PRIZE_TYPE_FA[t]}
                    </option>
                  ))}
                </select>
              </Field>
              {(form.type === "wallet_credit" || form.type === "xp") && <Field label={form.type === "wallet_credit" ? "مبلغ اعتبار به تومان" : "مقدار امتیاز"}>
                <MoneyInput
                  min={0}
                  value={form.value}
                  onValueChange={(e) => setForm({ ...form, value: Number(e) })}
                  className={inputCls}
                />
              </Field>}
              <Field label="وزن احتمال">
                <input
                  required
                  type="number"
                  min={0}
                  value={form.weight}
                  onChange={(e) => setForm({ ...form, weight: Number(e.target.value) })}
                  className={inputCls}
                />
              </Field>
              <Field label="ترتیب نمایش روی گردونه">
                <input
                  type="number"
                  value={form.order}
                  onChange={(e) => setForm({ ...form, order: Number(e.target.value) })}
                  className={inputCls}
                />
              </Field>
            </div>
            {form.type === "coupon" && <CouponSelect id={form.coupon}
              onChange={coupon => setForm({ ...form, coupon })} />}
            {form.type === "wallet_credit" && <div className="grid gap-3 sm:grid-cols-2">
              <Field label="انقضای اعتبار">
                <select className={inputCls} value={form.expiryUnit}
                  onChange={event => setForm({ ...form, expiryUnit: event.target.value as typeof form.expiryUnit })}>
                  <option value="hours">ساعت پس از دریافت</option>
                  <option value="days">روز پس از دریافت</option>
                  <option value="date">تاریخ و ساعت مشخص</option>
                </select>
              </Field>
              {form.expiryUnit === "date"
                ? <Field label="تاریخ شمسی و ساعت تهران">
                  <input required dir="ltr" className={inputCls} value={form.expiryDate} placeholder="۱۴۰۵/۰۹/۳۰ ۲۰:۳۰"
                    onChange={event => setForm({ ...form, expiryDate: event.target.value })} />
                </Field>
                : <Field label={form.expiryUnit === "days" ? "تعداد روز" : "تعداد ساعت"}>
                  <input required type="number" min={1} max={form.expiryUnit === "days" ? 365 : 8760}
                    className={inputCls} value={form.duration}
                    onChange={event => setForm({ ...form, duration: Number(event.target.value) })} />
                </Field>}
            </div>}
            <Field label="متن برنده شدن">
              <textarea className={inputCls} maxLength={1000} value={form.winText}
                onChange={event => setForm({ ...form, winText: event.target.value })} />
            </Field>
            <p dir="ltr" className="break-all text-xs text-slate-500">{"{firstName} {prizeTitle} {amount} {discountCode} {expiresAt}"}</p>
            <Toggle
              checked={form.isActive}
              onChange={(v) => setForm({ ...form, isActive: v })}
              label="فعال"
            />
            <SubmitButton loading={saving} label="ذخیره" />
          </form>
        </Modal>
      )}
    </div>
  );
}

"use client";

import { useState } from "react";
import { bannerSlots, timerSlots, type CampaignInput, type CampaignBanner } from "@/validations/storefront-campaign";
import { blankBanner, blankBlock, blockLabels, slotLabels } from "@/lib/campaigns/editor";
import {
  type Asset, buttonClass, inputClass, Check, ColorField, DateField, NumberField, Panel, Photo, Select, Text,
} from "./Fields";

type Catalog = { products: { id: string; title: string }[]; categories: { slug: string; title: string }[] };
type Editing = { value: CampaignInput; onChange: (input: CampaignInput) => void; id?: string;
  assets: Asset[]; onUpload: (asset: Asset) => void; catalog: Catalog; search: (query: string) => void; template: boolean };
const grid = "grid gap-3 md:grid-cols-2";
const row = "flex flex-wrap gap-x-4 gap-y-1";
const units = [["days", "روز"], ["hours", "ساعت"], ["minutes", "دقیقه"], ["seconds", "ثانیه"]] as const;
const modes = [["replace", "جایگزینی موقت"], ["append", "افزودن به اسلایدر"], ["alongside", "نمایش کنار بنر فعلی"], ["hide", "مخفی کردن موقعیت"]] as const;
const dimensions = {
  slider: ["1320 × 440", "900 × 300"], "home-main": ["792 × 280", "900 × 300"],
  "home-middle": ["1320 × 360", "900 × 360"], category: ["1440 × 360", "900 × 360"],
  mobile: ["900 × 360", "900 × 360"], landing: ["1024 × 360", "900 × 360"],
};

function labeled<T extends string>(keys: readonly T[], labels: Record<T, string>) {
  return keys.map((key) => [key, labels[key]] as const);
}

function Devices({ value, set }: { value: { mobile: boolean; desktop: boolean }; set: (device: "mobile" | "desktop", value: boolean) => void }) {
  return <div className={row}><Check label="نمایش موبایل" value={value.mobile} set={(v) => set("mobile", v)} />
    <Check label="نمایش دسکتاپ" value={value.desktop} set={(v) => set("desktop", v)} /></div>;
}

function move<T>(items: T[], from: number, to: number) {
  const reordered = [...items];
  if (to < 0 || to >= items.length || from < 0 || from >= items.length) return items;
  reordered.splice(to, 0, ...reordered.splice(from, 1));
  return reordered;
}

export default function CampaignEditor({ value, onChange, id, assets, onUpload, catalog, search, template }: Editing) {
  const [drag, setDrag] = useState(-1);
  const [blockType, setBlockType] = useState<CampaignInput["landing"]["blocks"][number]["type"]>("text");
  const [query, setQuery] = useState("");
  const change = <K extends keyof CampaignInput>(key: K, next: CampaignInput[K]) => onChange({ ...value, [key]: next });
  const modify = <K extends "timer" | "colors" | "topBar" | "popup" | "landing">(key: K, next: Partial<CampaignInput[K]>) =>
    change(key, { ...value[key], ...next });
  const bannerChange = (index: number, patch: Partial<CampaignBanner>) =>
    change("banners", value.banners.map((banner, order) => order === index ? { ...banner, ...patch } : banner));
  const bannerMove = (from: number, to: number) => change("banners", move(value.banners, from, to).map((banner, order) => ({ ...banner, order })));
  const blockChange = (index: number, patch: Partial<CampaignInput["landing"]["blocks"][number]>) =>
    modify("landing", { blocks: value.landing.blocks.map((block, order) => order === index ? { ...block, ...patch } : block) });
  const photos = { id, assets, onUpload };
  const { timer, topBar, popup, landing } = value;
  return <>
    <Panel title="تنظیمات عمومی" open>
      <div className={grid}>
        <Text label="نام کمپین" value={value.name} set={(v) => change("name", v)} required />
        <Text label="اسلاگ یکتا" value={value.slug} set={(v) => change("slug", v)} required />
        <Text label="لینک مقصد" value={value.href} set={(v) => change("href", v)} />
        <NumberField label="اولویت کمپین" value={value.priority} set={(v) => change("priority", v)} />
      </div>
      <Text label="توضیحات" value={value.description} set={(v) => change("description", v)} area />
      <p className="text-sm text-slate-600">تاریخ‌ها شمسی و بر اساس ساعت ایران هستند. اسلاگ را با حروف انگلیسی کوچک، رقم و خط تیره وارد کنید.</p>
      <div className={grid}>
        <DateField label="شروع کمپین" value={value.startsAt} set={(v) => {
          if (template && v && !value.startsAt && !value.endsAt) {
            const start = Date.parse(v);
            const day = 86_400_000;
            const advertAt = new Date(start - 2 * day).toISOString();
            onChange({ ...value, startsAt: v, advertAt, endsAt: new Date(start + 7 * day).toISOString(),
              timer: { ...timer, startsAt: advertAt } });
          } else change("startsAt", v);
        }} />
        <DateField key={"end-" + (template && value.endsAt ? "filled" : "")} label="پایان کمپین" value={value.endsAt} set={(v) => change("endsAt", v)} />
        <DateField key={"advert-" + (template && value.advertAt ? "filled" : "")} label="شروع تبلیغات" value={value.advertAt} set={(v) => change("advertAt", v)} />
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        {labeled(["accent", "background", "text"] as const, { accent: "رنگ اصلی", background: "رنگ پس‌زمینه", text: "رنگ متن" })
          .map(([key, label]) => <Text key={key} type="color" label={label} value={value.colors[key]} set={(v) => modify("colors", { [key]: v })} />)}
      </div>
      <Devices value={value} set={change} />
    </Panel>
    <Panel title="تایمر شمارش معکوس">
      <div className={row}>
        <Check label="تایمر فعال" value={timer.enabled} set={(v) => modify("timer", { enabled: v })} />
        <Check label="تا شروع" value={timer.untilStart} set={(v) => modify("timer", { untilStart: v })} />
        <Check label="تا پایان" value={timer.untilEnd} set={(v) => modify("timer", { untilEnd: v })} />
      </div>
      <div className={grid}>
        <Select label="موقعیت نمایش" value={timer.slot} options={labeled(timerSlots, slotLabels)} set={(v) => modify("timer", { slot: v })} />
        <DateField key={"timer-" + (template && timer.startsAt ? "filled" : "")} label="شروع نمایش تایمر" value={timer.startsAt} set={(v) => modify("timer", { startsAt: v })} />
        {labeled(["beforeText", "activeText", "button", "href"] as const, { beforeText: "متن قبل از شروع", activeText: "متن هنگام کمپین", button: "متن دکمه", href: "لینک دکمه" })
          .map(([key, label]) => <Text key={key} label={label} value={timer[key]} set={(v) => modify("timer", { [key]: v })} />)}
        {labeled(["numberColor", "background", "textColor"] as const, { numberColor: "رنگ اعداد", background: "پس‌زمینه تایمر", textColor: "رنگ متن تایمر" })
          .map(([key, label]) => <Text key={key} type="color" label={label} value={timer[key]} set={(v) => modify("timer", { [key]: v })} />)}
      </div>
      <div className={row}>{units.map(([key, label]) => <Check key={key} label={label} value={timer.units.includes(key)}
        set={(v) => modify("timer", { units: v ? [...timer.units, key] : timer.units.filter((unit) => unit !== key) })} />)}</div>
      <Devices value={timer} set={(key, next) => modify("timer", { [key]: next })} />
    </Panel>
    <Panel title="بنرهای کمپین">
      {value.banners.length === 0 && <p className="text-sm text-slate-600">هنوز بنری تعریف نشده است.</p>}
      {value.banners.map((banner, index) => <div key={banner.id} className="grid gap-3 rounded-xl border p-3"
        onDragOver={(event) => { if (drag >= 0) event.preventDefault(); }}
        onDrop={(event) => { if (drag < 0) return; event.preventDefault(); bannerMove(drag, index); setDrag(-1); }}>
        <div className={row}>
          <span draggable onDragStart={(event) => { event.dataTransfer.setData("text/plain", banner.id); setDrag(index); }}
            onDragEnd={() => setDrag(-1)} className="cursor-grab rounded-lg bg-slate-100 px-3 py-2 text-sm" title="برای تغییر ترتیب بکشید">{banner.title || "بنر جدید"} ↕</span>
          <button type="button" className={buttonClass} onClick={() => bannerMove(index, index - 1)} aria-label="انتقال بنر به بالا">↑</button>
          <button type="button" className={buttonClass} onClick={() => bannerMove(index, index + 1)} aria-label="انتقال بنر به پایین">↓</button>
          <button type="button" className={buttonClass} onClick={() => change("banners", value.banners.filter((item) => item.id !== banner.id))}>حذف بنر</button>
        </div>
        <div className={grid}>
          {labeled(["title", "alt", "button", "href"] as const, { title: "عنوان بنر", alt: "متن جایگزین تصویر", button: "متن دکمه", href: "لینک بنر" })
            .map(([key, label]) => <Text key={key} label={label} value={banner[key]} set={(v) => bannerChange(index, { [key]: v })} />)}
          <div className="md:col-span-2">
            <Text label="متن زیر تیتر" value={banner.description ?? ""} area
              set={(description) => bannerChange(index, { description })} />
          </div>
          <Select label="موقعیت بنر" value={banner.slot} options={labeled(bannerSlots, slotLabels)}
            set={(slot) => bannerChange(index, { slot, mode: banner.mode === "append" && slot !== "slider" ? "replace" : banner.mode })} />
          <Select label="نحوه نمایش" value={banner.mode} options={modes.filter(([mode]) => mode !== "append" || banner.slot === "slider")}
            set={(mode) => bannerChange(index, { mode })} />
          {banner.slot === "category" && <Select label="محدود به دسته‌بندی" value={banner.category}
            options={[["", "همه دسته‌بندی‌ها"], ...catalog.categories.map(({ slug, title }) => [slug, title] as const)]}
            set={(category) => bannerChange(index, { category })} />}
          <NumberField label="اولویت بنر" value={banner.priority} set={(priority) => bannerChange(index, { priority })} />
          <DateField label="شروع اختصاصی بنر" value={banner.startsAt} set={(startsAt) => bannerChange(index, { startsAt })} />
          <DateField label="پایان اختصاصی بنر" value={banner.endsAt} set={(endsAt) => bannerChange(index, { endsAt })} />
        </div>
        {banner.mode !== "hide" && <fieldset className="grid gap-3">
          <legend className="mb-2 text-sm font-bold text-slate-900">رنگ‌های بنر</legend>
          <div className={grid}>
            {([
              ["textColor", "رنگ متن بنر", value.colors.text],
              ["ctaBackground", "پس‌زمینه دکمه", banner.slot === "slider" && banner.mode !== "alongside" ? value.colors.accent : "#ffffff"],
              ["ctaTextColor", "رنگ متن دکمه", banner.slot === "slider" && banner.mode !== "alongside" ? value.colors.background : "#020617"],
              ["mobileBackground", "پس‌زمینه زیر تصویر در موبایل", value.colors.background],
            ] as const).map(([field, label, fallback]) => <ColorField key={field}
              label={label} value={banner[field]} fallback={fallback}
              set={(color) => bannerChange(index, { [field]: color })} />)}
          </div>
          <button type="button" className={buttonClass + " w-fit"} onClick={() => bannerChange(index, {
            textColor: undefined, ctaBackground: undefined, ctaTextColor: undefined, mobileBackground: undefined,
          })}>بازگرداندن رنگ‌های پیش‌فرض</button>
        </fieldset>}
        <Check label="بنر فعال" value={banner.enabled} set={(enabled) => bannerChange(index, { enabled })} />
        {banner.mode !== "hide" && <div className={grid}>
          <Photo {...photos} label="تصویر دسکتاپ" value={banner.desktop} dimensions={dimensions[banner.slot][0]} set={(desktop) => bannerChange(index, { desktop })} />
          <Photo {...photos} label="تصویر موبایل" device="mobile" value={banner.mobile} dimensions={dimensions[banner.slot][1]} set={(mobile) => bannerChange(index, { mobile })} />
        </div>}
      </div>)}
      <button type="button" className={buttonClass + " w-fit"} disabled={value.banners.length >= 30}
        onClick={() => change("banners", [...value.banners, { ...blankBanner(crypto.randomUUID()), order: value.banners.length }])}>افزودن بنر</button>
    </Panel>
    <Panel title="نوار اطلاع‌رسانی">
      <div className={row}>{labeled(["enabled", "dismissible", "timer", "before", "active", "animated"] as const, {
        enabled: "نوار فعال", dismissible: "دکمه بستن", timer: "نمایش تایمر", before: "قبل از شروع", active: "هنگام کمپین", animated: "متن متحرک",
      }).map(([key, label]) => <Check key={key} label={label} value={topBar[key]} set={(v) => modify("topBar", { [key]: v })} />)}</div>
      <div className={grid}>
        <Text label="متن نوار" value={topBar.text} set={(text) => modify("topBar", { text })} />
        <Text label="لینک نوار" value={topBar.href} set={(href) => modify("topBar", { href })} />
        <Text type="color" label="رنگ متن نوار" value={topBar.foreground} set={(foreground) => modify("topBar", { foreground })} />
        <Text type="color" label="رنگ پس‌زمینه نوار" value={topBar.background} set={(background) => modify("topBar", { background })} />
        <Select label="آیکون" value={topBar.icon} options={[["none", "بدون آیکون"], ["sparkles", "ستاره"], ["megaphone", "بلندگو"], ["gift", "هدیه"]]}
          set={(icon) => modify("topBar", { icon })} />
      </div>
      <Devices value={topBar} set={(key, next) => modify("topBar", { [key]: next })} />
    </Panel>
    <Panel title="پاپ‌آپ تبلیغاتی">
      <Check label="پاپ‌آپ فعال" value={popup.enabled} set={(enabled) => modify("popup", { enabled })} />
      <div className={grid}>
        {labeled(["title", "body", "button", "href"] as const, { title: "عنوان پاپ‌آپ", body: "توضیحات پاپ‌آپ", button: "متن دکمه", href: "لینک دکمه" })
          .map(([key, label]) => <Text key={key} label={label} value={popup[key]} set={(v) => modify("popup", { [key]: v })} area={key === "body"} />)}
        <NumberField label="تأخیر نمایش (میلی‌ثانیه)" value={popup.delayMs} max={60000} set={(delayMs) => modify("popup", { delayMs })} />
        <NumberField label="سقف نمایش در هر نشست" value={popup.views} min={1} max={10} set={(views) => modify("popup", { views })} />
      </div>
      <div className={grid}>{popup.paths.map((path, index) => <div className="flex items-end gap-2" key={index}>
        <Text label="مسیر صفحه" value={path} set={(v) => modify("popup", { paths: popup.paths.map((item, i) => i === index ? v : item) })} />
        <button type="button" className={buttonClass} onClick={() => modify("popup", { paths: popup.paths.filter((_, i) => i !== index) })}>حذف مسیر</button>
      </div>)}</div>
      <button type="button" className={buttonClass + " w-fit"} onClick={() => modify("popup", { paths: [...popup.paths, "/"] })}>افزودن مسیر صفحه</button>
      <p className="text-xs text-slate-600">بدون مسیر انتخاب‌شده، پاپ‌آپ در صفحات عمومی مجاز نمایش داده می‌شود.</p>
      <Photo {...photos} label="تصویر پاپ‌آپ" value={popup.image} set={(image) => modify("popup", { image })} />
      <Devices value={popup} set={(key, next) => modify("popup", { [key]: next })} />
    </Panel>
    <Panel title="لندینگ و سئو">
      <div className={row}>
        <Check label="لندینگ فعال" value={landing.enabled} set={(enabled) => modify("landing", { enabled })} />
        <Check label="ایندکس توسط موتور جست‌وجو" value={landing.index} set={(index) => modify("landing", { index })} />
      </div>
      <div className={grid}>
        {labeled(["title", "description", "canonical", "archiveText", "redirect"] as const, {
          title: "Meta Title و عنوان صفحه", description: "Meta Description", canonical: "Canonical",
          archiveText: "پیام پایان کمپین", redirect: "لینک هدایت بعد از پایان",
        }).map(([key, label]) => <Text key={key} label={label} value={landing[key]} set={(v) => modify("landing", { [key]: v })} />)}
        <Select label="رفتار پایان کمپین" value={landing.archive} options={[["message", "صفحه آرشیو"], ["redirect", "هدایت به لینک"]]}
          set={(archive) => modify("landing", { archive })} />
      </div>
      <Photo {...photos} label="تصویر اشتراک‌گذاری (Open Graph)" value={landing.ogImage} dimensions="1200 × 630" set={(ogImage) => modify("landing", { ogImage })} />
      {landing.blocks.map((block, index) => <div key={block.id} className="grid gap-3 rounded-xl border p-3">
        <div className={row}>
          <strong className="self-center text-sm">{blockLabels[block.type]}</strong>
          <button type="button" className={buttonClass} onClick={() => modify("landing", { blocks: move(landing.blocks, index, index - 1) })} aria-label="انتقال بلوک به بالا">↑</button>
          <button type="button" className={buttonClass} onClick={() => modify("landing", { blocks: move(landing.blocks, index, index + 1) })} aria-label="انتقال بلوک به پایین">↓</button>
          <button type="button" className={buttonClass} onClick={() => modify("landing", { blocks: landing.blocks.filter((item) => item.id !== block.id) })}>حذف بلوک</button>
        </div>
        <Check label="بلوک فعال" value={block.enabled} set={(enabled) => blockChange(index, { enabled })} />
        {block.type !== "timer" && <div className={grid}>
          <Text label="عنوان بلوک" value={block.title} set={(title) => blockChange(index, { title })} />
          <Text label="لینک بلوک" value={block.href} set={(href) => blockChange(index, { href })} />
          <Text label="محتوا" value={block.body} set={(body) => blockChange(index, { body })} area />
        </div>}
        {(block.type === "image" || block.type === "hero") && <Photo {...photos} label="تصویر بلوک" value={block.image} set={(image) => blockChange(index, { image })} />}
        {block.type === "products" && <>
          <div className="flex flex-wrap items-end gap-2">
            <Text label="جست‌وجوی محصول" value={query} set={setQuery} />
            <button type="button" className={buttonClass} onClick={() => search(query)}>جست‌وجو</button>
          </div>
          <select aria-label="افزودن محصول" value="" className={inputClass} onChange={(event) => {
            if (event.target.value && !block.products.includes(event.target.value)) blockChange(index, { products: [...block.products, event.target.value] });
          }}><option value="">افزودن محصول از فروشگاه</option>
            {catalog.products.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
          </select>
          {block.products.map((product) => <button key={product} type="button" className={buttonClass + " w-fit"}
            onClick={() => blockChange(index, { products: block.products.filter((item) => item !== product) })}>
            حذف {catalog.products.find(({ id }) => id === product)?.title ?? product}
          </button>)}
        </>}
        {block.type === "categories" && <select aria-label="افزودن دسته‌بندی" value="" className={inputClass} onChange={(event) => {
          const selected = catalog.categories.find(({ slug }) => slug === event.target.value);
          if (selected) blockChange(index, { links: [...block.links, { title: selected.title, href: "/category/" + selected.slug }] });
        }}><option value="">افزودن دسته‌بندی از فروشگاه</option>
          {catalog.categories.map(({ slug, title }) => <option key={slug} value={slug}>{title}</option>)}
        </select>}
        {(["categories", "services", "faq"] as const).some((type) => type === block.type) && <>
          {block.links.map((item, linkIndex) => {
            const patch = (change: Partial<typeof item>) => blockChange(index, { links: block.links.map((link, i) => i === linkIndex ? { ...link, ...change } : link) });
            return <div key={linkIndex} className={grid}>
              <Text label={block.type === "faq" ? "سوال" : "عنوان لینک"} value={item.title} set={(title) => patch({ title })} required />
              {block.type === "faq" ? <Text label="پاسخ" area value={item.answer ?? ""} set={(answer) => patch({ answer })} /> :
                <Text label="آدرس لینک" value={item.href} set={(href) => patch({ href })} required />}
              <button type="button" className={buttonClass} onClick={() => blockChange(index, { links: block.links.filter((_, i) => i !== linkIndex) })}>حذف مورد</button>
            </div>;
          })}
          <button type="button" className={buttonClass + " w-fit"} onClick={() => blockChange(index, { links: [...block.links, { title: "", href: "" }] })}>افزودن مورد</button>
        </>}
      </div>)}
      <div className="flex flex-wrap items-end gap-2">
        <Select label="نوع بلوک" value={blockType} options={labeled(Object.keys(blockLabels) as (keyof typeof blockLabels)[], blockLabels)} set={setBlockType} />
        <button type="button" className={buttonClass} disabled={landing.blocks.length >= 24}
          onClick={() => modify("landing", { blocks: [...landing.blocks, blankBlock(blockType, crypto.randomUUID())] })}>افزودن بلوک</button>
      </div>
    </Panel>
  </>;
}

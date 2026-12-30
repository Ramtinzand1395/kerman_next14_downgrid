"use client";

import { useState } from "react";
import { Check, Maximize2, Monitor, PanelTop, PictureInPicture2, RotateCcw, Smartphone, SquareMousePointer } from "lucide-react";
import PromotionSurface from "@/app/(public)/components/PromotionSurface";
import { contrastRatio } from "@/app/(public)/components/promotionStyle";
import { defaultStrip, formats, motions, type PromotionOffer } from "@/lib/promotions/policy";

type Appearance = typeof defaultStrip;
type Format = keyof typeof formats;
const layouts = { popup: SquareMousePointer, bar: PanelTop, float: PictureInPicture2 };
const themes = [
  ["شب بازی", "#071827", "#f0f9ff", "#67e8f9"],
  ["آرکید", "#261447", "#fdf4ff", "#f9a8d4"],
  ["یخی", "#eff6ff", "#172554", "#1d4ed8"],
  ["پیشنهاد ویژه", "#30150e", "#fff7ed", "#fbbf24"],
  ["نعناعی", "#042f2e", "#ecfdf5", "#6ee7b7"],
  ["کاغذی", "#ffffff", "#172033", "#0f172a"],
] as const;

export function TemplatePicker({ format, choose }: { format: Format; choose: (value: Format) => void }) {
  return <div className="grid grid-cols-3 gap-2">
    {Object.entries(formats).map(([key,title]) => {
      const type = key as Format;
      const Icon = layouts[type];
      return <button type="button" key={key} aria-pressed={format === key} onClick={() => choose(type)}
        className="flex flex-col items-center gap-2 rounded-xl border border-slate-200 px-1 py-3 text-xs font-bold text-slate-600 transition hover:border-cyan-500 aria-pressed:border-cyan-600 aria-pressed:bg-cyan-50 aria-pressed:text-cyan-900">
        <Icon size={22} strokeWidth={1.7} />{title}
      </button>;
    })}
  </div>;
}

export function AppearanceEditor({ format, value, change }: {
  format: Format;
  value: Appearance;
  change: (next: Partial<Appearance>) => void;
}) {
  const bar = format === "bar";
  const colorFields = { background:"زمینه", foreground:"نوشته", accent:"دکمه" };
  const sliders: [keyof Pick<Appearance,"height"|"panelWidth"|"panelHeight"|"fontSize"|"radius"|"seconds">,string,number,number][] = [
    ["fontSize","اندازه نوشته",12,18],
  ];
  if (bar) {
    sliders.push(["height","ارتفاع نوار",32,56]);
    if (value.motion !== "still") sliders.push(["seconds","زمان هر دور",5,90]);
  } else {
    sliders.push(["panelWidth","عرض پیام",260,640],["panelHeight","حداکثر ارتفاع",160,800],["radius","گردی گوشه‌ها",0,32]);
  }

  return <div className="space-y-5 text-sm">
    <div className="flex items-center justify-between">
      <h3 className="font-bold">ترکیب رنگ</h3>
      <button type="button" onClick={() => change(defaultStrip)} className="flex items-center gap-1 text-xs text-slate-600 hover:text-blue-700"><RotateCcw size={14} />بازنشانی ظاهر</button>
    </div>
    <div className="grid grid-cols-3 gap-2">
      {themes.map(([title,background,foreground,accent]) => {
        const chosen = value.background === background && value.foreground === foreground && (value.accent ?? value.foreground) === accent;
        return <button key={title} type="button" aria-pressed={chosen} onClick={() => change({background,foreground,accent})}
          className="rounded-xl border border-slate-200 p-1 text-xs transition hover:shadow-md aria-pressed:border-blue-600 aria-pressed:ring-1 aria-pressed:ring-blue-600">
          <span style={{background,color:foreground}} className="flex h-12 items-center justify-between rounded-lg px-2">
            {chosen ? <Check size={18} /> : <b className="text-sm">آ</b>}
            <span style={{background:accent}} className="h-3 w-7 rounded-full" />
          </span>
          <span className="block py-1.5">{title}</span>
        </button>;
      })}
    </div>
    <div className="grid grid-cols-3 gap-2">
      {Object.entries(colorFields).map(([name,label]) => {
        const field = name as keyof typeof colorFields;
        const color = value[field] ?? value.foreground;
        return <label key={name} className="relative cursor-pointer rounded-xl border border-slate-200 p-2 text-xs focus-within:ring-2 focus-within:ring-blue-500">
          <span className="flex items-center gap-2"><span className="size-5 rounded-full border border-black/10" style={{background:color}} />{label}</span>
          <bdi dir="ltr" className="mt-2 block font-mono text-[11px] uppercase text-slate-500">{color}</bdi>
          <input type="color" aria-label={"رنگ " + label} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" value={color}
            onChange={event => change({[field]:event.target.value})} />
        </label>;
      })}
    </div>
    {contrastRatio(value.background,value.foreground) < 4.5 && <p role="status" className="rounded-xl bg-amber-50 p-3 text-xs leading-6 text-amber-900">خواندن متن روی این زمینه سخت است. رنگ روشن‌تر یا تیره‌تری انتخاب کنید.</p>}
    <div className="space-y-4 border-t border-slate-100 pt-4">
      {bar && <label className="flex items-center justify-between">حرکت نوشته
        <select className="rounded-xl border border-slate-200 bg-white p-2" value={value.motion}
          onChange={event => change({motion:event.target.value as keyof typeof motions})}>
          {Object.entries(motions).map(([key,title]) => <option value={key} key={key}>{title}</option>)}
        </select></label>}
      {format === "float" && <div className="flex items-center justify-between">محل نمایش
        <div className="flex rounded-xl bg-slate-100 p-1">
          {(["right","left"] as const).map(side => <button key={side} type="button" aria-pressed={side === value.side} onClick={() => change({side})}
            className="rounded-lg px-3 py-2 text-xs aria-pressed:bg-white aria-pressed:shadow-sm">{side === "left" ? "پایین چپ" : "پایین راست"}</button>)}
        </div>
      </div>}
      {sliders.map(([key,title,min,max]) => <label key={key} className="block">
        <span className="flex items-center justify-between">{title}
          <span className="rounded-md bg-slate-100 px-2 py-1 text-xs tabular-nums">{value[key].toLocaleString("fa-IR")} {key === "seconds" ? "ثانیه" : "پیکسل"}</span>
        </span>
        <input type="range" dir="ltr" min={min} max={max} className="mt-2 block w-full cursor-pointer accent-blue-700" value={value[key]}
          onChange={event => change({[key]:Number(event.target.value)})} />
      </label>)}
    </div>
  </div>;
}

export function LivePreview({ offer, expand }: { offer: PromotionOffer; expand: () => void }) {
  const [mobile,setMobile] = useState(false);
  const popup = offer.format === "popup";
  const bar = offer.format === "bar";
  const sample = <PromotionSurface key={offer.format} embedded preview offer={offer} close={() => {}} click={() => {}} />;
  return <section id="design-preview" className="min-w-0 scroll-mt-20 overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm lg:sticky lg:top-5">
    <div className="flex flex-wrap items-center justify-between gap-2 p-4">
      <h2 className="flex items-center gap-2 text-sm font-bold"><span className="size-2 rounded-full bg-emerald-500" />پیش‌نمایش زنده</h2>
      <div className="flex items-center gap-1 rounded-xl bg-slate-100 p-1 text-xs">
        {([["دسکتاپ",Monitor,false],["موبایل",Smartphone,true]] as const).map(([title,Icon,small]) =>
          <button key={title} type="button" className="flex items-center gap-1 rounded-lg px-2 py-2 aria-pressed:bg-white aria-pressed:shadow-sm" aria-pressed={mobile === small}
            onClick={() => setMobile(small)}><Icon size={16} />{title}</button>)}
      </div>
    </div>
    <div className="bg-slate-100 p-3 sm:p-5" style={{backgroundImage:"radial-gradient(#cbd5e1 1px, transparent 1px)", backgroundSize:"15px 15px"}}>
      <div className={"mx-auto overflow-hidden border border-slate-300 bg-white shadow-lg transition-[max-width] " + (mobile ? "max-w-[360px] rounded-[26px]" : "max-w-full rounded-xl")}>
        <div className="flex h-8 items-center gap-1 border-b bg-slate-50 px-3" dir="ltr">
          <span className="size-2 rounded-full bg-rose-300"/><span className="size-2 rounded-full bg-amber-300"/><span className="size-2 rounded-full bg-emerald-300"/>
          <span className="mx-auto text-xs text-slate-500">kermanatari.ir</span>
        </div>
        <div className="relative isolate h-[min(60dvh,540px)] min-h-[310px] overflow-hidden">
          {bar && sample}
          <div aria-hidden className="space-y-5 p-4">
            <div className="flex items-center justify-between"><b className="text-sm text-slate-900">کرمان آتاری</b><div className="h-7 w-1/2 rounded-lg bg-slate-100"/></div>
            <div className="h-36 rounded-2xl bg-gradient-to-bl from-blue-950 via-slate-800 to-cyan-800" />
            <div className="grid grid-cols-3 gap-3">{[1,2,3].map(key => <div key={key} className="space-y-3">
              <div className="h-28 rounded-xl bg-slate-100"/><div className="h-2 w-3/4 rounded bg-slate-200"/><div className="h-2 w-1/2 rounded bg-slate-100"/>
            </div>)}</div>
          </div>
          {!bar && <div className={"absolute inset-0 flex items-center justify-center " + (popup ? "bg-slate-950/60 backdrop-blur-sm" : "")}>{sample}</div>}
        </div>
      </div>
    </div>
    <div className="flex items-center justify-between gap-3 p-4 text-xs text-slate-600">
      <span>{formats[offer.format ?? "popup"]}</span>
      <button type="button" onClick={expand} className="flex items-center gap-2 rounded-xl border px-3 py-2 font-bold text-blue-800"><Maximize2 size={15}/>نمایش در اندازه واقعی</button>
    </div>
  </section>;
}

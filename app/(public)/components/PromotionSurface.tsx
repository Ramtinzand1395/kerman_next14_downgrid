"use client";

import type { PromotionOffer } from "@/lib/promotions/policy";
import { defaultStrip, kinds } from "@/lib/promotions/policy";
import PromotionDialog from "./PromotionDialog";
import { actionStyle, panelStyle } from "./promotionStyle";
import { useEffect, useRef, useState } from "react";

export default function PromotionSurface({ offer, close, click, view, embedded = false, preview = false }: {
  offer: PromotionOffer;
  close: () => void;
  click: () => void;
  view?: () => void;
  embedded?: boolean;
  preview?: boolean;
}) {
  const ref = useRef<HTMLElement>(null);
  const [paused, setPaused] = useState(false);
  const popup = !offer.format || offer.format === "popup";
  useEffect(() => {
    if (!view) return;
    if (popup) { view(); return; }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        observer.disconnect();
        view();
      }
    });
    if (ref.current) observer.observe(ref.current);
    return () => observer.disconnect();
  }, [popup, view]);

  if (!offer.format || offer.format === "popup") return <PromotionDialog embedded={embedded} offer={offer} onAction={click} onClose={close} preview={preview} />;
  if (offer.format === "bar") {
    const strip = offer.strip ?? defaultStrip;
    return <aside ref={ref} dir="rtl" aria-label="پیام سایت" className="promo-enter promo-strip"
      style={{ backgroundColor: strip.background, color: strip.foreground, height: strip.height, fontSize: strip.fontSize }}>
      {offer.dismissible !== false && <button type="button" onClick={close} aria-label={offer.dismissLabel || "بستن پیام"} className="text-xl">×</button>}
      <a className="promo-window" href={embedded ? undefined : offer.ctaHref} onClick={event => {
        if (preview) event.preventDefault();
        click();
      }}>
        <span dir="rtl" className={"promo-copy promo-" + strip.motion}
          style={{ animationDuration: strip.seconds + "s", animationDelay: strip.motion === "scroll" ? (-strip.seconds / 2) + "s" : undefined, animationPlayState: paused ? "paused" : undefined }}>
          <b>{offer.title}</b> · {offer.body}
          {offer.code && <> · {offer.discountLabel} <bdi>{offer.code}</bdi></>}
          <strong style={offer.strip?.accent ? actionStyle(offer) : undefined}
            className={offer.strip?.accent ? "mx-3 px-3 py-1" : "mx-3 underline underline-offset-4"}>{offer.ctaLabel}</strong>
        </span>
      </a>
      {strip.motion !== "still" && <button type="button" className="promo-control" aria-label={paused ? "ادامه حرکت" : "توقف حرکت"}
        onClick={() => setPaused(!paused)}>{paused ? "▶" : "Ⅱ"}</button>}
    </aside>;
  }

  return <aside dir="rtl" ref={ref} style={{...panelStyle(offer), ...(embedded ? {position:"absolute",bottom:12,maxWidth:"calc(100% - 1.5rem)",maxHeight:"min(75%, " + (offer.strip?.panelHeight ?? 280) + "px)"} : {}),
    ...(offer.strip?.side === "right" ? {right:12,left:"auto"} : {})}} className="promo-enter fixed bottom-24 left-3 z-50 w-[min(22rem,92vw)] rounded-2xl bg-slate-950 text-white max-h-[35dvh] overflow-auto p-3 shadow-lg break-words">
    <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3">
      {((preview && !embedded) || offer.dismissible !== false) && <button type="button" onClick={close} aria-label={offer.dismissLabel || "بستن پیام"} className="size-11 text-xl">×</button>}
      {offer.banner && <img src={offer.banner} alt="" referrerPolicy="no-referrer" className="h-20 w-32 object-contain" />}
      <div className="min-w-0 flex-1 basis-44 leading-relaxed">
        <strong className={offer.strip ? "text-inherit" : offer.kind === "warning" ? "text-amber-500" : "text-cyan-500"}>{kinds[offer.kind ?? "ad"]} · </strong>
        <b>{offer.title}</b><p className="whitespace-pre-line">{offer.body}</p>
        {offer.code && <div>{offer.discountLabel} <b className="select-all" dir="ltr">{offer.code}</b> {offer.conditions.slice(1).join(" ")}</div>}
      </div>
      <a href={embedded ? undefined : offer.ctaHref} onClick={event => { if (preview) event.preventDefault(); click(); }}
        style={actionStyle(offer)}
        className="rounded-xl bg-cyan-300 px-4 py-3 text-sm font-bold text-slate-950">{offer.ctaLabel}</a>
    </div>
  </aside>;
}

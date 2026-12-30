"use client";

import { actionStyle, panelStyle } from "./promotionStyle";
import Image from "next/image";
import { campaignEvent } from "@/app/components/campaigns/analytics";
import Link from "@/app/components/navigation/NavigationFeedback";
import { useEffect, useId, useRef, useState } from "react";
import { X, Copy, Check, ArrowLeft } from "lucide-react";
import type { PromotionOffer } from "@/lib/promotions/policy";

export default function PromotionDialog({ offer, onClose, onAction, embedded = false, preview = false }: {
  offer: PromotionOffer;
  onAction?: () => void;
  onClose: () => void;
  embedded?: boolean;
  preview?: boolean;
}) {
  const appearance = panelStyle(offer);
  const colors = appearance && { color: "inherit", backgroundColor: "transparent" };
  const text = appearance && { color: "inherit", fontSize: "inherit" };
  const button = actionStyle(offer);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const bodyId = useId();
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    if (embedded) return;
    const element = dialog.current;
    element?.showModal();
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { element?.close(); document.body.style.overflow = previous; };
  }, [embedded]);

  async function copyCode() {
    try { await navigator.clipboard.writeText(offer.code); setCopyState("copied"); }
    catch { setCopyState("failed"); }
  }

  return (
    <dialog open={embedded || undefined} style={embedded ? {
      ...appearance, position:"relative", maxWidth:"calc(100% - 1.5rem)", maxHeight:"min(92%, " + (offer.strip?.panelHeight ?? 540) + "px)",
    } : appearance} ref={dialog} aria-labelledby={titleId} aria-describedby={bodyId}
      onCancel={(event) => { event.preventDefault(); if (preview || offer.dismissible !== false || !offer.format || offer.format === "popup") onClose(); }}
      onClick={(event) => { if ((preview || offer.dismissible !== false || !offer.format || offer.format === "popup") && event.target === dialog.current) onClose(); }}
      dir="rtl" className="promo-enter break-words m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-md overflow-y-auto rounded-3xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/60 backdrop:backdrop-blur-sm">
      <div className="relative overflow-hidden break-words">
        <div style={colors} className="bg-[#071827] px-7 pb-8 pt-14 text-white">
          {(preview || offer.dismissible !== false || !offer.format || offer.format === "popup") && <button type="button" onClick={onClose} autoFocus={!embedded} aria-label="بستن پیشنهاد"
            className="absolute left-3 top-3 flex h-11 w-11 items-center justify-center rounded-full bg-white/10 hover:bg-white/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300">
            <X size={20} aria-hidden="true" />
          </button>}
          {offer.discountLabel && <p style={text} className="mb-3 inline-block rounded-full bg-cyan-300/15 px-3 py-1 text-sm font-bold text-cyan-200">{offer.discountLabel}</p>}
          <h2 style={appearance && {fontSize:"1.55em"}} id={titleId} className="text-2xl font-black leading-relaxed">{offer.title}</h2>
        </div>
        {offer.banner && <img src={offer.banner} alt="" referrerPolicy="no-referrer" className="w-full max-h-52 object-contain" />}
        {offer.image && <Image src={offer.image.url} alt="" width={offer.image.width} height={offer.image.height} sizes="448px" className="h-auto w-full" />}
        <div className="space-y-5 px-6 py-6">
          <p style={text} id={bodyId} className="whitespace-pre-line text-sm leading-8 text-slate-700">{offer.body}</p>
          {offer.code && <div style={colors} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-dashed border-cyan-500 bg-cyan-50 p-4">
            <div><p style={text} className="mb-1 text-xs text-slate-600">کد تخفیفت</p><span dir="ltr" className="select-all font-mono text-xl font-black tracking-wider">{offer.code}</span></div>
            <button style={button} type="button" onClick={embedded ? undefined : copyCode} className="flex min-h-11 items-center gap-2 rounded-xl bg-white px-3 text-sm font-bold shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-600">
              {copyState === "copied" ? <Check size={16} /> : <Copy size={16} />}
              <span aria-live="polite">{copyState === "copied" ? "کپی شد" : "کپی کد"}</span>
            </button>
          </div>}
          {copyState === "failed" && <p style={text} role="status" className="text-xs text-slate-600">کد را انتخاب و کپی کن: <span dir="ltr">{offer.code}</span></p>}
          <ul style={text} className="space-y-1 text-xs leading-6 text-slate-500">{offer.conditions.map((condition) => <li key={condition}>{condition}</li>)}</ul>
          {offer.ctaHref && <Link prefetch={embedded ? false : undefined} style={button} href={offer.ctaHref} onClick={(event) => {
            if (preview) event.preventDefault();
            if (offer.campaign) campaignEvent("campaign_cta_click", offer.campaign, preview, false);
            (onAction ?? onClose)();
          }} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-slate-950 px-4 text-sm font-bold text-white hover:bg-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-950">
            {offer.ctaLabel}<ArrowLeft size={17} aria-hidden="true" />
          </Link>}
          {(preview || offer.dismissible !== false || !offer.format || offer.format === "popup") && <button style={text} type="button" onClick={onClose} className="min-h-11 w-full rounded-xl text-sm text-slate-500 hover:underline">{offer.dismissLabel}</button>}
        </div>
      </div>
    </dialog>
  );
}

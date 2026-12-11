"use client";

import { useEffect, useRef, useState } from "react";
import ProductImage from "@/app/components/ProductImage";
import type { OrderDto } from "@/lib/orderDto";
import ProductComments, { type CustomerReview } from "../components/ProductComments";
import RatingStars from "../components/RatingStars";

export type ReviewProduct = { id: string; review: CustomerReview | null };
export type ReviewableOrder = OrderDto & { reviewProducts?: ReviewProduct[] };

export default function OrderReviewsDialog({ order, close, onSubmitted }: {
  order: ReviewableOrder;
  close: () => void;
  onSubmitted: (id: string, review: CustomerReview) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const products = order.reviewProducts ?? [];
  const [selected, setSelected] = useState(products.length === 1 ? products[0].id : "");
  const product = products.find((entry) => entry.id === selected);

  useEffect(() => { dialog.current?.showModal(); }, []);

  function productDetails(id: string) {
    const items = order.items.filter((item) => item.productId === id);
    const item = items[0];
    if (!item) return null;
    const variants = [...new Set(items.map((entry) =>
      entry.variantAttributes?.map((attribute) => `${attribute.label}: ${attribute.optionLabel}`).join("، ") || entry.variantTitle,
    ).filter(Boolean))];
    return (
      <div className="flex items-center gap-3">
        <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-lg border bg-slate-50">
          <ProductImage src={item.image || "/atari-seeklogo.svg"} alt="" fill sizes="56px" className="object-contain" />
        </div>
        <div>
          <p className="font-bold">{item.title}</p>
          {variants.length > 0 && <p className="mt-1 text-xs text-slate-600">{variants.join(" / ")}</p>}
        </div>
      </div>
    );
  }

  return (
    <dialog ref={dialog} onClose={close} aria-labelledby="order-reviews-title" dir="rtl"
      className="max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg overflow-auto rounded-2xl bg-white p-4 text-slate-900 shadow-xl backdrop:bg-slate-950/60 sm:p-6">
      <header className="mb-4 flex items-center justify-between gap-3">
        <h2 id="order-reviews-title" className="font-black">نظرات محصولات سفارش</h2>
        <button type="button" onClick={() => dialog.current?.close()} className="rounded-lg border px-3 py-2 text-sm">بستن</button>
      </header>
      {product ? (
        <div className="space-y-4">
          {products.length > 1 && <button type="button" onClick={() => setSelected("")}
            className="text-sm font-bold text-blue-800">بازگشت به محصولات سفارش</button>}
          {productDetails(product.id)}
          {product.review ? <div className="space-y-2 rounded-xl bg-slate-50 p-4">
            <RatingStars value={product.review.rating ?? 0} />
            <p className="whitespace-pre-wrap break-words text-sm">{product.review.text}</p>
            <p role="status" className="text-xs font-bold text-slate-600">{product.review.verified ? "منتشر شده" : "در انتظار تأیید"}</p>
          </div> : <ProductComments key={product.id} productId={product.id} orderId={order.id}
            onSubmitted={(review) => onSubmitted(product.id, review)} />}
        </div>
      ) : <ul className="space-y-2">
        {products.map((entry) => <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3">
          {productDetails(entry.id)}
          <div className="flex items-center gap-2">
            {entry.review && <span className="text-xs text-slate-600">{entry.review.verified ? "منتشر شده" : "در انتظار تأیید"}</span>}
            <button type="button" onClick={() => setSelected(entry.id)}
              className="rounded-lg bg-blue-50 px-3 py-2 text-sm font-bold text-blue-900">{entry.review ? "مشاهده نظر" : "ثبت نظر"}</button>
          </div>
        </li>)}
      </ul>}
    </dialog>
  );
}

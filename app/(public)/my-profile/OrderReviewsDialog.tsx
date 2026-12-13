"use client";

import { useState } from "react";
import ProductImage from "@/app/components/ProductImage";
import type { OrderDto } from "@/lib/orderDto";
import ProductComments, { type CustomerReview } from "../components/ProductComments";
import RatingStars from "../components/RatingStars";
import ReviewDialog from "../components/ReviewDialog";
import { reviewStatus, reviewStatusLabels, type DeliveryReviewSlot } from "@/lib/review-status";

export type ReviewProduct = { id: string; review: CustomerReview | null };
export type ReviewableOrder = OrderDto & { reviewProducts?: ReviewProduct[]; deliveryReview?: DeliveryReviewSlot };

export default function OrderReviewsDialog({ order, productId, close, onSubmitted }: {
  order: ReviewableOrder;
  productId: string;
  close: () => void;
  onSubmitted: (id: string, review: CustomerReview) => void;
}) {
  const product = order.reviewProducts?.find((entry) => entry.id === productId);
  const [editing, setEditing] = useState(false);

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
    <ReviewDialog close={close} title="نظر محصول سفارش">
      {product ? (
        <div className="space-y-4">
          {productDetails(product.id)}
          {product.review && !editing ? <div className="space-y-2 rounded-xl bg-slate-50 p-4">
            <RatingStars value={product.review.rating ?? 0} />
            <p className="whitespace-pre-wrap break-words text-sm">{product.review.text}</p>
            <p role="status" className="text-xs font-bold text-slate-600">{reviewStatusLabels[reviewStatus(product.review)]}</p>
            {product.review.rejectionReason && <p className="whitespace-pre-wrap break-words text-sm text-rose-800">{product.review.rejectionReason}</p>}
            <button type="button" onClick={() => setEditing(true)} className="text-sm font-bold text-blue-900 underline">ویرایش نظر</button>
          </div> : <ProductComments key={product.id} productId={product.id} orderId={order.id} initial={product.review ?? undefined}
            onSubmitted={(review) => { onSubmitted(product.id, review); setEditing(false); }} />}
        </div>
      ) : null}
    </ReviewDialog>
  );
}

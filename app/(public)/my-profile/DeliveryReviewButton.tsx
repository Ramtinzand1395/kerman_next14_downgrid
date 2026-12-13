"use client";

import { useState, type FormEvent } from "react";
import { toast } from "react-toastify";
import { deliveryCriteria, reviewStatus, reviewStatusLabels, type DeliveryRatings, type DeliveryReviewSlot, type DeliverySource } from "@/lib/review-status";
import RatingStars from "../components/RatingStars";
import ReviewDialog from "../components/ReviewDialog";

export default function DeliveryReviewButton({ source, target, slot }: { source: DeliverySource; target: string; slot: DeliveryReviewSlot }) {
  const [review, setReview] = useState(slot.review);
  const [open, setOpen] = useState(false);
  const [rating, setRating] = useState(0);
  const [criteria, setCriteria] = useState<DeliveryRatings>({});
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const status = review ? reviewStatus(review) : null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!rating || saving) return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch("/api/profile/delivery-reviews", {
        method: review ? "PATCH" : "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source, target, rating, criteria: Object.fromEntries(Object.entries(criteria).filter(([, score]) => score > 0)), text }),
      });
      const data = await response.json();
      if (!response.ok && response.status !== 409) throw new Error(data.error);
      if (!data.review) throw new Error(data.error);
      setReview(data.review);
      setOpen(false);
      toast.success(data.message || "نظر شما ثبت شده است.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "ثبت نظر پیک انجام نشد.");
    } finally { setSaving(false); }
  }

  return <div className="space-y-1">
    <button type="button" className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-bold text-blue-900" onClick={() => {
      setRating(review?.rating ?? 0); setCriteria(review?.criteria ?? {}); setText(review?.text ?? ""); setError(""); setOpen(true);
    }}>{review ? "نظر شما ثبت شده است" : "ثبت نظر درباره پیک"}</button>
    {status && <p className="text-xs text-slate-600">{reviewStatusLabels[status]}</p>}
    {open && <ReviewDialog title={review ? "مشاهده و ویرایش نظر پیک" : "ثبت نظر درباره پیک"} close={() => setOpen(false)}>
      {status && <p className="text-sm font-semibold">{reviewStatusLabels[status]}</p>}
      {status === "rejected" && review?.rejectionReason && <p className="mt-2 whitespace-pre-wrap break-words rounded-xl bg-rose-50 p-3 text-sm text-rose-800">{review.rejectionReason}</p>}
      <form onSubmit={submit} className="space-y-4">
        <RatingStars label="رضایت کلی از خدمات پیک (اجباری)" value={rating} onChange={setRating} />
        {(Object.keys(deliveryCriteria) as (keyof DeliveryRatings)[]).map((key) =>
          <RatingStars key={key} label={deliveryCriteria[key] + " (اختیاری)"} optional value={criteria[key] ?? 0}
            onChange={(score) => setCriteria((current) => ({ ...current, [key]: score }))} />)}
        <label className="block text-sm font-semibold">توضیحات و پیشنهاد (اختیاری)
          <textarea maxLength={2000} rows={3} value={text} onChange={(event) => setText(event.target.value)} className="mt-2 w-full rounded-xl border p-3" />
        </label>
        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        <button type="submit" disabled={!rating || saving} className="w-full rounded-xl bg-blue-900 p-3 font-bold text-white disabled:opacity-50">
          {saving ? "در حال ارسال…" : review ? "ارسال برای بررسی مجدد" : "ثبت نظر"}
        </button>
      </form>
    </ReviewDialog>}
  </div>;
}

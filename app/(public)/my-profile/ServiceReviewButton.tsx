"use client";

import { useState, type FormEvent } from "react";
import { toast } from "react-toastify";
import { reviewStatusLabels, type CustomerServiceReview } from "@/lib/review-status";
import ReviewDialog from "../components/ReviewDialog";
import RatingStars from "../components/RatingStars";

export default function ServiceReviewButton({ appointment, courier, initial }: {
  appointment: string;
  courier: boolean;
  initial: CustomerServiceReview | null;
}) {
  const [review, setReview] = useState(initial);
  const [open, setOpen] = useState(false);
  const [rating, setRating] = useState(0);
  const [quality, setQuality] = useState(0);
  const [courierRating, setCourierRating] = useState(0);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ready = Boolean(rating && quality && (!courier || courierRating) && text.trim());

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/profile/service-reviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appointment, rating, quality, courierRating: courier ? courierRating : undefined, text }),
      });
      const result = await response.json();
      if ((!response.ok && response.status !== 409) || !result.review) throw new Error(result.error);
      setReview(result.review);
      setOpen(false);
      if (response.ok) toast.success(result.message);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "ثبت نظر انجام نشد.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-1">
      <button type="button" className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-bold text-blue-900" onClick={() => setOpen(true)}>
        {review ? "مشاهدهٔ نظر خدمات" : "ثبت نظر خدمات"}
      </button>
      {review && <p className="text-xs text-slate-600">{reviewStatusLabels[review.status]}</p>}
      {open && <ReviewDialog title={review ? "نظر شما دربارهٔ خدمات" : "ثبت نظر خدمات"} close={() => setOpen(false)}>
        {review ? <div className="space-y-3">
          <p role="status">{reviewStatusLabels[review.status]}</p>
          {review.status === "rejected" && review.rejectionReason && <p className="whitespace-pre-wrap text-rose-800">{review.rejectionReason}</p>}
          <p>امتیاز کلی {review.rating.toLocaleString("fa-IR")} از ۵</p>
          <p>کیفیت خدمات {review.quality.toLocaleString("fa-IR")} از ۵</p>
          {review.courierRating && <p>عملکرد پیک {review.courierRating.toLocaleString("fa-IR")} از ۵</p>}
          <p className="whitespace-pre-wrap break-words">{review.text}</p>
        </div> : <form onSubmit={submit} className="space-y-4">
          <RatingStars label="امتیاز کلی" value={rating} onChange={setRating} />
          <RatingStars label="کیفیت خدمات" value={quality} onChange={setQuality} />
          {courier && <RatingStars label="عملکرد پیک" value={courierRating} onChange={setCourierRating} />}
          <label className="block text-sm font-bold">متن نظر
            <textarea required maxLength={2000} rows={4} value={text} onChange={(event) => setText(event.target.value)} className="mt-2 w-full rounded-xl border p-3" />
          </label>
          <p className="text-xs text-slate-600">متن و امتیازهای خدمات پس از تأیید در صفحهٔ خدمات نمایش داده می‌شوند. امتیاز پیک خصوصی است.</p>
          {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
          <button type="submit" disabled={!ready || busy} className="w-full rounded-xl bg-blue-900 p-3 font-bold text-white disabled:opacity-50">
            {busy ? "در حال ارسال…" : "ارسال نظر"}
          </button>
        </form>}
      </ReviewDialog>}
    </div>
  );
}

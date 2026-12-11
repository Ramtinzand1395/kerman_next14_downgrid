"use client";

import { useState, type FormEvent } from "react";
import { toast } from "react-toastify";
import RatingStars from "./RatingStars";

export type CustomerReview = { text: string; rating: number; verified: boolean };

export default function ProductComments({
  productId, orderId, onSubmitted,
}: {
  productId: string;
  orderId?: string;
  onSubmitted?: (review: CustomerReview) => void;
}) {
  const [text, setText] = useState("");
  const [rating, setRating] = useState(5);
  const [loading, setLoading] = useState(false);

  const submitComment = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (loading || !text.trim()) return;
    setLoading(true);
    try {
      const response = await fetch("/api/products/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ productId, text, rating, orderId }),
      });
      const data = await response.json();
      if (!response.ok) {
        if (response.status === 409 && data.comment) onSubmitted?.(data.comment);
        toast.error(data.error || "دیدگاه ثبت نشد؛ دوباره تلاش کنید.");
        return;
      }
      setText("");
      setRating(5);
      onSubmitted?.(data.comment);
      toast.success(data.message);
    } catch {
      toast.error("دیدگاه ثبت نشد؛ دوباره تلاش کنید.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <form onSubmit={submitComment} className="rounded-2xl border border-indigo-100 bg-indigo-50/40 p-4 md:p-6">
      <h3 className="font-bold text-zinc-800">ارسال دیدگاه</h3>
      <RatingStars value={rating} onChange={setRating} />
      <textarea required maxLength={4000} rows={4} value={text} onChange={(event) => setText(event.target.value)}
        aria-label="متن دیدگاه" placeholder="نظر خود را بنویسید..."
        className="mt-4 w-full rounded-xl border border-zinc-200 p-3 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-600" />
      <button type="submit" disabled={loading || !text.trim()}
        className="mt-5 w-full rounded-xl bg-indigo-600 py-3 text-sm font-bold text-white hover:bg-indigo-700 disabled:opacity-70">
        {loading ? "در حال ارسال…" : "ثبت دیدگاه"}
      </button>
    </form>
  );
}

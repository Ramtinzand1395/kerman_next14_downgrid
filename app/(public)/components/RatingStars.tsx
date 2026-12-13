"use client";

import { useId, useState } from "react";
import { Star } from "lucide-react";

const labels = ["خیلی ضعیف", "ضعیف", "معمولی", "خوب", "عالی"];

export default function RatingStars({
  value, onChange, label = "امتیاز محصول", optional = false,
}: {
  value: number;
  onChange?: (value: number) => void;
  label?: string;
  optional?: boolean;
}) {
  const name = useId();
  const [hover, setHover] = useState<number | null>(null);
  const highlighted = hover ?? Math.round(value);
  const stars = labels.map((label, index) => {
    const score = index + 1;
    const icon = <Star aria-hidden="true" className={`h-5 w-5 ${score <= highlighted ? "fill-amber-400 text-amber-500" : "text-slate-400"}`} />;
    if (!onChange) return <span key={score}>{icon}</span>;
    return (
      <label key={score} className="cursor-pointer rounded p-2 focus-within:ring-2 focus-within:ring-indigo-600"
        onPointerEnter={(event) => { if (event.pointerType === "mouse") setHover(score); }}>
        <input type="radio" name={name} value={score} checked={value === score}
          aria-label={`${score.toLocaleString("fa-IR")} ستاره، ${label}`}
          onChange={() => onChange(score)} className="sr-only" />
        {icon}
      </label>
    );
  });
  if (!onChange) {
    return <span role="img" aria-label={`${value.toLocaleString("fa-IR", { maximumFractionDigits: 1 })} از ۵ ستاره`}
      dir="rtl" className="inline-flex items-center gap-0.5">{stars}</span>;
  }
  return (
    <fieldset dir="rtl" className="mt-4">
      <legend className="text-sm font-bold text-slate-700">{label}</legend>
      <div className="flex flex-wrap items-center" onPointerLeave={() => setHover(null)}>
        {stars}
        <span className="ms-2 text-sm text-slate-600">{labels[highlighted - 1]}</span>
        {optional && value > 0 && <button type="button" onClick={() => onChange(0)} className="ms-2 text-xs underline">پاک کردن امتیاز</button>}
      </div>
    </fieldset>
  );
}

"use client";

import { useEffect, useState } from "react";
import { getShippingCountdown } from "@/lib/shipping-cutoff";

const clockDigits = new Intl.NumberFormat("fa-IR", { minimumIntegerDigits: 2, useGrouping: false });

export default function ShippingCountdown({ poster = false }: { poster?: boolean }) {
  const [countdown, setCountdown] = useState<ReturnType<typeof getShippingCountdown> | null>(null);

  useEffect(() => {
    const update = () => setCountdown(getShippingCountdown(new Date()));
    update();
    const timer = window.setInterval(update, 1000);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);

  const seconds = countdown?.secondsRemaining;
  const digits = seconds === undefined ? "––:––:––" : [
    Math.floor(seconds / 3600),
    Math.floor(seconds / 60) % 60,
    seconds % 60,
  ].map(value => clockDigits.format(value)).join(":");
  const label = countdown ? `مهلت ارسال ${countdown.isTomorrow ? "فردا" : "امروز"}` : "مهلت ارسال";
  const clock = <bdi dir="ltr" role="timer" aria-label={`زمان باقی‌مانده تا ${label}`} className="font-black tabular-nums">{digits}</bdi>;

  if (poster) {
    return (
      <>
        <span className="absolute left-[24%] right-[8%] top-[36.45%] bg-[#052358] text-center text-[3.1cqw] font-bold leading-[1.4] text-white">
          {label} تا ساعت ۱۲ ظهر
        </span>
        <span className="absolute left-[31%] right-[8%] top-[45%] -translate-y-1/2 text-center text-[7cqw] leading-none text-white">
          {clock}
        </span>
      </>
    );
  }

  return (
    <span className="inline-flex items-center gap-2 rounded-full bg-[#1469f5] px-3 py-1.5 text-xs font-bold text-white sm:text-sm">
      آفر های ویژه کرمان آتاری {clock}
    </span>
  );
}

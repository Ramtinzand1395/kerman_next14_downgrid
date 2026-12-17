"use client";

import { useEffect, useRef, useState } from "react";
import { motion, useAnimationControls, useReducedMotion } from "framer-motion";
import { History, Sparkles } from "lucide-react";
import { toast } from "react-toastify";
import ProductImage from "@/app/components/ProductImage";
import { formatTehran } from "@/lib/campaigns/tehran";
import { apiFetch, SPIN_PRIZE_TYPE_FA } from "@/lib/loyalty/ui";
import type { PrizeSnapshot, WheelSegment } from "@/model/Loyalty Club/SpinHistory";

type SpinStatus = {
  enabled: boolean;
  canSpin: boolean;
  segments: WheelSegment[];
  bannerUrl: string | null;
  history: { _id: string; createdAt: string; applied: boolean; prizeSnapshot: PrizeSnapshot }[];
};
type Draw = { prizeId: string; prize: PrizeSnapshot; segments: WheelSegment[] };

function PrizeDetails({ prize }: { prize: PrizeSnapshot }) {
  return (
    <div className="space-y-2 break-words">
      {prize.message && <p className="whitespace-pre-line">{prize.message}</p>}
      {prize.type === "wallet_credit" && <p>{prize.value.toLocaleString("fa-IR")} تومان اعتبار</p>}
      {prize.discountCode && <p>کد تخفیف <code dir="ltr" className="rounded bg-slate-100 px-2 py-1 font-bold">{prize.discountCode}</code></p>}
      {prize.expiresAt && <p>انقضا <time dateTime={prize.expiresAt}>{formatTehran(prize.expiresAt)}</time> به وقت تهران</p>}
      {prize.type === "free_shipping" && <p>ارسال رایگان در اولین سفارش واجد شرایط به‌صورت خودکار اعمال می‌شود.</p>}
      {prize.type === "special_gift" && <p>برای دریافت جایزه با پشتیبانی هماهنگ کنید.</p>}
    </div>
  );
}

export default function SpinWheel() {
  const [status, setStatus] = useState<SpinStatus>();
  const [error, setError] = useState("");
  const [spinning, setSpinning] = useState(false);
  const [result, setResult] = useState<PrizeSnapshot>();
  const controls = useAnimationControls();
  const reducedMotion = useReducedMotion();
  const rotation = useRef(0);
  const inFlight = useRef(false);
  const requestId = useRef<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  async function refresh(keepDrawnFace = false) {
    const response = await apiFetch<SpinStatus>("/api/loyalty/spin", { cache: "no-store" });
    const next = response.data;
    if (response.ok && next) {
      setStatus(current => keepDrawnFace && current ? { ...next, segments: current.segments } : next);
      setError("");
    } else setError(response.error ?? "گردونه دریافت نشد");
  }

  useEffect(() => { void refresh(); }, []);
  useEffect(() => { if (result && !dialog.current?.open) dialog.current?.showModal(); }, [result]);

  async function draw() {
    if (inFlight.current || (!status?.canSpin && !requestId.current)) return;
    inFlight.current = true;
    setSpinning(true);
    requestId.current ??= crypto.randomUUID();
    try {
      const response = await apiFetch<Draw>("/api/loyalty/spin", {
        method: "POST", body: JSON.stringify({ requestId: requestId.current }),
      });
      if (!response.ok || !response.data) {
        if (response.errorKind === "request" && response.status !== 429) {
          requestId.current = null;
          await refresh();
        }
        toast.error(response.error ?? "گردونه اجرا نشد");
        return;
      }

      requestId.current = null;
      const { prizeId, prize, segments } = response.data;
      const index = segments.findIndex(segment => segment.id === prizeId);
      setStatus(current => current && ({ ...current, canSpin: false, segments }));
      if (index >= 0) {
        const center = 360 * (index + 0.5) / segments.length;
        rotation.current += (reducedMotion ? 0 : 360 * 4) + ((-center - rotation.current) % 360 + 360) % 360;
        await controls.start({
          rotate: rotation.current,
          transition: { duration: reducedMotion ? 0 : 3.2, ease: [0.12, 0.7, 0.18, 1] },
        });
      }
      setResult(prize);
      await refresh(true);
    } finally {
      inFlight.current = false;
      setSpinning(false);
    }
  }

  return (
    <section className="space-y-5">
      {!status && <p role="status">{error || "در حال دریافت گردونه…"}</p>}
      {error && <button className="text-sm underline" onClick={() => refresh()}>تلاش دوباره</button>}
      {status && (!status.enabled || !status.segments.length) &&
        <p className="rounded-2xl bg-slate-50 p-6 text-center">گردونه شانس در حال حاضر فعال نیست.</p>}
      {status?.enabled && status.segments.length > 0 && (
        <div className="overflow-hidden rounded-3xl border border-slate-700 bg-slate-950 p-4 text-slate-50 shadow-xl sm:p-8">
          <div className="grid items-center gap-6 lg:grid-cols-2">
            <div className="space-y-3">
              <Sparkles className="text-amber-300" aria-hidden="true" />
              <h2 className="text-2xl font-black sm:text-3xl">گردونه شانس روزانه</h2>
              <p className="text-sm text-slate-300" aria-live="polite">
                {status.canSpin ? "یک شانس باقی مانده" : "شانس امروز به پایان رسید"}
              </p>
              <button type="button" disabled={spinning || (!status.canSpin && !requestId.current)} onClick={draw}
                className="min-h-12 rounded-xl bg-amber-300 px-8 font-bold text-slate-950 shadow-md shadow-amber-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white disabled:opacity-50">
                {spinning ? "در حال چرخش…" : requestId.current ? "بازیابی نتیجه" : "بچرخان!"}
              </button>
            </div>
            <div className="relative mx-auto w-full max-w-[340px] rounded-full border-4 border-indigo-400 p-2 shadow-lg shadow-indigo-500/30">
              <span className="absolute -top-2 left-1/2 z-10 -translate-x-1/2 border-x-[13px] border-t-[22px] border-x-transparent border-t-amber-200 drop-shadow-lg" />
              <motion.div animate={controls}><WheelFace segments={status.segments} /></motion.div>
            </div>
          </div>
          <ul className="mt-5 flex flex-wrap gap-2 text-xs text-slate-200" aria-label="جوایز گردونه">
            {status.segments.map(({ id, title, color }) => <li key={id} className="flex items-center gap-1.5 rounded-lg bg-slate-800 px-2 py-1">
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />{title}
            </li>)}
          </ul>
        </div>
      )}
      {status?.enabled && !!status.segments.length && status.bannerUrl &&
        <ProductImage src={status.bannerUrl} alt="بنر گردونه شانس" width={1200} height={420}
          sizes="(max-width: 640px) 100vw, 760px" className="h-auto w-full rounded-2xl" />}

      <dialog ref={dialog} onClose={() => setResult(undefined)} aria-labelledby="wheel-result"
        className="m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-md overflow-auto rounded-3xl border border-indigo-200 bg-white p-6 text-slate-900 shadow-2xl backdrop:bg-slate-950/75">
        {result && <>
          <Sparkles className="mb-3 text-indigo-600" aria-hidden="true" />
          <h3 id="wheel-result" className="mb-3 text-xl font-black">{result.title}</h3>
          <div className="text-sm text-slate-700"><PrizeDetails prize={result} /></div>
          <button autoFocus onClick={() => dialog.current?.close()} className="mt-5 w-full rounded-xl bg-indigo-700 px-5 py-3 font-semibold text-white">بستن</button>
        </>}
      </dialog>

      {!!status?.history.length && <div className="rounded-2xl border border-slate-200 bg-white p-5">
        <h3 className="mb-3 flex items-center gap-2 font-bold"><History className="h-5 w-5" /> تاریخچه جوایز</h3>
        <ul className="divide-y divide-slate-100 text-sm">
          {status.history.map(item => <li key={item._id} className="space-y-1 py-3">
            <p className="font-semibold">{item.prizeSnapshot.title}</p>
            <p className="text-xs text-slate-500">{SPIN_PRIZE_TYPE_FA[item.prizeSnapshot.type]} · {formatTehran(item.createdAt)}</p>
            {item.applied && <PrizeDetails prize={item.prizeSnapshot} />}
          </li>)}
        </ul>
      </div>}
    </section>
  );
}

function point(radius: number, degrees: number) {
  const radians = (degrees - 90) * Math.PI / 180;
  return { x: 150 + radius * Math.cos(radians), y: 150 + radius * Math.sin(radians) };
}

function WheelFace({ segments }: { segments: WheelSegment[] }) {
  const angle = 360 / Math.max(1, segments.length);
  return (
    <svg viewBox="0 0 300 300" className="block h-auto w-full" aria-hidden="true">
      {segments.map((segment, index) => {
        const start = point(143, index * angle);
        const end = point(143, (index + 1) * angle);
        const center = (index + 0.5) * angle;
        const label = point(96, center);
        return (
          <g key={segment.id}>
            {segments.length === 1 ? <circle cx="150" cy="150" r="143" fill={segment.color} /> :
              <path d={`M150 150 L${start.x} ${start.y} A143 143 0 ${angle > 180 ? 1 : 0} 1 ${end.x} ${end.y} Z`}
                fill={segment.color} stroke="#0f172a" strokeWidth="2" />}
            <text x={label.x} y={label.y} textAnchor="middle" dominantBaseline="middle"
              transform={`rotate(${center > 90 && center < 270 ? center - 180 : center},${label.x},${label.y})`}
              fill="white" stroke="#0f172a" strokeWidth="2.5" paintOrder="stroke"
              fontSize={segments.length > 9 ? 9 : 12} fontWeight="bold">
              {segment.title.length > 16 ? segment.title.slice(0, 15) + "…" : segment.title}
            </text>
          </g>
        );
      })}
      <circle cx="150" cy="150" r="144" fill="none" stroke="#cbd5e1" strokeWidth="3" />
      <circle cx="150" cy="150" r="25" fill="#0f172a" stroke="#e2e8f0" strokeWidth="3" />
      <path d="M153 137l-12 15h8l-2 11 12-15h-8z" fill="#fde68a" />
    </svg>
  );
}

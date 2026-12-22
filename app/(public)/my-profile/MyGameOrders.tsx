"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "@/app/components/navigation/NavigationFeedback";
import { CalendarClock, Gamepad2, MapPin, RefreshCw, Wrench } from "lucide-react";
import InstallationGameSummary from "@/app/components/games/InstallationGameSummary";
import { isCopyInstallation, installationFeeFromQuote } from "@/lib/appointments/games";
import { courierWorkflow, serviceAmountFinalized } from "@/lib/appointments/courier-policy";
import CourierProgress from "@/app/components/appointments/CourierProgress";
import type { AppointmentItem } from "@/types/appointments";
import type { CustomerServiceReview, DeliveryReviewSlot } from "@/lib/review-status";
import ServiceReviewButton from "./ServiceReviewButton";
import DeliveryReviewButton from "./DeliveryReviewButton";
import { ButtonLoading, Skeleton } from "@/app/components/loading/LoadingSystem";
import { freeShippingLabels } from "@/lib/shipping";
import { serviceCheckoutPath } from "@/lib/profileRoutes";


const statusLabel: Record<string, string> = {
  pending: "در انتظار تأیید",
  confirmed: "تأییدشده",
  completed: "انجام‌شده",
  cancelled: "لغوشده",
  no_show: "عدم مراجعه",
  rejected: "ردشده",
};

const statusClass: Record<string, string> = {
  pending: "bg-amber-50 text-amber-700 border-amber-200",
  confirmed: "bg-blue-50 text-blue-700 border-blue-200",
  completed: "bg-emerald-50 text-emerald-700 border-emerald-200",
  cancelled: "bg-slate-100 text-slate-600 border-slate-200",
  no_show: "bg-orange-50 text-orange-700 border-orange-200",
  rejected: "bg-rose-50 text-rose-700 border-rose-200",
};

const devices: Record<string, string> = {
  xbox: "Xbox",
  ps5: "PlayStation 5",
  ps4: "PlayStation 4",
  "xbox-series": "Xbox Series",
  "xbox-one": "Xbox One",
};

const issues: Record<string, string> = {
  power: "روشن‌نشدن",
  display: "مشکل تصویر",
  controller: "دسته",
  sound: "صدا",
  overheating: "داغ‌شدن",
  other: "سایر",
};

function dateTime(value: string) {
  return new Intl.DateTimeFormat("fa-IR-u-ca-persian", {
    timeZone: "Asia/Tehran",
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}
export default function MyGameOrders() {
  const search = useSearchParams();
  const paymentResult = search.get("servicePayment");
  const [appointments, setAppointments] = useState<(AppointmentItem & { deliveryReview?: DeliveryReviewSlot; serviceReview?: CustomerServiceReview | null })[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [working, setWorking] = useState("");
  const focusedAppointment = useRef("");

  const appointmentRequest = useRef<AbortController | undefined>(undefined);
  const load = useCallback(async (background = false) => {
    if (background && appointmentRequest.current) return;
    appointmentRequest.current?.abort();
    const controller = new AbortController();
    appointmentRequest.current = controller;
    if (!background) { setLoading(true); setError(""); }
    try {
      const appointmentsResponse = await fetch("/api/profile/appointments", {
        cache: "no-store", signal: controller.signal,
      });
      if (!appointmentsResponse.ok) throw new Error("نوبت‌ها دریافت نشدند؛ دوباره تلاش کنید.");
      const appointmentsData = await appointmentsResponse.json();
      if (controller.signal.aborted) return;
      setAppointments(
        Array.isArray(appointmentsData.appointments)
          ? appointmentsData.appointments
          : [],
      );
      setError("");
    } catch {
      if (!background && !controller.signal.aborted) setError("نوبت‌ها دریافت نشدند؛ صفحه را تازه‌سازی کنید.");
    } finally {
      if (appointmentRequest.current === controller) {
        appointmentRequest.current = undefined;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void load();
    const refresh = () => { if (!document.hidden) void load(true); };
    const timer = window.setInterval(refresh, 45_000);
    window.addEventListener("focus", refresh);
    return () => { appointmentRequest.current?.abort(); window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [load]);

  useEffect(() => {
    if (loading || appointments.length === 0) return;
    const target = window.location.hash.slice(1);
    if (!/^appointment-[a-f0-9]{24}$/i.test(target) || focusedAppointment.current === target) return;
    const appointmentId = target.slice("appointment-".length);
    if (!appointments.some((appointment) => appointment._id === appointmentId)) return;
    // The order cards are rendered after an API call; native anchor scrolling can run too early.
    focusedAppointment.current = target;
    document.getElementById(target)?.scrollIntoView({ block: "start" });
  }, [loading, appointments]);



  const cancel = async (appointmentId: string) => {
    setWorking(appointmentId);
    try {
      const response = await fetch("/api/profile/appointments", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel", appointmentId }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "نوبت لغو نشد؛ دوباره تلاش کنید.");
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "نوبت لغو نشد؛ دوباره تلاش کنید.");
    } finally {
      setWorking("");
    }
  };

  if (loading) {
    return <div role="status" aria-busy="true" className="grid gap-4 xl:grid-cols-2"><span className="sr-only">در حال دریافت نوبت‌ها…</span>{Array.from({ length: 4 }).map((_, index) => <div key={index} aria-hidden="true" className="rounded-3xl border border-slate-200 bg-white p-4"><Skeleton className="h-12 w-full rounded-xl" /><Skeleton className="mt-4 h-5 w-3/4 rounded" /><Skeleton className="mt-3 h-20 w-full rounded-xl" /></div>)}</div>;
  }

  return (
    <section className="space-y-5">
      {paymentResult && <p role="status" className="rounded-xl bg-blue-50 p-4 text-sm text-blue-900">{paymentResult === "paid" ? "پرداخت شما با موفقیت ثبت شد." : paymentResult === "pending" ? "نتیجه پرداخت هنوز تأیید نشده است؛ برای بررسی دوباره، پرداخت همان درخواست را باز کنید." : "پرداخت انجام نشد؛ می‌توانید دوباره تلاش کنید."}</p>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-black text-slate-900">نوبت‌ها و خدمات من</h1>
        </div>
        <Link href="/my-profile?step=6" className="rounded-xl bg-[#001A6E] px-4 py-2.5 text-sm font-bold text-white">دریافت نوبت</Link>
      </div>

      {error && (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
          <span>{error}</span>
          <button type="button" onClick={() => void load()} className="inline-flex items-center gap-1 font-bold"><RefreshCw className="h-4 w-4" /> تلاش دوباره</button>
        </div>
      )}

      {appointments.length === 0 ? !error && (
        <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-8 text-center">
          <CalendarClock className="mx-auto h-10 w-10 text-slate-300" />
          <p className="mt-3 font-bold text-slate-800">هنوز نوبتی ثبت نکرده‌اید</p>
          <p className="mt-1 text-sm text-slate-500">برای نصب بازی یا پذیرش تعمیرات، یک زمان آزاد انتخاب کنید.</p>
        </div>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {appointments.map((item) => {
            const workflow = courierWorkflow(item);
            const finalized = serviceAmountFinalized(item);
            const ServiceIcon = item.serviceType === "repair" ? Wrench : Gamepad2;
            const cancellable = (!item.courier || ["pending", "scheduled"].includes(item.courier.status)) && ["pending", "confirmed"].includes(item.status) && new Date(item.startsAt) > new Date();
            return (
              <article id={`appointment-${item._id}`} key={item._id} className="scroll-mt-28 overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm target:border-blue-500 target:ring-2 target:ring-blue-200">
                <header className="flex items-start justify-between gap-3 border-b border-slate-100 bg-slate-50 p-4">
                  <div className="flex items-center gap-3">
                    <span className="rounded-xl bg-blue-100 p-2 text-[#001A6E]"><ServiceIcon className="h-5 w-5" /></span>
                    <div>
                      <h3 className="font-black text-slate-900">{item.serviceType === "repair" ? "پذیرش تعمیرات" : "نصب بازی"}</h3>
                      <p className="mt-1 font-mono text-xs text-slate-500" dir="ltr">{item.trackingCode}</p>
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-2">
                    <span className={`rounded-full border px-2.5 py-1 text-[11px] font-bold ${statusClass[item.status]}`}>{item.status === "confirmed" && finalized ? "انجام خدمت، در انتظار تحویل" : statusLabel[item.status]}</span>
                    <span className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${item.fulfillment === "courier" ? "bg-cyan-50 text-cyan-700" : "bg-blue-50 text-[#001A6E]"}`}>{item.fulfillment === "courier" ? "ارسال با پیک" : "مراجعه حضوری"}</span>
                  </div>
                </header>
                <div className="space-y-3 p-4 text-sm">
                  <p className="flex items-start gap-2 text-slate-700"><CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-[#001A6E]" /><strong>{dateTime(item.startsAt)}</strong></p>
                  <p className="text-slate-600">دستگاه: <strong className="text-slate-900">{devices[item.device] || item.device}</strong></p>
                  {item.storeOrderDeliveryCode && <p className="text-sm font-bold text-slate-800">
                    کد تحویل <bdi dir="ltr">{item.storeOrderDeliveryCode.replace(/\d/g, digit => "۰۱۲۳۴۵۶۷۸۹"[Number(digit)])}</bdi>
                  </p>}
                  {item.installationType && <p className="text-slate-600">نوع نصب: <strong className="text-slate-900">{item.installationType === "copy" ? "کپی‌خور" : "اکانتی / قانونی"}</strong></p>}
                  <InstallationGameSummary games={item.selectedGames} showPrices={isCopyInstallation(item)} />
                  {isCopyInstallation(item) && <p className="text-sm font-bold">هزینه نصب: {installationFeeFromQuote(item.selectedGames ?? [], item.pricing?.serviceBaseAmount ?? item.pricing?.baseAmount) === null ? "پس از بررسی" : `${installationFeeFromQuote(item.selectedGames ?? [], item.pricing?.serviceBaseAmount ?? item.pricing?.baseAmount)!.toLocaleString("fa-IR")} تومان`}</p>}
                  {item.repairIssue && <p className="text-slate-600">مشکل: <strong className="text-slate-900">{issues[item.repairIssue] || item.repairIssue}</strong></p>}
                  {item.description && <p className="rounded-xl bg-slate-50 p-3 leading-6 text-slate-600">{item.description}</p>}
                  {item.fulfillment === "courier" && item.courier?.addressSnapshot ? <p className="flex items-start gap-2 rounded-xl bg-cyan-50 p-3 text-xs leading-6 text-cyan-900"><MapPin className="mt-0.5 h-4 w-4 shrink-0" /> {item.courier.addressSnapshot.city}، {item.courier.addressSnapshot.address}</p> : <p className="flex items-start gap-2 rounded-xl bg-blue-50 p-3 text-xs leading-6 text-blue-900"><MapPin className="mt-0.5 h-4 w-4 shrink-0" /> خیابان ناصریه بین کوچه ۲ و ۴ نبش داروخانه مادر</p>}
                  {item.courier?.pickupDepartureAt && <p className="text-sm font-bold text-slate-700">
                    حرکت برنامه‌ریزی‌شدهٔ پیک {dateTime(item.courier.pickupDepartureAt)}
                  </p>}
                  {item.pricing?.shippingFreeReason && <p className="text-sm font-bold text-emerald-700">{freeShippingLabels[item.pricing.shippingFreeReason]}</p>}
                  {item.fulfillment === "courier" && item.courier && (
                    <div className="rounded-2xl border border-slate-200 p-3"><p className="text-xs font-bold text-slate-700">{item.courier.status === "cancelled" ? "پیک لغو شد" : "مسیر رفت‌وبرگشت پیک"}</p><div className="mt-3"><CourierProgress workflow={workflow} /></div><div className="mt-3 border-t border-slate-100 pt-3 text-xs text-slate-600"><div className="flex justify-between"><span>هزینه پیک</span><strong>{item.pricing?.shippingFinalAmount !== undefined ? `${item.pricing.shippingFinalAmount.toLocaleString("fa-IR")} تومان` : item.courier.finalShippingCost !== undefined ? `${item.courier.finalShippingCost.toLocaleString("fa-IR")} تومان` : "نامشخص"}</strong></div></div></div>
                  )}
                  <div className="flex items-center justify-between gap-3 border-t border-slate-100 pt-3">
                    <span className="text-xs text-slate-500">
                      {item.pricing?.known
                        ? `${finalized ? "مبلغ نهایی" : "جمع سفارش"}: ${(item.pricing.finalAmount || 0).toLocaleString("fa-IR")} تومان`
                        : "هزینه پس از بررسی مشخص می‌شود"}
                    </span>
                    {item.payment?.status === "paid" ? <span className="text-xs font-bold text-emerald-700">{item.payment.method === "in_store" ? "پرداخت حضوری ثبت شد" : "پرداخت موفق"}{item.payment.refId ? ` · کد پیگیری ${item.payment.refId}` : ""}</span> : item.fulfillment === "in_store" && finalized ? (
                      <span className="text-xs font-bold text-slate-600">پرداخت هنگام تحویل حضوری</span>
                    ) : finalized && item.pricing?.known && Number(item.pricing.finalAmount) > 0 ? (
                      <Link href={serviceCheckoutPath(item._id)} className="rounded-xl bg-blue-800 px-4 py-2 text-xs font-bold text-white">افزودن به سبد و پرداخت</Link>
                    ) : null}
                    {cancellable && (
                      <button type="button" disabled={working === item._id} onClick={() => void cancel(item._id)} className="rounded-xl border border-rose-200 px-3 py-2 text-xs font-bold text-rose-700 disabled:opacity-50">
                        {working === item._id ? <ButtonLoading label="در حال لغو…" /> : "لغو نوبت"}
                      </button>
                    )}
                  </div>
                  {item.serviceReview !== undefined && <ServiceReviewButton appointment={item._id} courier={item.fulfillment === "courier"} initial={item.serviceReview} />}
                  {item.deliveryReview && <DeliveryReviewButton source="appointment" target={item._id} slot={item.deliveryReview} />}
                  {isCopyInstallation(item) && item.pricing?.known && (
                    <Link href={`/my-profile/game-orders/${item._id}/invoice`} className="inline-flex rounded-xl border border-blue-200 px-3 py-2 text-xs font-bold text-blue-900">
                      مشاهده صورتحساب
                    </Link>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

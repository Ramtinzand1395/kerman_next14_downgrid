import { CalendarClock, Gamepad2, Trash2, Wrench } from "lucide-react";
import Link from "@/app/components/navigation/NavigationFeedback";
import { formatPrice } from "@/helpers/Price";
import type { ServiceCartLine } from "@/lib/appointments/cart-line";
import { profileRoute } from "@/lib/profileRoutes";

const devices: Record<string, string> = {
  ps4: "PS4", ps5: "PS5", xbox: "Xbox", "xbox-series": "Xbox Series", "xbox-one": "Xbox One",
};

export default function ServiceCartItem({ service, remove }: { service: ServiceCartLine; remove: () => void }) {
  const { id, serviceType, device, fulfillment, trackingCode, description, gameNames, gameCount, servicePrice, courierFee, discount, amount } = service;
  const repair = serviceType === "repair";
  const installation = serviceType === "game_install";
  const Icon = repair ? Wrench : installation ? Gamepad2 : CalendarClock;
  const name = repair ? "تعمیرات کنسول" : installation ? "نصب بازی" : "سفارش خدمات";
  const consoleName = devices[device] ?? device;
  const delivery = fulfillment === "courier" ? "پیک" : "حضوری";

  return (
    <article data-cart-item={service.kind} className="space-y-4 rounded-2xl border border-blue-100 bg-blue-50/60 p-4">
      <header className="flex items-start gap-3">
        <Icon aria-hidden="true" className="h-10 w-10 shrink-0 rounded-lg bg-white p-2 text-blue-900" />
        <div className="min-w-0">
          <h3 className="font-bold text-slate-900">{name} {consoleName && <bdi>{consoleName}</bdi>} {delivery === "پیک" ? "با پیک" : "حضوری"}</h3>
          <p className="mt-1 text-sm text-slate-600">شماره سفارش <bdi className="break-all font-semibold">{trackingCode}</bdi></p>
        </div>
      </header>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        <div><dt className="text-slate-600">نوع دریافت خدمات</dt><dd className="font-semibold">{delivery}</dd></div>
        {consoleName && <div><dt className="text-slate-600">نوع کنسول</dt><dd className="font-semibold"><bdi>{consoleName}</bdi></dd></div>}
      </dl>
      {gameNames.length > 0 && <p className="text-sm leading-6 text-slate-700">بازی‌ها <bdi>{gameNames.join("، ")}</bdi>
        {gameCount > gameNames.length && ` و ${(gameCount - gameNames.length).toLocaleString("fa-IR")} بازی دیگر`}
      </p>}
      {description && <p className="whitespace-pre-wrap break-words text-sm leading-6 text-slate-700">{description}</p>}
      <dl className="space-y-2 border-t border-blue-100 pt-3 text-sm">
        <div className="flex justify-between gap-3"><dt>مبلغ تأییدشدهٔ خدمات</dt><dd>{formatPrice(servicePrice)} تومان</dd></div>
        {service.gamePrice !== undefined && <>
          <div className="flex justify-between gap-3"><dt>جمع قیمت بازی‌های قیمت‌دار</dt><dd>{service.gamePrice == null ? "نامشخص" : `${formatPrice(service.gamePrice)} تومان`}</dd></div>
          <div className="flex justify-between gap-3"><dt>هزینه نصب</dt><dd>{service.installationPrice == null ? "نامشخص" : `${formatPrice(service.installationPrice)} تومان`}</dd></div>
        </>}
        {courierFee > 0 && <div className="flex justify-between gap-3"><dt>هزینهٔ پیک خدمات</dt><dd>{formatPrice(courierFee)} تومان</dd></div>}
        {discount > 0 && <div className="flex justify-between gap-3 text-emerald-800"><dt>تخفیف سفارش خدمات</dt><dd>{formatPrice(discount)} تومان</dd></div>}
        <div className="flex justify-between gap-3 font-black text-blue-950"><dt>مبلغ نهایی خدمات</dt><dd>{formatPrice(amount)} تومان</dd></div>
      </dl>
      <footer className="flex flex-wrap gap-3">
        <Link href={`${profileRoute("services")}#appointment-${id}`} className="inline-flex min-h-11 items-center rounded-xl border border-blue-200 bg-white px-3 text-sm font-bold text-blue-900">مشاهدهٔ جزئیات سفارش</Link>
        <button type="button" onClick={remove} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-rose-200 bg-white px-3 text-sm font-bold text-rose-700">
          <Trash2 aria-hidden="true" className="h-4 w-4" /> حذف از سبد خرید
        </button>
      </footer>
    </article>
  );
}

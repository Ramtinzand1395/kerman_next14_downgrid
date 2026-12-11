import { getServerSession } from "next-auth";
import { notFound, redirect } from "next/navigation";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import InstallationGameSummary from "@/app/components/games/InstallationGameSummary";
import Link from "@/app/components/navigation/NavigationFeedback";
import { findCheckoutAppointment, isPayableAppointment } from "@/lib/appointments/checkout";
import { walletStartPay } from "@/lib/loyalty/wallet-zarinpal";
import dbConnect from "@/lib/mongodb";
import { profileRoute, serviceCheckoutPath } from "@/lib/profileRoutes";
import ServiceCheckoutForm from "./ServiceCheckoutForm";

export const metadata = { title: "تسویه‌حساب خدمات", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function ServiceCheckoutPage({ params }: { params: { appointmentId: string } }) {
  const id = params.appointmentId.toLowerCase();
  if (!/^[a-f0-9]{24}$/.test(id)) notFound();
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) redirect(`/auth/login?callbackUrl=${encodeURIComponent(serviceCheckoutPath(id))}`);
  await dbConnect();
  const item = await findCheckoutAppointment(id, session.user.id);
  if (!item) notFound();

  const orders = profileRoute("orders", { ordersTab: "games" }) + "#appointment-" + id;
  const paid = item.payment?.status === "paid";
  const legacyAuthority = item.payment?.status === "pending" && !item.payment.checkoutAttempt
    && /^A[0-9A-Za-z]+$/.test(item.payment.authority ?? "") ? item.payment.authority : undefined;
  const rows = [
    { label: item.serviceType === "game_install" ? "هزینه نصب" : "هزینه خدمات", amount: item.pricing?.serviceBaseAmount ?? item.pricing?.baseAmount },
    { label: "هزینه پیک", amount: item.pricing?.shippingBaseAmount ?? 0 },
    { label: "تخفیف خدمات", amount: -(item.pricing?.serviceDiscountAmount ?? item.pricing?.discountAmount ?? 0) },
    { label: "تخفیف پیک", amount: -(item.pricing?.shippingDiscountAmount ?? 0) },
  ];

  return (
    <main dir="rtl" className="mx-auto max-w-3xl space-y-4 px-4 py-8">
      <Link href={orders} className="inline-block text-sm font-bold text-blue-900">بازگشت به سفارش</Link>
      <article className="space-y-5 rounded-3xl border border-slate-200 bg-white p-5 sm:p-8">
        <header>
          <h1 className="text-2xl font-black text-slate-900">تسویه‌حساب خدمات</h1>
          <p className="mt-2 text-sm text-slate-600">
            {item.serviceType === "game_install" ? "نصب بازی" : "تعمیر کنسول"}
            {" · "}<bdi>{item.device.toUpperCase()}</bdi>{" · "}<bdi>{item.trackingCode}</bdi>
          </p>
        </header>
        <InstallationGameSummary games={item.selectedGames} showPrices />
        {item.pricing?.known && <dl className="space-y-2 rounded-2xl bg-slate-50 p-4 text-sm">
          {rows.map(({ label, amount }) => amount == null ? null : <div key={label} className="flex justify-between gap-3">
            <dt>{label}</dt><dd className="font-bold">{amount.toLocaleString("fa-IR")} تومان</dd>
          </div>)}
          <div className="flex justify-between gap-3 border-t border-slate-200 pt-3 font-black text-blue-950">
            <dt>مبلغ نهایی</dt><dd>{Number(item.pricing.finalAmount).toLocaleString("fa-IR")} تومان</dd>
          </div>
        </dl>}
        {paid ? <p role="status" className="font-bold text-emerald-700">پرداخت این درخواست ثبت شده است.</p>
          : !isPayableAppointment(item) ? <p role="status" className="text-slate-700">این درخواست در حال حاضر قابل پرداخت نیست.</p>
          : legacyAuthority ? <div className="space-y-3">
            <p className="text-sm text-slate-700">برای این درخواست قبلاً یک پرداخت در زرین‌پال آغاز شده است.</p>
            <a href={walletStartPay(legacyAuthority)} className="inline-block rounded-xl bg-blue-900 px-4 py-2 font-bold text-white">ادامه پرداخت قبلی</a>
          </div> : <ServiceCheckoutForm appointmentId={id} ordersHref={orders} />}
      </article>
    </main>
  );
}

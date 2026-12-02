import type { Metadata } from "next";
import Link from "@/app/components/navigation/NavigationFeedback";

export const metadata: Metadata = {
  alternates: {
    canonical: "/payment-pending",
  },
  robots: {
    index: false,
    follow: false,
  },
};

interface PaymentPendingPageProps {
  searchParams: {
    orderId?: string;
    authority?: string;
    refId?: string;
    hybrid?: string;
    review?: string;
  };
}

export default async function PaymentPendingPage({
  searchParams,
}: PaymentPendingPageProps) {
  const params = searchParams;
  const historical = params.review === "historical";

  return (
    <main className="mx-auto max-w-2xl p-6">
      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-amber-900">
        <h1 className="text-2xl font-bold">{historical ? "وضعیت پرداخت در حال بررسی است" : "پرداخت ثبت شد، در حال بررسی ⏳"}</h1>
        <p className="mt-3 text-sm leading-7">
          {historical ? "نتیجه پرداخت هنوز مشخص نیست. برای پیگیری با پشتیبانی تماس بگیرید."
            : params.hybrid === "refund_required"
            ? "پرداخت درگاه تأیید شد. سفارش ثبت نشد و مبلغ درگاه در صف بررسی بازپرداخت است."
            : params.hybrid === "pending" ? "وضعیت پرداخت هنوز قطعی نیست. می‌توانید همین پرداخت را دوباره بررسی کنید."
            : "پرداخت شما ثبت شده است. تیم پشتیبانی وضعیت سفارش یا بازپرداخت را بررسی می‌کند."}
        </p>

        <div className="mt-4 space-y-2 rounded-xl bg-white p-4 text-sm">
          {params.orderId && (
            <p>
              <span className="font-semibold">شناسه سفارش:</span> {params.orderId}
            </p>
          )}
          {params.authority && (
            <p>
              <span className="font-semibold">Authority:</span> {params.authority}
            </p>
          )}
          {params.refId && (
            <p>
              <span className="font-semibold">Ref ID:</span> {params.refId}
            </p>
          )}
        </div>

        <div className="mt-5 flex flex-wrap gap-3">
          {params.hybrid === "pending" && params.authority && (
            <Link className="rounded-lg border border-amber-300 px-4 py-2 text-sm font-semibold"
              href={"/api/payment-zarinpal/verify?" + new URLSearchParams({ Authority: params.authority, Status: "OK" })}>
              بررسی دوباره پرداخت
            </Link>
          )}
          <Link
            href="/my-profile"
            className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white"
          >
            مشاهده سفارش‌ها
          </Link>
          <Link
            href="/"
            className="rounded-lg border border-amber-300 px-4 py-2 text-sm font-semibold"
          >
            بازگشت به صفحه اصلی
          </Link>
        </div>
      </div>
    </main>
  );
}

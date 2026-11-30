export default function PaymentBreakdown({ split }: { split: { wallet: number; gateway: number } }) {
  return (
    <>
      <div className="flex flex-wrap justify-between gap-x-3">
        <dt>پرداخت از کیف پول</dt><dd className="font-bold">{split.wallet.toLocaleString("fa-IR")} تومان</dd>
      </div>
      <div className="flex flex-wrap justify-between gap-x-3">
        <dt>پرداخت از زرین‌پال</dt><dd className="font-bold">{split.gateway.toLocaleString("fa-IR")} تومان</dd>
      </div>
    </>
  );
}

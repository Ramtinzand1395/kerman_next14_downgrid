"use client";

import { useEffect, useState } from "react";
import { toast } from "react-toastify";

type PendingRefund = { _id: string; authority: string; paymentRefId?: number; gatewayAmount: number; refundReference?: string };

export default function HybridRefundReview() {
  const [items, setItems] = useState<PendingRefund[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/admin/order/hybrid-refunds", { signal: controller.signal })
      .then(async (response) => { if (response.ok) setItems((await response.json()).items ?? []); })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  if (!items.length) return null;

  async function record(item: PendingRefund, reference: FormDataEntryValue | null) {
    setBusy(item._id);
    try {
      const response = await fetch("/api/admin/order/hybrid-refunds", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item._id, amount: item.gatewayAmount, reference }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "ثبت بازپرداخت انجام نشد.");
      setItems((current) => current.map((row) => row._id === item._id ? { ...row, refundReference: String(reference).trim().toUpperCase() } : row));
      toast.success("مرجع بازپرداخت ثبت شد و در انتظار تطبیق است.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "ثبت بازپرداخت انجام نشد.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="mb-5 space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-4">
      <h2 className="font-bold">بازپرداخت‌های درگاه در انتظار بررسی</h2>
      <p className="text-sm">پس از تأیید بازگشت وجه در پنل درگاه، مبلغ و شماره مرجع را با این پرداخت تطبیق دهید و مرجع را ثبت کنید.</p>
      {items.map((item) => (
        <form key={item._id} className="flex flex-wrap items-end gap-3 rounded-lg bg-white p-3 text-sm"
          onSubmit={(event) => { event.preventDefault(); void record(item, new FormData(event.currentTarget).get("reference")); }}>
          <div className="min-w-0 space-y-1">
            <p>مبلغ درگاه {item.gatewayAmount.toLocaleString("fa-IR")} تومان</p>
            <p className="break-all font-mono" dir="ltr">{item.authority}</p>
            {item.paymentRefId && <p>مرجع پرداخت {item.paymentRefId}</p>}
          </div>
          {item.refundReference ? <p className="text-amber-900">مرجع ثبت‌شده {item.refundReference} · در انتظار تطبیق</p> : <>
          <label className="min-w-0 flex-1">مرجع بازپرداخت
            <input dir="ltr" name="reference" required minLength={3} maxLength={100} className="mt-1 block w-full rounded border p-2" />
          </label>
          <button type="submit" disabled={busy !== null} className="rounded bg-amber-700 px-3 py-2 text-white disabled:opacity-50">ثبت مرجع</button></>}
        </form>
      ))}
    </section>
  );
}

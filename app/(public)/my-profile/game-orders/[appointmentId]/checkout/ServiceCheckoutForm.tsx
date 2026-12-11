"use client";

import { useEffect, useRef, useState } from "react";
import PaymentBreakdown from "@/app/components/PaymentBreakdown";
import { ButtonLoading } from "@/app/components/loading/LoadingSystem";

type Quote = {
  confirmation: string;
  requestId?: string;
  summary: { payable: number };
  availableBalance: number;
  walletAmount: number;
  gatewayAmount: number;
  blocked: boolean;
};

export default function ServiceCheckoutForm({ appointmentId, ordersHref }: { appointmentId: string; ordersHref: string }) {
  const request = useRef<{ confirmation: string; id: string } | null>(null);
  const submitting = useRef(false);
  const [useWallet, setUseWallet] = useState(true);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [paying, setPaying] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/payment-hybrid", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "quote", useWallet, payload: { appointmentId } }),
      signal: controller.signal,
    }).then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      if (!controller.signal.aborted) setQuote(result.quote);
    }).catch((failure) => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "مبلغ قابل پرداخت دریافت نشد.");
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [appointmentId, useWallet, revision]);

  function refreshQuote() {
    setError("");
    setQuote(null);
    setLoading(true);
    setRevision((value) => value + 1);
  }

  async function pay() {
    if (!quote || quote.blocked || submitting.current) return;
    submitting.current = true;
    setPaying(true);
    setError("");
    try {
      if (request.current?.confirmation !== quote.confirmation) {
        request.current = { confirmation: quote.confirmation, id: quote.requestId ?? crypto.randomUUID() };
      }
      const response = await fetch("/api/payment-hybrid", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start", payload: { appointmentId }, useWallet,
          requestId: quote.requestId ?? request.current.id, confirmation: quote.confirmation }),
      });
      const result = await response.json();
      if (result.code === "RESERVATION_EXPIRED") {
        request.current = null;
        refreshQuote();
        return;
      }
      if (!response.ok) {
        if (result.code === "QUOTE_CHANGED" || result.code === "SERVICE_PAYMENT_IN_PROGRESS" || result.code === "GATEWAY_REJECTED") {
          request.current = null;
          refreshQuote();
        }
        throw new Error(result.error);
      }
      if (result.appointmentId === appointmentId) {
        const destination = new URL(ordersHref, location.origin);
        destination.searchParams.set("servicePayment", "paid");
        location.assign(destination);
      } else if (result.url) {
        location.assign(result.url);
      } else if (result.pending && result.authority) {
        location.assign("/api/payment-zarinpal/verify?" + new URLSearchParams({ Authority: result.authority, Status: "OK" }));
      } else {
        setError("درخواست پرداخت در حال آماده‌سازی است. دوباره وضعیت را بررسی کنید.");
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "پرداخت آغاز نشد. دوباره تلاش کنید.");
    } finally {
      submitting.current = false;
      setPaying(false);
    }
  }

  return (
    <section className="space-y-3 border-t border-slate-200 pt-4" aria-label="روش پرداخت">
      {loading && <p role="status"><ButtonLoading label="در حال بررسی مبلغ و کیف پول…" /></p>}
      {error && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
      {!loading && !quote && <button type="button" onClick={refreshQuote} className="rounded-lg border px-3 py-2 text-sm">بررسی دوباره</button>}
      {quote && <>
        {!quote.requestId && <label className="flex items-center gap-2 text-sm font-bold">
          <input type="checkbox" checked={useWallet} disabled={paying} onChange={(event) => {
            setUseWallet(event.target.checked);
            setQuote(null);
            setError("");
            setLoading(true);
          }} />
          استفاده از موجودی کیف پول ({quote.availableBalance.toLocaleString("fa-IR")} تومان)
        </label>}
        <dl className="space-y-2 rounded-xl bg-blue-50 p-4 text-sm">
          <PaymentBreakdown split={{ wallet: quote.walletAmount, gateway: quote.gatewayAmount }} />
        </dl>
        {quote.blocked && <p role="status" className="text-sm text-rose-800">ماندهٔ پرداخت کمتر از حداقل مبلغ درگاه است.</p>}
        <button type="button" onClick={() => void pay()} disabled={paying || quote.blocked}
          className="rounded-xl bg-blue-900 px-4 py-2 font-bold text-white disabled:opacity-50">
          {paying ? <ButtonLoading label="در حال آماده‌سازی پرداخت…" />
            : quote.requestId ? "ادامه پرداخت" : quote.gatewayAmount ? "ادامه پرداخت با زرین‌پال" : "پرداخت با کیف پول"}
        </button>
      </>}
    </section>
  );
}

"use client";
// app/(public)/my-profile/MyWallet.tsx
// کیف پول کاربر: موجودی، اعتبار در حال انقضا، شارژ از طریق زرین‌پال،
// و تاریخچه تراکنش‌ها با صفحه‌بندی و فیلتر نوع.
import MoneyInput from "@/app/components/forms/MoneyInput";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import Skeleton from "react-loading-skeleton";
import { toast } from "react-toastify";
import { Wallet, CreditCard, History, ChevronLeft, ChevronRight } from "lucide-react";
import { toPersianDate } from "@/helpers/toPersianDate";
import { formatTehran } from "@/lib/campaigns/tehran";
import {
  apiFetch,
  faNum,
  toman,
  Paged,
  WALLET_TX_STATUS_CLASS,
  WALLET_TX_STATUS_FA,
  WALLET_TX_TYPE_FA,
} from "@/lib/loyalty/ui";
import { WALLET_TX_TYPES, WalletTxStatus, WalletTxType } from "@/types/loyalty";

interface WalletSummary {
  permanentBalance: number;
  expiringSoon: number;
  expiringCredits: { amount: number; expiresAt: string }[];
  isActive: boolean;
}

interface WalletTx {
  _id: string;
  type: WalletTxType;
  status: WalletTxStatus;
  amount: number;
  balanceAfter?: number;
  description?: string;
  createdAt: string;
}

const CHARGE_PRESETS = [50_000, 100_000, 200_000, 500_000, 1_000_000];

const chargeRequestStorageKey = "kerman-wallet-charge-request";
const outcomeMessage: Record<string, string> = {
  success: "شارژ به موجودی کیف پول اضافه شد.",
  cancelled: "پرداخت لغو شد.",
  failed: "درگاه پرداخت را تأیید نکرد.",
  pending: "تأیید شارژ در انتظار بررسی است.",
};

export default function MyWallet() {
  const params = useSearchParams();
  const callbackOutcome = params.get("charge") || "";
  const [chargeOutcome, setChargeOutcome] = useState(callbackOutcome);
  const retryAuthority = params.get("authority");
  const chargeRequest = useRef<{ amount: number; requestId: string } | null>(null);

  function rememberCharge(value: typeof chargeRequest.current) {
    chargeRequest.current = value;
    try {
      if (value) sessionStorage.setItem(chargeRequestStorageKey, JSON.stringify(value));
      else sessionStorage.removeItem(chargeRequestStorageKey);
    } catch {
      // The in-memory key still covers retries on this page.
    }
  }

  useEffect(() => {
    if (callbackOutcome && Object.hasOwn(outcomeMessage, callbackOutcome)) setChargeOutcome(callbackOutcome);
    if (["success", "cancelled", "failed"].includes(callbackOutcome)) {
      rememberCharge(null);
      const url = new URL(window.location.href);
      url.searchParams.delete("charge");
      window.history.replaceState(null, "", url);
      return;
    }
    try {
      chargeRequest.current = JSON.parse(sessionStorage.getItem(chargeRequestStorageKey) || "null");
    } catch {
      chargeRequest.current = null;
    }
  }, [callbackOutcome]);

  const [summary, setSummary] = useState<WalletSummary | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(true);

  const [amount, setAmount] = useState<number>(100_000);
  const [charging, setCharging] = useState(false);

  const [txs, setTxs] = useState<Paged<WalletTx> | null>(null);
  const [loadingTxs, setLoadingTxs] = useState(true);
  const [page, setPage] = useState(1);
  const [typeFilter, setTypeFilter] = useState<"" | WalletTxType>("");

  const loadSummary = useCallback(async () => {
    setLoadingSummary(true);
    const res = await apiFetch<WalletSummary>("/api/wallet");
    if (res.ok && res.data) setSummary(res.data);
    else if (res.error) toast.error(res.error);
    setLoadingSummary(false);
  }, []);

  const loadTxs = useCallback(async () => {
    setLoadingTxs(true);
    const q = new URLSearchParams({ page: String(page), limit: "10" });
    if (typeFilter) q.set("type", typeFilter);
    const res = await apiFetch<Paged<WalletTx>>(`/api/wallet/transactions?${q}`);
    if (res.ok && res.data) setTxs(res.data);
    else if (res.error) toast.error(res.error);
    setLoadingTxs(false);
  }, [page, typeFilter]);

  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

  useEffect(() => {
    loadTxs();
  }, [loadTxs]);

  // درخواست شارژ → دریافت لینک درگاه → هدایت به زرین‌پال
  const handleCharge = async () => {
    if (charging) return;
    setCharging(true);
    if (chargeRequest.current?.amount !== amount) rememberCharge({ amount, requestId: crypto.randomUUID() });
    const res = await apiFetch<{ paymentUrl?: string; completed?: boolean }>("/api/wallet/charge", {
      method: "POST",
      body: JSON.stringify({ amount, requestId: chargeRequest.current?.requestId }),
    });
    setCharging(false);
    if (res.ok && res.data?.paymentUrl) {
      window.location.href = res.data.paymentUrl;
    } else if (res.data?.completed) {
      rememberCharge(null);
      void Promise.all([loadSummary(), loadTxs()]);
      toast.success(outcomeMessage.success);
    } else {
      if (res.retryable === false) rememberCharge(null);
      toast.error(res.error ?? "درخواست شارژ ساخته نشد؛ مبلغ را بررسی و دوباره تلاش کنید.");
    }
  };

  return (
    <section className="min-w-0 space-y-5">
      {Object.hasOwn(outcomeMessage, chargeOutcome) && (
        <div role="status" className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
          {outcomeMessage[chargeOutcome]}
          {chargeOutcome === "pending" && retryAuthority && (
            <a href={"/api/payment-zarinpal/verify?" + new URLSearchParams({ Authority: retryAuthority, Status: "OK" })}
              className="ms-2 font-semibold text-indigo-700">بررسی دوباره پرداخت</a>
          )}
        </div>
      )}
      {/* کارت‌های خلاصه */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-gradient-to-l from-indigo-600 to-violet-600 p-5 text-white shadow-sm">
          <div className="flex items-center gap-2 text-indigo-100">
            <Wallet className="h-5 w-5" />
            <span className="text-sm">موجودی دائمی</span>
          </div>
          <p className="mt-3 text-2xl font-bold">
            {loadingSummary ? (
              <Skeleton width={120} height={28} baseColor="#818cf8" highlightColor="#a5b4fc" />
            ) : (
              toman(summary?.permanentBalance ?? 0)
            )}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <p className="text-sm text-slate-500">اعتبار در حال انقضا</p>
          <p className="mt-3 text-xl font-bold text-amber-600">
            {loadingSummary ? <Skeleton width={100} height={24} /> : toman(summary?.expiringSoon ?? 0)}
          </p>
          {!!summary?.expiringCredits?.length && <ul className="mt-2 space-y-1 text-xs text-slate-600">
            {summary.expiringCredits.map(({ amount, expiresAt }, index) => (
              <li key={`${expiresAt}-${index}`}>{toman(amount)} تا <time dateTime={expiresAt}>{formatTehran(expiresAt)}</time> به وقت تهران</li>
            ))}
          </ul>}
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <p className="text-sm text-slate-500">وضعیت کیف پول</p>
          <p className="mt-3 text-xl font-bold">
            {loadingSummary ? (
              <Skeleton width={80} height={24} />
            ) : summary?.isActive === false ? (
              <span className="text-rose-600">غیرفعال</span>
            ) : (
              <span className="text-emerald-600">فعال</span>
            )}
          </p>
        </div>
      </div>

      {/* شارژ کیف پول */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-4 flex items-center gap-2 border-b border-slate-100 pb-3">
          <CreditCard className="h-5 w-5 text-indigo-600" />
          <h3 className="font-bold text-slate-800">شارژ کیف پول</h3>
        </div>

        <div className="flex flex-wrap gap-2">
          {CHARGE_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => setAmount(preset)}
              className={`rounded-xl border px-4 py-2 text-sm transition ${
                amount === preset
                  ? "border-indigo-600 bg-indigo-600 text-white"
                  : "border-slate-200 text-slate-600 hover:border-indigo-300"
              }`}
            >
              {toman(preset)}
            </button>
          ))}
        </div>

        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
          <MoneyInput
            min={10_000}
            max={50_000_000}
            step={1000}
            value={amount}
            onValueChange={(e) => setAmount(Number(e))}
            className="w-full rounded-xl border border-slate-200 p-3 text-sm sm:max-w-xs"
            placeholder="مبلغ دلخواه (تومان)"
          />
          <button
            type="button"
            disabled={charging || amount < 10_000}
            onClick={handleCharge}
            className="rounded-xl bg-indigo-600 px-6 py-3 text-sm font-medium text-white transition hover:bg-indigo-700 disabled:opacity-50"
          >
            {charging ? "در حال اتصال به درگاه…" : "پرداخت و شارژ"}
          </button>
        </div>
        <p className="mt-2 text-xs text-slate-400">
          حداقل مبلغ شارژ {toman(10_000)} — پرداخت از طریق درگاه امن زرین‌پال انجام می‌شود.
        </p>
      </div>

      {/* تاریخچه تراکنش‌ها */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <History className="h-5 w-5 text-indigo-600" />
            <h3 className="font-bold text-slate-800">تاریخچه تراکنش‌ها</h3>
          </div>
          <select
            value={typeFilter}
            onChange={(e) => {
              setTypeFilter(e.target.value as "" | WalletTxType);
              setPage(1);
            }}
            className="rounded-lg border border-slate-200 p-2 text-xs text-slate-600"
          >
            <option value="">همه انواع</option>
            {WALLET_TX_TYPES.map((t) => (
              <option key={t} value={t}>
                {WALLET_TX_TYPE_FA[t]}
              </option>
            ))}
          </select>
        </div>

        {loadingTxs ? (
          <Skeleton count={3} height={52} />
        ) : txs?.items.length ? (
          <ul className="grid gap-3 md:grid-cols-2">
            {txs.items.map((tx) => (
              <li key={tx._id} className="min-w-0 rounded-xl border border-slate-200 p-3 [overflow-wrap:anywhere]">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="text-sm font-semibold text-slate-800">{WALLET_TX_TYPE_FA[tx.type]}</p>
                  <span className={"rounded-full border px-2 py-0.5 text-xs " + WALLET_TX_STATUS_CLASS[tx.status]}>
                    {WALLET_TX_STATUS_FA[tx.status]}
                  </span>
                </div>
                {tx.description && <p className="mt-1 text-xs text-slate-500">{tx.description}</p>}
                <dl className="mt-3 grid grid-cols-2 gap-2 text-xs text-slate-500">
                  <div><dt>مبلغ</dt><dd className="mt-1 font-bold text-slate-800">{toman(tx.amount)}</dd></div>
                  <div><dt>موجودی پس از تراکنش</dt><dd className="mt-1 text-slate-800">{toman(tx.balanceAfter)}</dd></div>
                </dl>
                <p className="mt-2 text-xs text-slate-500">{toPersianDate(tx.createdAt)}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="py-8 text-center text-sm text-slate-500">تراکنشی یافت نشد</p>
        )}

        {/* صفحه‌بندی */}
        {txs && txs.pages > 1 && (
          <div className="mt-4 flex items-center justify-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
              className="rounded-lg border border-slate-200 p-2 text-slate-600 disabled:opacity-40"
              title="صفحه قبل"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
            <span className="text-sm text-slate-500">
              صفحه {faNum(page)} از {faNum(txs.pages)}
            </span>
            <button
              type="button"
              disabled={page >= txs.pages}
              onClick={() => setPage((p) => p + 1)}
              className="rounded-lg border border-slate-200 p-2 text-slate-600 disabled:opacity-40"
              title="صفحه بعد"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

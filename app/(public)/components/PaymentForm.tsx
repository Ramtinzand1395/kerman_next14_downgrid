
"use client";

import { formatPrice } from "@/helpers/Price";
import useCartStore from "@/stores/cartStore";
import { readAnalyticsSession } from "@/lib/analytics/browser";
import { Address } from "@/types";
import {
  ArrowLeft,
  CreditCard,
  Loader2,
  MapPin,
  Ticket,
  Wallet,
  X,
} from "lucide-react";
import { useRouter } from "@/app/components/navigation/NavigationFeedback";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "react-toastify";
import { ButtonLoading } from "@/app/components/loading/LoadingSystem";
import { freeShippingLabels, COLLECT_SHIPPING_NOTE, shippingForServiceCart, type ShippingCalculation, type ShippingMethod } from "@/lib/shipping";
import { summarizeOrderMoney, type OrderMoneySummary } from "@/lib/orderSummary";
import { profileRoute, serviceCartKey, serviceCheckoutPath } from "@/lib/profileRoutes";
import OrderMoneySummaryView from "./OrderMoneySummary";

interface PaymentFormProps {
  appointmentId?: string;
  serviceAmount?: number;
  selectedAddress: Address | null;
  appliedCoupon: AppliedCoupon | null;
  setAppliedCoupon: (coupon: AppliedCoupon | null) => void;
}

export interface AppliedCoupon {
  code: string;
  discountAmount: number;
}

type HybridQuote = {
  spinShipping?: boolean;
  appointmentShippingReason?: keyof typeof freeShippingLabels;
  summary: OrderMoneySummary;
  appointmentAmount?: number;
  availableBalance: number;
  walletAmount: number;
  gatewayAmount: number;
  postPurchaseBalance: number;
  minimum: number;
  blocked: boolean;
  adjusted: boolean;
  confirmation: string;
  requestId?: string;
};

type HeldCheckout = { signature: string; requestId: string; quote: HybridQuote; useWallet: boolean };
const pendingKey = "hybrid-checkout-pending";

export default function PaymentForm({
  selectedAddress,
  appointmentId,
  serviceAmount,
  appliedCoupon,
  setAppliedCoupon,
}: PaymentFormProps) {
  const { cart } = useCartStore();
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [walletLoading, setWalletLoading] = useState(false);
  const idempotencyKeyRef = useRef<string>(crypto.randomUUID());
  const selectedAddressId = selectedAddress?._id;
  const [shippingOptions, setShippingOptions] = useState<ShippingCalculation[]>([]);
  const [selectedShippingMethod, setSelectedShippingMethod] =
    useState<ShippingMethod | null>(null);
  const [shippingLoading, setShippingLoading] = useState(true);
  const [shippingError, setShippingError] = useState("");
  const shippingInfo = shippingOptions.find(
    (option) => option.method === selectedShippingMethod,
  ) || null;
  const shippingReady = !selectedAddress || !!shippingInfo;
  const shippingCost = selectedAddress ? shippingInfo?.feeToman ?? 0 : 0;

  useEffect(() => {
    if (!selectedAddressId) return;
    let cancelled = false;
    setShippingLoading(true);
    setShippingError("");
    setShippingOptions([]);
    setSelectedShippingMethod(null);
    fetch(`/api/shipping?addressId=${encodeURIComponent(selectedAddressId)}`)
      .then(async (response) => ({
        response,
        body: await response.json().catch(() => ({})),
      }))
      .then(({ response, body }) => {
        if (cancelled) return;
        if (!response.ok || !body.ok || !Array.isArray(body.data?.options)) {
          throw new Error(body.error || "روش‌های ارسال دریافت نشدند.");
        }
        const options = (body.data.options as ShippingCalculation[]).map((option) => shippingForServiceCart(option, Boolean(appointmentId)));
        setShippingOptions(options);
        setSelectedShippingMethod(options[0]?.method || null);
      })
      .catch((error) => {
        if (!cancelled) {
          setShippingError(error instanceof Error ? error.message : "روش‌های ارسال دریافت نشدند.");
        }
      })
      .finally(() => {
        if (!cancelled) setShippingLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [appointmentId, selectedAddressId]);

  // ── کیف پول ──
  const [walletBalance, setWalletBalance] = useState<number | null>(null);
  const [walletActive, setWalletActive] = useState(false);
  const [hybridEnabled, setHybridEnabled] = useState(false);
  const [useWallet, setUseWallet] = useState(false);
  const [hybridQuote, setHybridQuote] = useState<HybridQuote | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState("");
  const [quoteRefresh, setQuoteRefresh] = useState(0);
  const [held, setHeld] = useState<HeldCheckout | null>(null);
  const [gatewaySummary, setGatewaySummary] = useState<OrderMoneySummary | null>(null);
  const submitting = useRef(false);

  // ── کوپن ──
  const [couponInput, setCouponInput] = useState("");
  const [couponLoading, setCouponLoading] = useState(false);

  useEffect(() => {
    fetch("/api/wallet")
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (json?.ok && typeof json.data?.balance === "number") {
          setWalletBalance(json.data.availableBalance ?? json.data.balance);
          setWalletActive(json.data.isActive !== false);
          setHybridEnabled(json.data.hybridCheckoutEnabled === true);
        }
      })
      .catch(() => {});
  }, []);

  const orderSummary = useMemo(() => {
    const items = cart.map((item) => ({
      price: item.price,
      discountPrice: item.discountPrice,
      quantity: item.quantity,
      total: (item.discountPrice ?? item.price) * item.quantity,
    }));
    const totalPrice = items.reduce((sum, item) => sum + item.total, 0);
    const couponDiscount = appliedCoupon?.discountAmount ?? 0;

    return summarizeOrderMoney({
      items,
      totalPrice,
      couponDiscount,
      shippingCost,
      finalPrice: Math.max(0, totalPrice - couponDiscount + shippingCost),
    });
  }, [cart, appliedCoupon, shippingCost]);

  const applyCouponCode = async () => {
    const code = couponInput.trim();
    if (!code || couponLoading) return;

    setCouponLoading(true);
    try {
      const res = await fetch("/api/loyalty/coupon/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code,
          items: cart.map((item) => ({
            productId: item.productId,
            variantId: item.variantId,
            quantity: item.quantity,
          })),
        }),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok || !data.ok) {
        throw new Error(data.error || "کد تخفیف معتبر نیست");
      }

      setAppliedCoupon({
        code: data.code,
        discountAmount: data.discountAmount,
      });
      toast.success(
        `کد تخفیف اعمال شد — ${formatPrice(data.discountAmount)} تومان`,
      );
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "کد تخفیف اعمال نشد؛ کد را بررسی و دوباره تلاش کنید.",
      );
    } finally {
      setCouponLoading(false);
    }
  };

  const removeCoupon = () => {
    setAppliedCoupon(null);
    setCouponInput("");
  };

  const cartValidationKey = useMemo(
    () =>
      cart
        .map(
          (item) =>
            `${item.productId}:${item.variantId || ""}:${item.quantity}`,
        )
        .sort()
        .join("|"),
    [cart],
  );

  const signature = JSON.stringify([appointmentId, selectedAddressId, selectedShippingMethod, cartValidationKey, appliedCoupon?.code]);
  const activeHold = held?.signature === signature ? held : null;

  useEffect(() => {
    idempotencyKeyRef.current = crypto.randomUUID();
    setGatewaySummary(null);
    try {
      const saved: HeldCheckout | null = JSON.parse(sessionStorage.getItem(pendingKey) ?? "null");
      if (saved?.signature === signature && saved.quote?.confirmation && saved.requestId) {
        setHeld(saved);
        setUseWallet(saved.useWallet ?? true);
      }
    } catch {
      // Checkout still works when session storage is unavailable.
    }
  }, [signature]);

  useEffect(() => {
    if (!appliedCoupon?.code) return;
    let cancelled = false;

    fetch("/api/loyalty/coupon/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: appliedCoupon.code,
        items: cart.map((item) => ({
          productId: item.productId,
          variantId: item.variantId,
          quantity: item.quantity,
        })),
      }),
    })
      .then(async (response) => ({
        response,
        data: await response.json().catch(() => ({})),
      }))
      .then(({ response, data }) => {
        if (cancelled) return;
        if (!response.ok || !data.ok) {
          setAppliedCoupon(null);
          toast.info("با تغییر سبد، کد تخفیف دیگر معتبر نبود و از سفارش حذف شد.");
          return;
        }
        setAppliedCoupon({
          code: data.code,
          discountAmount: data.discountAmount,
        });
      })
      .catch(() => {
        if (!cancelled) {
          setAppliedCoupon(null);
          toast.info("اعتبار کد تخفیف تأیید نشد؛ لطفاً دوباره آن را وارد کنید.");
        }
      });

    return () => {
      cancelled = true;
    };
    // cartValidationKey intentionally represents the exact checkout lines.
  }, [appliedCoupon?.code, cart, cartValidationKey, setAppliedCoupon]);

  const buildPayload = useMemo(() => ({
    appointmentId,
    addressId: selectedAddressId,
    shippingMethod: selectedAddressId ? selectedShippingMethod : null,
    couponCode: appliedCoupon?.code,
    items: cart.map((item) => ({
      productId: item.productId,
      variantId: item.variantId || undefined,
      quantity: item.quantity,
    })),
  }), [appointmentId, selectedAddressId, selectedShippingMethod, appliedCoupon?.code, cart]);


  useEffect(() => {
    setHybridQuote(null);
    setQuoteError("");
    if (activeHold || (!hybridEnabled && useWallet && !appointmentId) || !shippingReady || (!buildPayload.items.length && !appointmentId)) {
      setQuoteLoading(false);
      return;
    }
    const controller = new AbortController();
    setQuoteLoading(true);
    fetch("/api/payment-hybrid", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "quote", payload: buildPayload, useWallet }),
      signal: controller.signal,
    }).then(async (response) => {
      const data = await response.json();
      if (!response.ok || !data.quote) throw new Error(data.error || "مبلغ پرداخت محاسبه نشد.");
      if (!controller.signal.aborted) setHybridQuote(data.quote);
    }).catch((error: Error) => {
      if (!controller.signal.aborted) setQuoteError(error.message);
    }).finally(() => {
      if (!controller.signal.aborted) setQuoteLoading(false);
    });
    return () => controller.abort();
  }, [activeHold, appointmentId, buildPayload, hybridEnabled, quoteRefresh, shippingReady, useWallet]);

  function rememberHold(record: HeldCheckout | null) {
    setHeld(record);
    try {
      if (record) sessionStorage.setItem(pendingKey, JSON.stringify(record));
      else sessionStorage.removeItem(pendingKey);
    } catch {
      // The same request ID remains available for retries on this page.
    }
  }

  const displayedQuote = activeHold?.quote ?? hybridQuote;
  const estimate = gatewaySummary ?? orderSummary;
  const quoteNeeded = Boolean(appointmentId) || useWallet || !!displayedQuote?.spinShipping
    || (hybridEnabled && (displayedQuote?.summary ?? estimate).payable === 0);
  const shownSummary = displayedQuote ? displayedQuote.summary
    : { ...estimate, payable: estimate.payable + (serviceAmount ?? 0) };

  const redirectToLogin = () => {
    toast.info("نشست کاربری شما منقضی شده است؛ لطفاً دوباره وارد شوید.");
    router.push(
      `/auth/login?callbackUrl=${encodeURIComponent(appointmentId ? serviceCheckoutPath(appointmentId) + "&step=3" : "/cart?step=3")}`,
    );
  };

  const submitOrder = async () => {
    if (cart.length === 0 || submitting.current || walletLoading || !shippingReady) return;

    submitting.current = true;
    setLoading(true);

    try {
      const paymentResponse = await fetch("/api/payment-zarinpal/request", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKeyRef.current,
        },
        body: JSON.stringify({ ...buildPayload, expectedTotalToman: shownSummary.payable, analytics: await readAnalyticsSession() }),
      });

      const paymentData = await paymentResponse.json().catch(() => ({}));

      if (
        paymentResponse.status === 401 ||
        paymentData.code === "AUTH_REQUIRED"
      ) {
        redirectToLogin();
        return;
      }

      if (paymentResponse.ok && paymentData.success && paymentData.orderId) {
        router.push("/payment-success?orderId=" + paymentData.orderId);
        return;
      }
      if (paymentData.code === "QUOTE_CHANGED" && paymentData.summary) {
        setGatewaySummary(paymentData.summary);
        setUseWallet(false);
        idempotencyKeyRef.current = crypto.randomUUID();
      }
      if (!paymentResponse.ok || !paymentData.success || !paymentData.url) {
        throw new Error(paymentData.error || "PAYMENT_REQUEST_FAILED");
      }

      toast.info("در حال انتقال امن به درگاه پرداخت…");
      // clearCart();
      router.push(paymentData.url);
    } catch (error) {
      const errorMessage =
        error instanceof Error && error.message
          ? error.message
          : "ایجاد سفارش یا اتصال به درگاه پرداخت ناموفق بود.";

      toast.error(errorMessage);
    } finally {
      submitting.current = false;
      setLoading(false);
    }
  };

  const submitHybrid = async () => {
    if (submitting.current || !displayedQuote || displayedQuote.blocked || !shippingReady) return;
    if (!appointmentId && !displayedQuote.walletAmount && displayedQuote.gatewayAmount) {
      await submitOrder();
      return;
    }
    submitting.current = true;
    setWalletLoading(true);
    const pending = activeHold ?? { signature, requestId: displayedQuote.requestId ?? crypto.randomUUID(), quote: displayedQuote, useWallet };
    rememberHold(pending);
    try {
      const response = await fetch("/api/payment-hybrid", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "start", requestId: pending.requestId, confirmation: pending.quote.confirmation, useWallet: pending.useWallet,
          payload: { ...buildPayload, analytics: await readAnalyticsSession() },
        }),
      });
      const result = await response.json();
      if (response.status === 401) {
        redirectToLogin();
        return;
      }
      if (!response.ok || !result.success) {
        if (["QUOTE_CHANGED", "RESERVATION_EXPIRED", "GATEWAY_REJECTED", "GATEWAY_MINIMUM",
          "GATEWAY_ONLY", "HYBRID_DISABLED", "REQUEST_CONFLICT", "CHECKOUT_INVALID", "INSUFFICIENT_STOCK"].includes(result.code)) {
          rememberHold(null);
          setQuoteRefresh((value) => value + 1);
        }
        throw new Error(result.error || "پرداخت انجام نشد.");
      }
      if (result.orderId) {
        rememberHold(null);
        if (appointmentId) {
          try { sessionStorage.removeItem(serviceCartKey); } catch { /* Storage is optional. */ }
        }
        router.push("/payment-success?orderId=" + result.orderId);
      } else if (result.appointmentId) {
        rememberHold(null);
        try { sessionStorage.removeItem(serviceCartKey); } catch { /* Storage is optional. */ }
        router.push(profileRoute("services", { servicePayment: "paid" }) + "#appointment-" + result.appointmentId);
      } else if (result.url) {
        router.push(result.url);
      } else if (result.pending && result.authority) {
        router.push("/api/payment-zarinpal/verify?" + new URLSearchParams({ Authority: result.authority, Status: "OK" }));
      } else {
        toast.info("درخواست در حال پردازش است. همین پرداخت را دوباره بررسی کنید.");
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "پرداخت انجام نشد.");
    } finally {
      submitting.current = false;
      setWalletLoading(false);
    }
  };

  const payWithWallet = async () => {
    if (cart.length === 0 || loading || walletLoading || !shippingReady) return;

    setWalletLoading(true);

    try {
      const res = await fetch("/api/payment-wallet", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKeyRef.current,
        },
        body: JSON.stringify({ ...buildPayload, expectedTotalToman: shownSummary.payable, analytics: await readAnalyticsSession() }),
      });

      const data = await res.json().catch(() => ({}));

      if (res.status === 401) {
        redirectToLogin();
        return;
      }

      if (!res.ok || !data.success || !data.orderId) {
        throw new Error(data.error || "پرداخت با کیف پول ناموفق بود");
      }

      toast.success("پرداخت از کیف پول انجام شد؛ سفارش شما ثبت شده است.");
      router.push(`/payment-success?orderId=${data.orderId}`);
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "پرداخت از کیف پول انجام نشد؛ موجودی را بررسی و دوباره تلاش کنید.",
      );
    } finally {
      setWalletLoading(false);
    }
  };

  const canPayWithWallet =
    walletActive && walletBalance !== null && walletBalance >= shownSummary.payable;

  return (
    <div className="rounded-3xl border border-slate-200 bg-white p-4 shadow-sm md:p-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">
            مرور نهایی و پرداخت
          </h2>
        </div>

      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
        <section className="rounded-2xl border border-slate-200 p-4 lg:col-span-3">
          <h3 className="mb-3 text-sm font-bold text-slate-800">اقلام سفارش</h3>

          {appointmentId && <article className="mb-2 flex justify-between gap-3 rounded-xl border border-blue-100 bg-blue-50 p-3 text-sm font-bold text-blue-900">
            <span>سفارش خدمات</span><span>{formatPrice(displayedQuote?.appointmentAmount ?? serviceAmount ?? 0)} تومان</span>
          </article>}
          {cart.length === 0 && !appointmentId && (
            <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">
              سبد خرید خالی است.
            </p>
          )}
          {cart.length > 0 && (
            <div className="space-y-2">
              {cart.map((item) => (
                <article
                  key={item.id}
                  className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm"
                >
                  <div className="flex items-center justify-between gap-3">
                    <p className="font-semibold text-slate-900">{item.productTitle || item.title}</p>
                    <p className="text-slate-500">× {item.quantity}</p>
                  </div>

                  <div className="mt-1 flex items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-2 text-slate-600">
                      <span>قیمت واحد:</span>
                      <span className="font-semibold text-slate-700">
                        {formatPrice(item.discountPrice ?? item.price)} تومان
                      </span>
                      {typeof item.discountPrice === "number" &&
                        item.discountPrice < item.price && (
                          <span className="text-slate-400 line-through">
                            {formatPrice(item.price)} تومان
                          </span>
                        )}
                    </div>
                    <span className="font-semibold text-slate-900">
                      {formatPrice(
                        (item.discountPrice ?? item.price) * item.quantity,
                      )}{" "}
                      تومان
                    </span>
                  </div>
                  {item.variantAttributes?.length ? (
                    <p className="mt-1 text-xs text-slate-500">
                      {item.variantAttributes
                        .map((attribute) => `${attribute.label}: ${attribute.optionLabel}`)
                        .join(" · ")}
                    </p>
                  ) : item.variantTitle ? (
                    <p className="mt-1 text-xs text-slate-500">
                      مدل انتخابی: {item.variantTitle}
                    </p>
                  ) : null}
                </article>
              ))}
            </div>
          )}
        </section>

        <aside className="space-y-4 lg:col-span-2">
          {selectedAddress && <>
          <div className="rounded-2xl border border-slate-200 p-4">
            <h3 className="mb-2 text-sm font-bold text-slate-800">
              آدرس ارسال
            </h3>

            <p className="flex items-center gap-1 text-sm font-semibold text-slate-900">
              <MapPin className="h-4 w-4 text-cyan-700" />
              {selectedAddress.province}، {selectedAddress.city}
            </p>

            <p className="mt-2 text-sm text-slate-600">
              {selectedAddress.address}
              {selectedAddress.plaque ? `، پلاک ${selectedAddress.plaque}` : ""}
              {selectedAddress.unit ? `، واحد ${selectedAddress.unit}` : ""}
            </p>

            <p className="mt-1 text-xs text-slate-500">
              کد پستی: {selectedAddress.postalCode}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 p-4">
            <h3 className="mb-3 text-sm font-bold text-slate-800">روش ارسال</h3>
            {shippingLoading ? (
              <p className="flex items-center gap-2 text-sm text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin" /> در حال بررسی محدوده ارسال…
              </p>
            ) : shippingError ? (
              <p className="rounded-xl bg-rose-50 p-3 text-sm leading-6 text-rose-700">
                {shippingError} آدرس را در مرحله قبل بررسی کنید.
              </p>
            ) : (
              <div className="space-y-2">
                {shippingOptions.map((option) => (
                  <label
                    key={option.method}
                    className={`block cursor-pointer rounded-xl border p-3 transition ${
                      selectedShippingMethod === option.method
                        ? "border-cyan-400 bg-cyan-50"
                        : "border-slate-200"
                    }`}
                  >
                    <span className="flex items-start gap-2">
                      <input
                        type="radio"
                        name="shippingMethod"
                        value={option.method}
                        checked={selectedShippingMethod === option.method}
                        onChange={() => setSelectedShippingMethod(option.method)}
                        className="mt-1"
                      />
                      <span>
                        <span className="block text-sm font-bold text-slate-900">
                          {option.title} — {selectedShippingMethod === option.method && shownSummary.freeShippingReason
                            && displayedQuote?.summary.shippingCost === 0 ? "۰ تومان" : option.label}
                        </span>
                        {option.dispatchTime && <span className="mt-1 block text-xs font-semibold text-slate-600">
                          ساعت حرکت برنامه‌ریزی‌شدهٔ پیک {option.dispatchTime.replace(/\d/g, digit => "۰۱۲۳۴۵۶۷۸۹"[Number(digit)])} به وقت تهران
                        </span>}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            )}
            {shippingInfo?.paymentTiming === "on_delivery" && !shownSummary.freeShippingReason && (
              <p className="mt-3 text-xs leading-6 text-slate-600">{COLLECT_SHIPPING_NOTE}</p>
            )}
          </div>

          </>}
          {/* کد تخفیف */}
          <div className="rounded-2xl border border-slate-200 p-4">
            <h3 className="mb-2 flex items-center gap-1.5 text-sm font-bold text-slate-800">
              <Ticket className="h-4 w-4 text-indigo-600" />
              کد تخفیف
            </h3>

            {appliedCoupon ? (
              <div className="flex items-center justify-between rounded-xl bg-emerald-50 px-3 py-2 text-sm">
                <span className="font-semibold text-emerald-700">
                  {appliedCoupon.code} — {formatPrice(appliedCoupon.discountAmount)} تومان تخفیف
                </span>
                <button
                  type="button"
                  onClick={removeCoupon}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-600"
                  aria-label="حذف کد تخفیف"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <div className="flex gap-2">
                <input
                  type="text"
                  value={couponInput}
                  onChange={(e) => setCouponInput(e.target.value)}
                  placeholder="کد تخفیف را وارد کنید"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-indigo-400"
                  dir="ltr"
                />
                <button
                  type="button"
                  onClick={applyCouponCode}
                  disabled={couponLoading || !couponInput.trim()}
                  className="flex shrink-0 items-center gap-1 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:bg-slate-300"
                >
                  {couponLoading && (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  )}
                  اعمال
                </button>
              </div>
            )}
          </div>

          <div className="min-w-0 rounded-2xl border border-slate-200 p-4">
            <OrderMoneySummaryView
              summary={shownSummary}
              hasProducts={cart.length > 0}
              serviceAmount={displayedQuote?.appointmentAmount ?? serviceAmount}
              shippingLabel={shownSummary.freeShippingReason ? freeShippingLabels[shownSummary.freeShippingReason]
                : !selectedAddress ? "بدون ارسال کالا" : shippingInfo?.label || "پس از انتخاب روش ارسال"}
              compact
            />
          </div>

          {walletBalance !== null && (
            <div className="min-w-0 space-y-3 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 text-slate-700">
                <span className="flex items-center gap-1.5"><Wallet className="h-4 w-4 text-cyan-700" /> موجودی قابل استفاده کیف پول</span>
                <strong>{formatPrice(useWallet && displayedQuote ? displayedQuote.availableBalance : walletBalance)} تومان</strong>
              </div>
              {(hybridEnabled || appointmentId || activeHold) && <label className="flex items-center gap-2">
                <input type="checkbox" checked={useWallet} disabled={Boolean(activeHold) || loading || walletLoading || !walletActive || !walletBalance}
                  onChange={(event) => setUseWallet(event.target.checked)} />
                استفاده از موجودی کیف پول
              </label>}
              {displayedQuote?.appointmentShippingReason &&
                <p className="font-semibold text-emerald-700">{freeShippingLabels[displayedQuote.appointmentShippingReason]}</p>}
              {quoteLoading && <p role="status">در حال محاسبه مبلغ پرداخت…</p>}
              {quoteError && <p role="alert" className="text-rose-700">{quoteError} <button type="button"
                onClick={() => setQuoteRefresh((value) => value + 1)} className="underline">تلاش دوباره</button></p>}
              {useWallet && displayedQuote && (
                <>
                  <dl className="space-y-2 text-slate-700">
                    <div className="flex flex-wrap justify-between gap-2"><dt>سهم کیف پول</dt><dd>{formatPrice(displayedQuote.walletAmount)} تومان</dd></div>
                    <div className="flex flex-wrap justify-between gap-2"><dt>مانده پرداخت درگاه</dt><dd>{formatPrice(displayedQuote.gatewayAmount)} تومان</dd></div>
                    <div className="flex flex-wrap justify-between gap-2"><dt>موجودی پس از خرید</dt><dd>{formatPrice(displayedQuote.postPurchaseBalance)} تومان</dd></div>
                  </dl>
                  {displayedQuote.adjusted && <p className="text-amber-800">حداقل پرداخت درگاه {formatPrice(displayedQuote.minimum)} تومان است. پرداخت با مبالغ بالا نیاز به تأیید شما دارد.</p>}
                  {displayedQuote.blocked && <p role="alert" className="text-rose-700">با این موجودی، مانده سفارش به حداقل مبلغ درگاه نمی‌رسد.</p>}
                </>
              )}
            </div>
          )}
        </aside>
      </div>

      <div id="payment-actions" className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-2">
        <button
          type="button"
          onClick={quoteNeeded || activeHold ? submitHybrid : submitOrder}
          disabled={loading || walletLoading || quoteLoading || (!cart.length && !appointmentId) || !shippingReady || (
            (quoteNeeded || Boolean(activeHold)) && (!displayedQuote || displayedQuote.blocked || quoteLoading)
          )}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-blue-900 py-3 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:bg-slate-300"
        >
          {loading || walletLoading ? (
            <ButtonLoading label="در حال اتصال به درگاه…" />
          ) : (
            <>
              <CreditCard className="h-4 w-4" />
              {activeHold ? "ادامه پرداخت"
                : displayedQuote && displayedQuote.summary.payable === 0 ? "تأیید و ثبت سفارش"
                : useWallet && displayedQuote?.adjusted ? "تأیید مبالغ و پرداخت"
                : useWallet && !displayedQuote?.gatewayAmount ? "تأیید و پرداخت از کیف پول"
                : useWallet && displayedQuote?.walletAmount ? "تأیید سهم کیف پول و درگاه"
                : "پرداخت با درگاه زرین‌پال"}
              <ArrowLeft className="h-4 w-4" />
            </>
          )}
        </button>

        {!hybridEnabled && !appointmentId && !activeHold && <button
          type="button"
          onClick={payWithWallet}
          disabled={
            loading || walletLoading || quoteLoading || cart.length === 0 || !canPayWithWallet || !shippingReady
          }
          title={
            !canPayWithWallet && walletBalance !== null
              ? "موجودی کیف پول کافی نیست"
              : undefined
          }
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-cyan-700 py-3 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:bg-slate-300"
        >
          {walletLoading ? (
            <ButtonLoading label="در حال پرداخت از کیف پول…" />
          ) : (
            <>
              <Wallet className="h-4 w-4" />
              پرداخت با کیف پول
              {walletBalance !== null && !canPayWithWallet && (
                <span className="text-xs opacity-80">(موجودی ناکافی)</span>
              )}
            </>
          )}
        </button>}
      </div>
    </div>
  );
}

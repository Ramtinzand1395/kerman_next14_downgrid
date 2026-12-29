"use client";

import { formatPrice } from "@/helpers/Price";
import useCartStore from "@/stores/cartStore";
import { trackCommerce } from "@/lib/analytics/browser";
import { cartAnalyticsLine } from "@/lib/analytics/ecommerce";
import { Address } from "@/types";
import {
  ArrowLeft,
  ArrowRight,
  CircleCheck,
  CreditCard,
  MapPin,
  ShoppingBag,
  Trash2,
} from "lucide-react";
import Link from "@/app/components/navigation/NavigationFeedback";
import { useSearchParams } from "next/navigation";
import { useRouter } from "@/app/components/navigation/NavigationFeedback";
import { useEffect, useMemo, useRef, useState } from "react";
import PaymentForm, { AppliedCoupon } from "../components/PaymentForm";
import ShippingForm from "../components/ShippingForm";
import { safeParseJSON } from "@/helpers/safeParseJSON";
import { toast } from "react-toastify";
import ProductImage from "@/app/components/ProductImage";
import { PageLoading } from "@/app/components/loading/LoadingSystem";
import { calculateShippingInfo, freeShippingLabels, shippingForServiceCart } from "@/lib/shipping";
import { summarizeOrderMoney, type OrderMoneySummary } from "@/lib/orderSummary";
import OrderMoneySummaryView from "../components/OrderMoneySummary";
import ShippingPoster from "../components/ShippingPoster";
import { serviceCheckoutPath, serviceCartKey } from "@/lib/profileRoutes";
import type { ServiceCartLine } from "@/lib/appointments/cart-line";
import ServiceCartItem from "./ServiceCartItem";
import type { StoreShippingSettings } from "@/lib/shipping";

const checkoutSteps = [
  {
    id: 1,
    title: "مرور سبد خرید",
    subtitle: "بررسی و ویرایش محصولات",
    icon: ShoppingBag,
  },
  {
    id: 2,
    title: "آدرس تحویل",
    subtitle: "ثبت یا انتخاب آدرس",
    icon: MapPin,
  },
  {
    id: 3,
    title: "پرداخت",
    subtitle: "نهایی‌سازی سفارش",
    icon: CreditCard,
  },
] as const;

export default function CartPage({ shippingSettings, service, invalidService }: { shippingSettings: StoreShippingSettings; service: ServiceCartLine | null; invalidService: boolean }) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const [selectedAddress, setSelectedAddress] = useState<Address | null>(null);
  const [addressHydrated, setAddressHydrated] = useState(false);
  const [appliedCoupon, setAppliedCoupon] = useState<AppliedCoupon | null>(null);

  const { cart, hasHydrated, removeFromCart, increaseQty, decreaseQty, refreshAvailability } = useCartStore();
  const productIds = [...new Set(cart.map(item => item.productId))].sort().join(",");
  const [digitalCartKey, setDigitalCartKey] = useState("");
  const digitalOnly = productIds ? digitalCartKey === productIds : Boolean(service);
  const hasItems = cart.length > 0 || Boolean(service);
  const serviceId = service?.id;
  useEffect(() => {
    try {
      if (serviceId) {
        const previous = sessionStorage.getItem(serviceCartKey);
        sessionStorage.setItem(serviceCartKey, serviceId);
        if (previous !== serviceId) window.dispatchEvent(new CustomEvent("shop:service-change", { detail: true }));
      }
      else if (invalidService) {
        sessionStorage.removeItem(serviceCartKey);
        window.dispatchEvent(new Event("shop:service-change"));
      }
      else {
        const saved = sessionStorage.getItem(serviceCartKey);
        if (saved && /^[a-f0-9]{24}$/.test(saved)) router.replace(serviceCheckoutPath(saved));
      }
    } catch { /* The cart URL retains the selection when storage is disabled. */ }
  }, [serviceId, invalidService, router]);
  function stepPath(step: number) {
    return service ? serviceCheckoutPath(service.id) + "&step=" + step : "/cart?step=" + step;
  }
  useEffect(() => {
    if (!productIds) return;
    const ids = productIds.split(",");
    let active: AbortController | undefined;
    function refresh() {
      active?.abort();
      const controller = new AbortController();
      active = controller;
      fetch("/api/shipping/digital", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }), signal: controller.signal,
      }).then(async response => {
        const body = await response.json();
        if (controller.signal.aborted || !response.ok) return;
        setDigitalCartKey(body.digitalOnly ? productIds : "");
        if (Array.isArray(body.availability)) refreshAvailability(body.availability, ids);
      }).catch(() => {});
    }
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      active?.abort();
      window.removeEventListener("focus", refresh);
    };
  }, [productIds, refreshAvailability]);
  const couponCartKey = useMemo(
    () =>
      cart
        .map(
          (item) =>
            `${item.id}:${item.quantity}:${item.price}:${item.discountPrice ?? ""}`,
        )
        .sort()
        .join("|"),
    [cart],
  );
  const previousCouponCartKeyRef = useRef(couponCartKey);
  const checkoutTracked = useRef(false);

  const activeStep = useMemo(() => {
    const step = Number(searchParams.get("step") ?? "1");
    if (Number.isNaN(step) || step < 1 || step > 3) {
      return 1;
    }
    return digitalOnly && step === 2 ? 3 : step;
  }, [searchParams, digitalOnly]);

  const shippingInfo = useMemo(() => {
    if (digitalOnly || !selectedAddress?.city || !selectedAddress?.province) return null;
    try {
      return shippingForServiceCart(calculateShippingInfo({
        province: selectedAddress.province,
        city: selectedAddress.city,
        postalCode: selectedAddress.postalCode,
      }, undefined, shippingSettings), Boolean(serviceId));
    } catch {
      return null;
    }
  }, [selectedAddress, shippingSettings, digitalOnly, serviceId]);

  const [quoted, setQuoted] = useState<{ summary: OrderMoneySummary; appointmentAmount?: number; appointmentShippingReason?: keyof typeof freeShippingLabels }>();
  const addressId = selectedAddress?._id;
  const couponCode = appliedCoupon?.code;
  useEffect(() => {
    setQuoted(undefined);
    if (activeStep === 3 || (!serviceId && !addressId) || (cart.length > 0 && !digitalOnly && !shippingInfo)) return;
    if (!cart.length && !serviceId) return;
    const controller = new AbortController();
    fetch("/api/payment-hybrid", {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
      body: JSON.stringify({ action: "quote", useWallet: false, payload: {
        appointmentId: serviceId, addressId: digitalOnly ? undefined : addressId,
        shippingMethod: shippingInfo?.method, couponCode,
        items: cart.map(({ productId, variantId, quantity }) => ({ productId, variantId: variantId || undefined, quantity })),
      } }),
    }).then(response => response.json()).then(data => {
      if (!controller.signal.aborted && data.success) setQuoted(data.quote);
    }).catch(() => {});
    return () => controller.abort();
  }, [activeStep, serviceId, addressId, cart, couponCode, digitalOnly, shippingInfo]);

  const estimatedSummary = useMemo(() => {
    const items = cart.map((item) => ({
      price: item.price,
      discountPrice: item.discountPrice,
      quantity: item.quantity,
      total: (item.discountPrice ?? item.price) * item.quantity,
    }));
    const totalPrice = items.reduce((sum, item) => sum + item.total, 0);
    const shippingCost = shippingInfo?.feeToman ?? 0;
    const couponDiscount = appliedCoupon?.discountAmount ?? 0;

    const products = summarizeOrderMoney({
      items,
      totalPrice,
      couponDiscount,
      shippingCost,
      finalPrice: Math.max(0, totalPrice - couponDiscount + shippingCost),
    });
    return { ...products, payable: products.payable + (service?.amount ?? 0) };
  }, [cart, shippingInfo, appliedCoupon, service]);
  const orderSummary = quoted?.summary ?? estimatedSummary;

  useEffect(() => {
    if (previousCouponCartKeyRef.current === couponCartKey) return;

    previousCouponCartKeyRef.current = couponCartKey;
    setAppliedCoupon(null);
  }, [couponCartKey]);

  useEffect(() => {
    const cached = sessionStorage.getItem("checkout:selected-address");
    if (!cached) {
      setAddressHydrated(true);
      return;
    }

    const parsedAddress = safeParseJSON<Address>(cached);
    if (!parsedAddress) {
      sessionStorage.removeItem("checkout:selected-address");
      setAddressHydrated(true);
      return;
    }
    let cancelled = false;
    fetch("/api/profile/address", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("ADDRESS_REFRESH_FAILED");
        return response.json();
      })
      .then((addresses: Address[]) => {
        if (cancelled) return;
        const authoritative = Array.isArray(addresses)
          ? addresses.find((address) => address._id === parsedAddress._id) ?? null
          : null;
        setSelectedAddress(authoritative);
        if (!authoritative) sessionStorage.removeItem("checkout:selected-address");
      })
      .catch(() => {
        if (!cancelled) {
          setSelectedAddress(null);
          sessionStorage.removeItem("checkout:selected-address");
        }
      })
      .finally(() => {
        if (!cancelled) setAddressHydrated(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!hasHydrated) return;
    if (activeStep === 1 || cart.length === 0) {
      checkoutTracked.current = false;
      return;
    }
    if (checkoutTracked.current) return;
    checkoutTracked.current = true;
    trackCommerce("begin_checkout", cart.map(cartAnalyticsLine));
  }, [activeStep, cart, hasHydrated]);

  useEffect(() => {
    if (!hasHydrated || !addressHydrated) return;
    if (activeStep > 1 && !hasItems) {
      router.replace("/cart?step=1", { scroll: false });
      return;
    }
    if (activeStep === 3 && !digitalOnly && !selectedAddress) {
      router.replace(service ? serviceCheckoutPath(service.id) + "&step=2" : "/cart?step=2", { scroll: false });
    }
  }, [activeStep, addressHydrated, hasItems, hasHydrated, router, selectedAddress, digitalOnly, service]);

  useEffect(() => {
    if (!selectedAddress) {
      sessionStorage.removeItem("checkout:selected-address");
      return;
    }

    sessionStorage.setItem(
      "checkout:selected-address",
      JSON.stringify(selectedAddress),
    );
  }, [selectedAddress]);

  const goToStep = (step: number) => {
    if (digitalOnly && step === 2) step = activeStep === 3 ? 1 : 3;
    if (step > 1 && !hasItems) {
      router.push("/cart?step=1", { scroll: false });
      return;
    }

    if (step === 3 && !digitalOnly && !selectedAddress) {
      router.push(stepPath(2), { scroll: false });
      return;
    }

    router.push(stepPath(step), { scroll: false });
  };

  if (!hasHydrated) return <PageLoading />;
  const unavailable = cart.filter(item => typeof item.stock === "number" && item.quantity > item.stock);

  return (
    <div className="mx-auto mt-6 w-full max-w-7xl px-4 pb-36 md:mt-10 xl:pb-16">
      {invalidService && <p role="status" className="mb-4 rounded-xl bg-amber-50 p-3">این نوبت در حال حاضر قابل پرداخت نیست.</p>}
      {unavailable.length > 0 && (
        <p role="status" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          موجودی فروش آنلاین برای {unavailable.map(item => `«${item.title}»`).join("، ")} کافی نیست. تعداد را تغییر دهید یا کالا را از سبد حذف کنید.
        </p>
      )}
      <section className="overflow-hidden rounded-3xl bg-blue-900 p-6 text-white shadow-xl md:p-8">
        <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
          <div>
            <h1 className="mt-1 text-2xl font-bold md:text-3xl">سبد خرید</h1>
          </div>

          <div className="rounded-2xl border border-white/20 bg-white/10 px-4 py-3 text-sm">
            <p>{orderSummary.itemCount.toLocaleString("fa-IR")} کالا{service ? " و یک سفارش خدمات" : ""}</p>
            <p className="mt-1 font-semibold">
              {activeStep === 3
                ? "مبلغ نهایی در فرم پرداخت"
                : `پرداخت برآوردی: ${formatPrice(orderSummary.payable)} تومان`}
            </p>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-3 md:grid-cols-3">
          {checkoutSteps.filter(step => !digitalOnly || step.id !== 2).map((step) => {
            const StepIcon = step.icon;
            const isActive = activeStep === step.id;
            const isCompleted = activeStep > step.id;

            return (
              <button
                key={step.id}
                type="button"
                onClick={() => goToStep(step.id)}
                className={`rounded-2xl border p-4 text-right transition ${
                  isActive
                    ? "border-cyan-300 bg-cyan-300/15"
                    : "border-white/15 bg-white/5 hover:border-white/35"
                }`}
              >
                <div className="flex items-center justify-between">
                  <div
                    className={`flex h-10 w-10 items-center justify-center rounded-full ${
                      isCompleted
                        ? "bg-emerald-500/20 text-emerald-300"
                        : isActive
                          ? "bg-cyan-400/20 text-cyan-300"
                          : "bg-white/10 text-slate-200"
                    }`}
                  >
                    {isCompleted ? (
                      <CircleCheck className="h-5 w-5" />
                    ) : (
                      <StepIcon className="h-5 w-5" />
                    )}
                  </div>

                  <span className="text-xs text-slate-300">
                    مرحله {step.id}
                  </span>
                </div>

                <p className="mt-3 text-sm font-semibold md:text-base">
                  {step.title}
                </p>
                <p className="mt-1 text-xs text-slate-300">{step.subtitle}</p>
              </button>
            );
          })}
        </div>
      </section>

      <section className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-12">
        <div className="xl:col-span-8">
          {activeStep === 1 && (
            <div className="rounded-3xl border border-slate-200 bg-white p-4 shadow-sm md:p-6">
              <h2 className="mb-5 text-lg font-bold text-slate-900">
                اقلام انتخاب‌شده
              </h2>

              {!hasItems && (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center">
                  <p className="font-medium text-slate-800">
                    سبد خرید شما خالی است.
                  </p>
                  <p className="mt-2 text-sm text-slate-500">
                    برای شروع خرید، محصول موردنظر خود را اضافه کنید.
                  </p>

                  <Link
                    href="/products"
                    className="mt-5 inline-flex items-center gap-2 rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white"
                  >
                    مشاهده محصولات
                    <ArrowLeft className="h-4 w-4" />
                  </Link>
                </div>
              )}
              {hasItems && (
                <div className="space-y-4">
                  {service && <ServiceCartItem key={service.id} service={service} remove={() => {
                    try {
                      sessionStorage.removeItem(serviceCartKey);
                      window.dispatchEvent(new Event("shop:service-change"));
                    } catch { /* The cart URL retains the selection when storage is disabled. */ }
                    router.replace("/cart?step=1", { scroll: false });
                  }} />}
                  {cart.map((item, index) => (
                    <article
                      key={item.id}
                      className="rounded-2xl border border-slate-200 bg-slate-50 p-4 transition hover:border-slate-300"
                    >
                      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                        <div className="flex min-w-0 items-center gap-4">
                          <div className="relative h-16 w-20 flex-shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-white">
                            <ProductImage
                              src={item.image}
                              alt={item.title}
                              fill
                              sizes="80px"
                              className="object-contain p-1"
                            />
                          </div>

                          <div className="min-w-0">
                            <h3 className="truncate text-sm font-semibold text-slate-900 md:text-base">
                              {item.productTitle || item.title}
                            </h3>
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
                            <div className="mt-1 flex items-center gap-2 text-xs">
                              <span className="text-slate-500">قیمت واحد:</span>
                              <span className="font-semibold text-slate-700">
                                {formatPrice(item.discountPrice ?? item.price)}
                                تومان
                              </span>
                              {typeof item.discountPrice === "number" &&
                                item.discountPrice < item.price && (
                                  <span className="text-slate-400 line-through">
                                    {formatPrice(item.price)} تومان
                                  </span>
                                )}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-end gap-3">
                          <div className="flex items-center rounded-full border border-slate-200 bg-white p-1">
                            <button
                              type="button"
                              onClick={() => decreaseQty(item.id)}
                              className="flex h-8 w-8 items-center justify-center rounded-full text-slate-700 hover:bg-slate-100"
                            >
                              -
                            </button>

                            <span className="w-8 text-center text-sm font-semibold">
                              {item.quantity}
                            </span>

                            <button
                              type="button"
                              onClick={() => {
                                if (
                                  typeof item.stock === "number" &&
                                  item.quantity >= item.stock
                                ) {
                                  toast.warning(
                                    "تعداد انتخابی بیشتر از موجودی فعلی است؛ تعداد را کاهش دهید.",
                                  );
                                  return;
                                }
                                increaseQty(item.id);
                              }}
                              disabled={
                                typeof item.stock === "number" &&
                                item.quantity >= item.stock
                              }
                              className="flex h-8 w-8 items-center justify-center rounded-full text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:text-slate-300 disabled:hover:bg-transparent"
                            >
                              +
                            </button>
                          </div>

                          <div className="text-sm font-bold text-slate-900">
                            {formatPrice(
                              (item.discountPrice ?? item.price) *
                                item.quantity,
                            )}{" "}
                            تومان
                          </div>

                          <button
                            type="button"
                            onClick={() => {
                              if (activeStep === 1 && index === 0) {
                                const ok = confirm("از حذف محصول مطمعن هستید؟");
                                if (!ok) return;
                              }

                              removeFromCart(item);
                            }}
                            className="flex h-8 w-8 items-center justify-center rounded-full bg-red-100 text-red-600 hover:bg-red-200"
                            title="حذف از سبد خرید"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeStep === 2 && (
            <ShippingForm
              selectedAddress={selectedAddress}
              setSelectedAddress={(address) => setSelectedAddress(address)}
            />
          )}

          {activeStep === 3 &&
            (digitalOnly || selectedAddress ? (
              <PaymentForm
                selectedAddress={digitalOnly ? null : selectedAddress}
                appointmentId={service?.id}
                serviceAmount={service?.amount}
                appliedCoupon={appliedCoupon}
                setAppliedCoupon={setAppliedCoupon}
              />
            ) : (
              <div className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-amber-800">
                برای ورود به مرحله پرداخت، ابتدا آدرس تحویل را انتخاب کنید.
                <button
                  type="button"
                  onClick={() => goToStep(2)}
                  className="mr-3 rounded-lg bg-amber-100 px-3 py-1.5 text-xs font-semibold"
                >
                  رفتن به مرحله آدرس
                </button>
              </div>
            ))}
        </div>

        <aside className="xl:col-span-4">
          <div className="sticky top-6 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm md:p-6">
            {activeStep === 3 && !digitalOnly ? (
              <ShippingPoster />
            ) : (
              <>
                <h2 className="text-lg font-bold text-slate-900">خلاصه سفارش</h2>
                <p className="mt-2 text-xs text-slate-500">
                  {orderSummary.itemCount.toLocaleString("fa-IR")} قلم کالا{service ? " و یک سفارش خدمات" : ""}
                </p>
                <div className="my-5">
                  <OrderMoneySummaryView
                    summary={orderSummary}
                    hasProducts={cart.length > 0}
                    serviceAmount={quoted?.appointmentAmount ?? service?.amount}
                    shippingLabel={
                      orderSummary.freeShippingReason ? freeShippingLabels[orderSummary.freeShippingReason] : digitalOnly ? "بدون ارسال" : selectedAddress && shippingInfo
                        ? shippingInfo.label
                        : "محاسبه بر اساس آدرس"
                    }
                    compact
                  />
                  {quoted?.appointmentShippingReason &&
                    <p className="mt-2 text-sm font-semibold text-emerald-700">{freeShippingLabels[quoted.appointmentShippingReason]}</p>}
                </div>
              </>
            )}

            <div className="space-y-2">
              {activeStep > 1 && (
                <button
                  type="button"
                  onClick={() => goToStep(activeStep - 1)}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <ArrowRight className="h-4 w-4" />
                  بازگشت به مرحله قبل
                </button>
              )}

              {activeStep < 3 && (
                <button
                  type="button"
                  onClick={() => goToStep(activeStep + 1)}
                  disabled={
                    (activeStep === 1 && !hasItems) ||
                    (activeStep === 2 && !selectedAddress)
                  }
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-blue-900 px-4 py-3 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:bg-slate-300"
                >
                  {activeStep === 1 ? "ادامه خرید و پرداخت" : "ادامه"}
                  <ArrowLeft className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        </aside>
      </section>

      {hasItems && (
        <div className="fixed inset-x-0 bottom-[var(--mobile-nav-offset,0px)] z-40 border-t border-blue-100 bg-white/95 px-4 py-3 shadow-[0_-12px_35px_rgba(15,23,42,0.12)] backdrop-blur xl:hidden">
          <div className="mx-auto flex max-w-2xl items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[11px] text-slate-500">{activeStep === 3 ? "جمع نهایی" : "مبلغ قابل پرداخت"}</p>
              <p className="truncate text-base font-black text-blue-900">
                {activeStep === 3 ? "در فرم پرداخت" : `${formatPrice(orderSummary.payable)} تومان`}
              </p>
            </div>
            {activeStep > 1 && (
              <button
                type="button"
                onClick={() => goToStep(activeStep - 1)}
                className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 text-slate-700"
                aria-label="بازگشت به مرحله قبل"
              >
                <ArrowRight className="h-5 w-5" />
              </button>
            )}
            <button
              type="button"
              disabled={activeStep === 2 && !selectedAddress}
              onClick={() => {
                if (activeStep < 3) {
                  goToStep(activeStep + 1);
                  return;
                }
                document
                  .getElementById("payment-actions")
                  ?.scrollIntoView({ behavior: "smooth", block: "center" });
              }}
              className="min-w-40 rounded-xl bg-blue-900 px-5 py-3 text-sm font-black text-white disabled:bg-slate-300"
            >
              {activeStep === 1
                ? "ادامه خرید و پرداخت"
                : activeStep === 3
                  ? "انتخاب روش پرداخت"
                  : "ادامه فرایند خرید"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

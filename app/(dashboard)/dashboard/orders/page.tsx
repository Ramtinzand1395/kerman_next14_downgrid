"use client";

import HybridRefundReview from "./HybridRefundReview";
import LoyaltyReversalReview from "./LoyaltyReversalReview";
import { toast } from "react-toastify";
import PaymentBreakdown from "@/app/components/PaymentBreakdown";
import { useEffect, useMemo, useState } from "react";
import {
  BadgeCheck,
  Box,
  Clock3,
  MapPin,
  Package,
  Phone,
  ShoppingBag,
  Save,
  User,
} from "lucide-react";
import ProductImage from "@/app/components/ProductImage";
import { formatOrderShippingDisplay } from "@/lib/shipping";

type OrderStatus =
  | "pending"
  | "processing"
  | "shipped"
  | "delivered"
  | "cancelled";

type OrdersResponse = {
  orders: Array<{
    _id: string;
    user?: { username?: string; mobile?: string };
    address?: {
      province?: string;
      city?: string;
      plaque?: string;
      unit?: string;
      postalCode?: string;
      address?: string;
    };
    items: Array<{
      _id: string;
      quantity: number;
      variantTitle?: string | null;
      variantAttributes?: Array<{
        label: string;
        optionLabel: string;
      }>;
      product: {
        title: string;
        sku: string;
        mainImage?: string;
        mainImageAlt?: string;
        images: ({ url: string; alt: string } | string)[];
      };
    }>;
    totalPrice?: number;
    shippingCost?: number;
    shippingPaymentType?: "PREPAID" | "COLLECT";
    shipping?: {
      method?: "kerman_local" | "national_collect" | "tipax" | "post_pishtaz";
      title?: string;
      feeToman?: number | null;
      paymentTiming?: "online" | "on_delivery";
      feeStatus?: "fixed" | "pending_carrier";
      trackingCode?: string | null;
    } | null;
    finalPrice: number;
    paymentBreakdown?: { wallet: number; gateway: number } | null;
    grossProfit: number | null;
    paymentStatus: "paid" | "unpaid";
    status: OrderStatus;
    createdAt: string;
  }>;
  pages: number;
};

function GrossProfit({ order }: { order: OrdersResponse["orders"][number] }) {
  if (order.paymentStatus !== "paid" || order.status === "cancelled") return null;

  return (
    <p className="mt-1 text-xs font-semibold text-slate-600">
      سود ناخالص {order.grossProfit == null
        ? "نامشخص"
        : `${order.grossProfit.toLocaleString("fa-IR")} تومان`}
    </p>
  );
}

const getProductImageData = (product: {
  title?: string;
  mainImage?: string;
  mainImageAlt?: string;
  images?: ({ url: string; alt: string } | string)[];
}) => {
  if (product.mainImage?.trim()) {
    return {
      src: product.mainImage,
      alt: product.mainImageAlt || product.title || "تصویر محصول",
    };
  }

  const firstImage = product.images?.[0];

  if (!firstImage) {
    return { src: null, alt: product.title || "تصویر محصول" };
  }

  if (typeof firstImage === "string") {
    return { src: firstImage, alt: "تصویر محصول" };
  }

  return {
    src: firstImage.url || "",
    alt: firstImage.alt || "تصویر محصول",
  };
};

const toPersianDate = (date: string) =>
  new Intl.DateTimeFormat("fa-IR", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(date));

const statusMap: Record<
  OrderStatus,
  { title: string; color: string; badge: string }
> = {
  pending: {
    title: "در انتظار بررسی",
    color: "text-amber-700 border-amber-300 bg-amber-50",
    badge: "bg-amber-100 text-amber-700",
  },
  processing: {
    title: "در حال پردازش",
    color: "text-sky-700 border-sky-300 bg-sky-50",
    badge: "bg-sky-100 text-sky-700",
  },
  shipped: {
    title: "ارسال شده",
    color: "text-violet-700 border-violet-300 bg-violet-50",
    badge: "bg-violet-100 text-violet-700",
  },
  delivered: {
    title: "تحویل داده شده",
    color: "text-emerald-700 border-emerald-300 bg-emerald-50",
    badge: "bg-emerald-100 text-emerald-700",
  },
  cancelled: {
    title: "کنسل شده",
    color: "text-rose-700 border-rose-300 bg-rose-50",
    badge: "bg-rose-100 text-rose-700",
  },
};

export default function Orders() {
  const [data, setData] = useState<OrdersResponse | null>(null);
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<"all" | OrderStatus>("all");
  const [search, setSearch] = useState("");
  const [loyaltyRefresh, setLoyaltyRefresh] = useState(0);

  useEffect(() => {
    fetch(`/api/admin/order?page=${page}`)
      .then((r) => r.json())
      .then(setData);
  }, [page]);

  const updateStatus = async (orderId: string, status: OrderStatus) => {
    const response = await fetch("/api/admin/order", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderId, status }),
    });
    if (!response.ok) {
      toast.error("تغییر وضعیت سفارش انجام نشد.");
      return;
    }
    if (status === "cancelled") setLoyaltyRefresh((value) => value + 1);

    setData((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        orders: prev.orders.map((order) =>
          order._id === orderId ? { ...order, status } : order,
        ),
      };
    });
  };

  const updateTrackingCode = async (orderId: string, shippingTrackingCode: string) => {
    const response = await fetch("/api/admin/order", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderId, shippingTrackingCode }),
    });
    if (!response.ok) throw new Error("کد رهگیری ذخیره نشد.");
    setData((previous) => previous && ({
      ...previous,
      orders: previous.orders.map((order) =>
        order._id === orderId
          ? {
              ...order,
              shipping: {
                ...(order.shipping || {}),
                trackingCode: shippingTrackingCode.trim() || null,
              },
            }
          : order,
      ),
    }));
  };

  const summary = useMemo(() => {
    if (!data?.orders?.length) {
      return { total: 0, paid: 0, waiting: 0, items: 0 };
    }

    return data.orders.reduce(
      (acc, order) => {
        acc.total += order.finalPrice;
        acc.items += order.items.length;
        if (order.paymentStatus === "paid") acc.paid += 1;
        else acc.waiting += 1;
        return acc;
      },
      { total: 0, paid: 0, waiting: 0, items: 0 },
    );
  }, [data]);

  const filteredOrders = useMemo(() => {
    if (!data?.orders?.length) return [];

    const normalizedSearch = search.trim().toLowerCase();

    return data.orders.filter((order) => {
      const matchesStatus =
        statusFilter === "all" ? true : order.status === statusFilter;

      if (!normalizedSearch) return matchesStatus;

      const searchableFields = [
        order._id,
        order.user?.username,
        order.user?.mobile,
        order.address?.province,
        order.address?.city,
        order.address?.address,
        ...order.items.flatMap((item) => [
          item.product.title,
          item.product.sku,
        ]),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

      return matchesStatus && searchableFields.includes(normalizedSearch);
    });
  }, [data, search, statusFilter]);

  if (!data) {
    return (
      <div className="p-4 md:p-6">
      <HybridRefundReview />
        <div className="h-72 rounded-3xl border border-dashed border-gray-300 animate-pulse bg-gray-50" />
      </div>
    );
  }

  return (
    <section className="p-4 md:p-6 space-y-5 bg-gradient-to-b from-white to-slate-50 min-h-screen">
      <LoyaltyReversalReview refresh={loyaltyRefresh} />
      <div className="rounded-3xl border bg-white/80 backdrop-blur-sm p-4 md:p-6 shadow-sm">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h1 className="text-xl md:text-2xl font-bold text-gray-800">
              سفارش‌ها
            </h1>
            <a href="/dashboard/orders/accounts" className="text-indigo-700">تحویل اکانت بازی</a>
            <p className="text-sm text-gray-500 mt-1">
              مدیریت کامل سفارش‌ها با طراحی ریسپانسیو و نمایش سریع جزئیات
            </p>
          </div>

          <span className="self-start md:self-auto rounded-full px-3 py-1 text-xs font-medium bg-gray-100 text-gray-600">
            صفحه {page} از {data.pages}
          </span>
        </div>

        <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-2xl border bg-white p-3 flex items-center gap-3">
            <Box className="w-5 h-5 text-gray-600" />
            <div>
              <p className="text-xs text-gray-500">مجموع فروش</p>
              <p className="font-semibold text-sm">
                {summary.total.toLocaleString("fa-IR")} تومان
              </p>
            </div>
          </div>

          <div className="rounded-2xl border bg-white p-3 flex items-center gap-3">
            <BadgeCheck className="w-5 h-5 text-sky-600" />
            <div>
              <p className="text-xs text-gray-500">پرداخت‌شده</p>
              <p className="font-semibold text-sm">{summary.paid} سفارش</p>
            </div>
          </div>

          <div className="rounded-2xl border bg-white p-3 flex items-center gap-3">
            <Clock3 className="w-5 h-5 text-amber-600" />
            <div>
              <p className="text-xs text-gray-500">در انتظار پرداخت</p>
              <p className="font-semibold text-sm">{summary.waiting} سفارش</p>
            </div>
          </div>

          <div className="rounded-2xl border bg-white p-3 flex items-center gap-3">
            <ShoppingBag className="w-5 h-5 text-violet-600" />
            <div>
              <p className="text-xs text-gray-500">تعداد آیتم‌ها</p>
              <p className="font-semibold text-sm">{summary.items} آیتم</p>
            </div>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="rounded-2xl border bg-white px-3 py-2">
            <label
              htmlFor="orders-search"
              className="text-xs text-gray-500 block mb-1"
            >
              جستجو (نام، موبایل، شهر، محصول، SKU یا شناسه سفارش)
            </label>
            <input
              id="orders-search"
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="مثلاً: علی، 0912، ارسال، دسته بازی ..."
              className="w-full rounded-xl border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-slate-300"
            />
          </div>

          <div className="rounded-2xl border bg-white px-3 py-2">
            <label
              htmlFor="orders-status-filter"
              className="text-xs text-gray-500 block mb-1"
            >
              فیلتر وضعیت سفارش
            </label>
            <select
              id="orders-status-filter"
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(e.target.value as "all" | OrderStatus)
              }
              className="w-full rounded-xl border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-slate-300"
            >
              <option value="all">همه وضعیت‌ها</option>
              {Object.entries(statusMap).map(([key, value]) => (
                <option key={key} value={key}>
                  {value.title}
                </option>
              ))}
            </select>
          </div>
        </div>

        <p className="mt-3 text-xs text-gray-500">
          نمایش {filteredOrders.length} سفارش از {data.orders.length} سفارش این
          صفحه
        </p>
      </div>

      {/* Desktop table */}
      <div className="hidden lg:block rounded-3xl border bg-white overflow-x-auto shadow-sm">
        <table className="min-w-[1150px] w-full text-sm">
          <thead className="bg-slate-100 text-slate-700">
            <tr>
              {[
                "#",
                "کاربر",
                "آدرس",
                "محصولات",
                "مبلغ",
                "پرداخت",
                "وضعیت",
                "تاریخ",
              ].map((title) => (
                <th key={title} className="text-right py-3 px-4 font-semibold">
                  {title}
                </th>
              ))}
            </tr>
          </thead>

          <tbody>
            {filteredOrders.map((order, index) => {
              const shippingDisplay = formatOrderShippingDisplay(order);

              return (
                <tr
                  key={order._id}
                className="border-t hover:bg-slate-50/70 align-top"
              >
                <td className="py-4 px-4 text-gray-500">{index + 1}</td>

                <td className="py-4 px-4 min-w-[180px]">
                  <p className="font-semibold text-gray-800">
                    {order.user?.username || "-"}
                  </p>
                  <p className="text-xs text-gray-500 mt-1">
                    {order.user?.mobile || "-"}
                  </p>
                </td>

                <td className="py-4 px-4 min-w-[250px] text-xs leading-5 text-gray-700">
                  <p>
                    {order.address?.province}، {order.address?.city}، پلاک{" "}
                    {order.address?.plaque}، واحد {order.address?.unit}
                  </p>
                  <p className="text-gray-500">
                    کدپستی: {order.address?.postalCode}
                  </p>
                  <p>{order.address?.address}</p>
                </td>

                <td className="py-4 px-4 min-w-[280px] space-y-2">
                  {order.items.map((item) => (
                    <div key={item._id} className="flex gap-2 items-center">
                      <ProductImage
                        src={getProductImageData(item.product).src}
                        alt={
                          getProductImageData(item.product).alt ||
                          item.product.title
                        }
                        width={36}
                        height={36}
                        sizes="36px"
                        className="h-9 w-9 rounded-lg border bg-white object-cover"
                      />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-gray-800 truncate">
                          {item.product.title}
                        </p>
                        <p className="text-[11px] text-gray-500">
                          SKU: {item.product.sku} • تعداد: {item.quantity}
                        </p>
                        {item.variantAttributes?.length ? (
                          <p className="text-[11px] text-indigo-600">
                            {item.variantAttributes
                              .map((attribute) => `${attribute.label}: ${attribute.optionLabel}`)
                              .join(" · ")}
                          </p>
                        ) : item.variantTitle ? (
                          <p className="text-[11px] text-indigo-600">مدل: {item.variantTitle}</p>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </td>

                <td className="py-4 px-4 whitespace-nowrap">
                  <p className="font-bold text-gray-900">
                    {order.finalPrice.toLocaleString("fa-IR")} تومان
                  </p>
                  {order.paymentBreakdown && <dl className="mt-1 min-w-36 space-y-1 text-xs"><PaymentBreakdown split={order.paymentBreakdown} /></dl>}
                    <GrossProfit order={order} />
                  <span
                    className={`mt-1 inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                      shippingDisplay.isCollect
                        ? "bg-amber-100 text-amber-800"
                        : "bg-blue-50 text-blue-700"
                    }`}
                  >
                    ارسال: {shippingDisplay.title} — {shippingDisplay.label}
                  </span>
                  <ShippingTrackingEditor
                    orderId={order._id}
                    value={shippingDisplay.trackingCode || ""}
                    onSave={updateTrackingCode}
                  />
                </td>

                <td className="py-4 px-4">
                  <span
                    className={`inline-flex rounded-full px-2.5 py-1 text-[11px] font-medium ${
                      order.paymentStatus === "paid"
                        ? "bg-emerald-100 text-emerald-700"
                        : "bg-amber-100 text-amber-700"
                    }`}
                  >
                    {order.paymentStatus === "paid"
                      ? "پرداخت‌شده"
                      : "در انتظار پرداخت"}
                  </span>
                </td>

                <td className="py-4 px-4">
                  <select
                    title="تغییر وضعیت"
                    value={order.status}
                    onChange={(e) =>
                      updateStatus(order._id, e.target.value as OrderStatus)
                    }
                    className={`rounded-full text-xs px-3 py-1 border font-medium ${statusMap[order.status].color}`}
                  >
                    {Object.entries(statusMap).map(([key, value]) => (
                      <option key={key} value={key}>
                        {value.title}
                      </option>
                    ))}
                  </select>
                </td>

                <td className="py-4 px-4 text-xs text-gray-500 whitespace-nowrap">
                  {toPersianDate(order.createdAt)}
                </td>
              </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Mobile cards */}
      <div className="lg:hidden space-y-3">
        {filteredOrders.map((order, index) => {
          const shippingDisplay = formatOrderShippingDisplay(order);

          return (
            <article
              key={order._id}
            className="rounded-2xl border bg-white p-4 shadow-sm space-y-3"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-xs text-gray-500">سفارش #{index + 1}</p>

                <p className="font-semibold text-gray-800 mt-1 flex items-center gap-1">
                  <User className="w-4 h-4 text-gray-400" />
                  {order.user?.username || "-"}
                </p>

                <p className="text-xs text-gray-500 mt-1 flex items-center gap-1">
                  <Phone className="w-4 h-4" />
                  {order.user?.mobile || "-"}
                </p>
              </div>

              <span
                className={`inline-flex rounded-full px-2.5 py-1 text-[11px] font-medium ${statusMap[order.status].badge}`}
              >
                {statusMap[order.status].title}
              </span>
            </div>

            <div className="text-xs text-gray-600 space-y-1">
              <p className="flex items-center gap-1 font-medium text-gray-700">
                <MapPin className="w-4 h-4" /> آدرس
              </p>
              <p>
                {order.address?.province}، {order.address?.city}، پلاک{" "}
                {order.address?.plaque}، واحد {order.address?.unit}
              </p>
              <p className="text-gray-500">
                {order.address?.address} • کدپستی: {order.address?.postalCode}
              </p>
            </div>

            <div className="text-xs text-gray-600">
              <p className="font-medium text-gray-700 mb-2 flex items-center gap-1">
                <ShoppingBag className="w-4 h-4" /> محصولات
              </p>
              <div className="space-y-2">
                {order.items.map((item) => (
                  <div key={item._id} className="flex items-center gap-2">
                    <ProductImage
                      src={getProductImageData(item.product).src}
                      alt={
                        getProductImageData(item.product).alt ||
                        item.product.title
                      }
                      width={36}
                      height={36}
                      sizes="36px"
                      className="h-9 w-9 rounded-lg border bg-white object-cover"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-gray-800 truncate">
                        {item.product.title}
                      </p>
                      <p className="text-[11px] text-gray-500">
                        SKU: {item.product.sku} • تعداد: {item.quantity}
                      </p>
                      {item.variantAttributes?.length ? (
                        <p className="text-[11px] text-indigo-600">
                          {item.variantAttributes
                            .map((attribute) => `${attribute.label}: ${attribute.optionLabel}`)
                            .join(" · ")}
                        </p>
                      ) : item.variantTitle ? (
                        <p className="text-[11px] text-indigo-600">مدل: {item.variantTitle}</p>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-xs">
              <span className="font-bold text-gray-900">
                مبلغ پرداخت‌شده: {order.finalPrice.toLocaleString("fa-IR")} تومان
              </span>
              {order.paymentBreakdown && <dl className="mt-1 min-w-36 space-y-1 text-xs"><PaymentBreakdown split={order.paymentBreakdown} /></dl>}
                    <GrossProfit order={order} />
              <span
                className={`inline-flex rounded-full px-2.5 py-0.5 font-semibold ${
                  shippingDisplay.isCollect
                    ? "bg-amber-100 text-amber-800"
                    : "bg-blue-50 text-blue-700"
                }`}
              >
                ارسال: {shippingDisplay.title} — {shippingDisplay.label}
              </span>
              <ShippingTrackingEditor
                orderId={order._id}
                value={shippingDisplay.trackingCode || ""}
                onSave={updateTrackingCode}
              />
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              <div className="text-xs text-gray-500 flex items-center gap-1">
                <Package className="w-4 h-4" />
                {toPersianDate(order.createdAt)}
              </div>

              <select
                title="تغییر وضعیت"
                value={order.status}
                onChange={(e) =>
                  updateStatus(order._id, e.target.value as OrderStatus)
                }
                className={`rounded-full text-xs px-3 py-1 border font-medium ${statusMap[order.status].color}`}
              >
                {Object.entries(statusMap).map(([key, value]) => (
                  <option key={key} value={key}>
                    {value.title}
                  </option>
                ))}
              </select>
            </div>
          </article>
          );
        })}
      </div>

      {filteredOrders.length === 0 && (
        <div className="rounded-2xl border border-dashed bg-white p-8 text-center text-sm text-gray-500">
          موردی با فیلتر یا عبارت جستجوی انتخابی پیدا نشد.
        </div>
      )}

      {/* Pagination */}
      <div className="flex flex-wrap justify-center gap-2 pt-1">
        {Array.from({ length: data.pages }).map((_, index) => (
          <button
            key={index}
            onClick={() => setPage(index + 1)}
            className={`h-9 min-w-9 px-3 rounded-full text-sm transition-colors ${
              page === index + 1
                ? "bg-teal-700 text-white shadow"
                : "bg-white border text-gray-700 hover:bg-gray-100"
            }`}
          >
            {index + 1}
          </button>
        ))}
      </div>
    </section>
  );
}

function ShippingTrackingEditor({
  orderId,
  value,
  onSave,
}: {
  orderId: string;
  value: string;
  onSave: (orderId: string, value: string) => Promise<void>;
}) {
  const [trackingCode, setTrackingCode] = useState(value);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => setTrackingCode(value), [value]);

  return (
    <div className="mt-2 flex max-w-56 items-center gap-1" dir="ltr">
      <input
        aria-label="کد رهگیری مرسوله"
        value={trackingCode}
        maxLength={64}
        onChange={(event) => setTrackingCode(event.target.value)}
        placeholder="کد رهگیری مرسوله"
        className="min-w-0 flex-1 rounded-lg border border-slate-200 px-2 py-1 text-xs outline-none focus:border-blue-400"
      />
      <button
        type="button"
        aria-label="ذخیره کد رهگیری"
        disabled={saving || trackingCode === value}
        onClick={async () => {
          setSaving(true);
          setError("");
          try {
            await onSave(orderId, trackingCode);
          } catch (reason) {
            setError(reason instanceof Error ? reason.message : "ذخیره نشد.");
          } finally {
            setSaving(false);
          }
        }}
        className="flex h-8 w-8 items-center justify-center rounded-lg bg-teal-700 text-white disabled:bg-slate-300"
      >
        <Save className="h-3.5 w-3.5" />
      </button>
      {error && <span className="sr-only" role="alert">{error}</span>}
    </div>
  );
}

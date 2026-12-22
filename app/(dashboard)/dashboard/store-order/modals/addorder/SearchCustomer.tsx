"use client";

import { useState } from "react";
import { Search } from "lucide-react";
import { toast } from "react-toastify";

import { Customer } from "@/types";
import {
  MAX_CUSTOMER_BARCODE_LENGTH,
  normalizeCustomerBarcode,
} from "@/lib/store-customer-barcodes";
import { storeCustomerMobile } from "@/lib/store-customer-mobile";
import type { AppointmentItem } from "@/types/appointments";
import { formatTehranDate, statusLabel, toman } from "../../../appointments/_components/appointment-ui";

interface SearchCustomerProps {
  customerData: Customer;
  setCustomerData: React.Dispatch<React.SetStateAction<Customer>>;
  onNext: () => void;
  barcode: string;
  lockedMobile?: boolean;
  setBarcode: (value: string) => void;
}

const SearchCustomer = ({
  customerData,
  setCustomerData,
  onNext,
  barcode,
  setBarcode,
  lockedMobile,
}: SearchCustomerProps) => {
  const [searching, setSearching] = useState(false);
  const [appointments, setAppointments] = useState<AppointmentItem[]>([]);

  const handleSearch = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (searching) return;

    const rawMobile = customerData.mobile.trim();
    const mobile = storeCustomerMobile(rawMobile) || "";
    const normalizedBarcode = normalizeCustomerBarcode(barcode);
    if (!rawMobile && !normalizedBarcode) {
      toast.warning("شماره موبایل یا بارکد دستگاه را وارد کنید.");
      return;
    }
    if (rawMobile && !mobile) {
      toast.error("شماره موبایل معتبر نیست.");
      return;
    }

    setSearching(true);
    try {
      const params = new URLSearchParams();
      if (mobile) params.set("mobile", mobile);
      if (normalizedBarcode) params.set("barcode", normalizedBarcode);
      const res = await fetch(`/api/admin/store-order/customer?${params}`);
      const data = await res.json();

      if (res.status === 404) {
        if (!lockedMobile) setCustomerData({
          _id: "",
          name: "",
          mobile,
          lastName: "",
          sex: "",
          birthday: "",
          description: "",
          createdAt: "",
          updatedAt: "",
        });
        toast.info("مشتری پیدا نشد. اطلاعات مشتری جدید را وارد کنید.");
      } else if (res.ok && data.data) {
        setCustomerData({ ...data.data, mobile: data.data.mobile || mobile });
        toast.success("مشتری پیدا شد.");
      } else {
        throw new Error(data?.message || data?.error || "خطا در جست‌وجوی مشتری");
      }

      setBarcode(normalizedBarcode);
      if (data.appointments?.length) setAppointments(data.appointments);
      else onNext();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "جست‌وجوی مشتری انجام نشد.");
    } finally {
      setSearching(false);
    }
  };

  return (
    <form onSubmit={handleSearch} className="space-y-4">
      <p className="text-sm text-slate-600">
        با شماره موبایل یا بارکد دستگاه جست‌وجو کنید.
      </p>

      <div className="flex flex-col gap-3 md:flex-row">
        <input
          aria-label="شماره موبایل"
          disabled={searching}
          readOnly={lockedMobile}
          dir="ltr"
          type="tel"
          value={customerData.mobile}
          onChange={(e) => {
            setAppointments([]);
            setCustomerData((prev) => ({ ...prev, mobile: e.target.value }));
          }}
          className="h-11 w-full rounded-xl border border-slate-300 px-3 text-base text-slate-700 outline-none ring-indigo-100 transition focus:ring-4"
          placeholder="09xxxxxxxxx"
        />

        <input
          aria-label="بارکد دستگاه"
          disabled={searching}
          dir="ltr"
          maxLength={MAX_CUSTOMER_BARCODE_LENGTH}
          value={barcode}
          onChange={(event) => { setAppointments([]); setBarcode(event.target.value); }}
          className="h-11 w-full rounded-xl border border-slate-300 px-3 text-base text-slate-700 outline-none ring-indigo-100 transition focus:ring-4"
          placeholder="بارکد (اختیاری)"
        />

        <button
          title="جستجو"
          type="submit"
          disabled={searching}
          className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 text-sm font-medium text-white transition hover:bg-indigo-700"
        >
          <Search className="h-4 w-4" />
          جستجو و ادامه
        </button>
      </div>
      {appointments.length > 0 && <section role="alert" dir="rtl" className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm">
        <h3 className="font-bold text-amber-900">این مشتری نوبت حضوری فعال دارد.</h3>
        <p>قبل از ثبت سفارش جدید، نوبت‌های مرتبط را بررسی کنید.</p>
        {appointments.map(item => <article key={item._id} className="space-y-2 rounded-lg bg-white p-3">
          <div className="flex flex-wrap justify-between gap-2 font-bold">
            <span>{item.customerName} · <bdi>{item.trackingCode}</bdi></span>
            <span>{statusLabel[item.status]}</span>
          </div>
          <div>{item.device.toUpperCase()} · {item.serviceType === "game_install" ? "نصب بازی" : "تعمیرات"} · {formatTehranDate(item.startsAt)}</div>
          <div>پرداخت: {({ unpaid: "پرداخت نشده", paid: "پرداخت شده", initiating: "در حال شروع", pending: "در انتظار", failed: "ناموفق" } as Record<string, string>)[item.payment?.status || "unpaid"]} · مبلغ: {toman(item.pricing?.finalAmount ?? item.payment?.amount)}</div>
          <a target="_blank" rel="noopener noreferrer" href={`/dashboard/appointments?appointment=${item._id}`} className="inline-block font-bold text-indigo-700 underline">مشاهده جزئیات نوبت</a>
        </article>)}
        <button type="button" disabled={searching} onClick={onNext} className="rounded-lg bg-indigo-600 px-4 py-2 font-bold text-white">ادامه ثبت سفارش دستی</button>
      </section>}
    </form>
  );
};

export default SearchCustomer;

"use client";

import { useState } from "react";
import { apiFetch } from "@/lib/loyalty/ui";

type Address = {
  _id: string;
  province: string;
  city: string;
  address: string;
  plaque?: string;
  unit?: string;
  postalCode?: string;
  recipientName?: string;
  phone?: string;
  isDefault?: boolean;
};

export default function UserAddresses({ id, count }: { id: string; count: number }) {
  const [addresses, setAddresses] = useState<Address[]>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  async function load() {
    if (addresses || loading) return;
    setLoading(true);
    setError("");
    const response = await apiFetch<Address[]>(`/api/admin/user/${id}/addresses`, { cache: "no-store" });
    if (response.ok && response.data) setAddresses(response.data);
    else setError(response.error ?? "آدرس‌ها دریافت نشدند.");
    setLoading(false);
  }

  if (!count) return <p className="text-xs text-slate-500">آدرس ثبت نشده</p>;
  return (
    <details className="text-sm" onToggle={event => { if (event.currentTarget.open) void load(); }}>
      <summary className="cursor-pointer font-semibold text-indigo-700">
        آدرس‌ها ({count.toLocaleString("fa-IR")})
      </summary>
      {loading && <p role="status">در حال دریافت آدرس‌ها…</p>}
      {error && <p role="alert">{error} <button type="button" className="underline" onClick={load}>تلاش دوباره</button></p>}
      {addresses?.length === 0 && <p>آدرس ثبت نشده</p>}
      {addresses?.map(address => (
        <div key={address._id} className="mt-2 break-words rounded-lg bg-slate-50 p-2 text-start">
          <p>{address.province}، {address.city}، {address.address}</p>
          {address.plaque && <p>پلاک {address.plaque}</p>}
          {address.unit && <p>واحد {address.unit}</p>}
          {address.postalCode && <p>کد پستی {address.postalCode}</p>}
          {address.recipientName && <p>گیرنده {address.recipientName}</p>}
          {address.phone && <p>شماره تماس {address.phone}</p>}
          {address.isDefault && <p>آدرس پیش‌فرض</p>}
        </div>
      ))}
    </details>
  );
}

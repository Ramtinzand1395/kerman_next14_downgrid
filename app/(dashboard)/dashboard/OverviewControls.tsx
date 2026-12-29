"use client";

import { useState, type ReactNode } from "react";
import { RefreshCw, ShoppingBag, CalendarDays, Truck, Boxes, ShoppingCart } from "lucide-react";

export function Refresh() {
  return (
    <button className="flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 px-3 text-sm hover:text-teal-700" onClick={() => window.location.reload()}>
      <RefreshCw size={16} /> به‌روزرسانی
    </button>
  );
}

type Point = { label: string; amount: number; count: number; booked: number; estimated: number; invalid: number };
type Trend = { hours: Point[]; days: Point[] } | null;
const periods = ["امروز", "۷ روز", "۳۰ روز"];
const definitions = {
  sales: {
    title: "فروش محصولات", booked: "سفارش ثبت‌شده", paid: "سفارش پرداخت‌شده", amount: "جمع فروش محصولات",
    description: "ثبت بر اساس زمان ایجاد سفارش است. فروش شامل مبلغ نهایی با ارسال پس از تخفیف در زمان تأیید پرداخت است. سفارش لغوشده، دستی و صندوق در فروش محصول لحاظ نمی‌شود.",
  },
  appointments: {
    title: "نوبت‌ها", booked: "نوبت در برنامه", paid: "نوبت پرداخت‌شده", amount: "جمع دریافتی نوبت‌ها",
    description: "تعداد بر اساس زمان شروع نوبت و دریافتی بر اساس زمان پرداخت است. مبلغ شامل پیک است. نوبت‌های رد و لغوشده کنار گذاشته شده‌اند.",
  },
  courier: {
    title: "پیک", booked: "درخواست جمع‌آوری", paid: "نوبت پیکی پرداخت‌شده", amount: "جمع دریافتی پیک",
    description: "تعداد بر اساس تاریخ جمع‌آوری است. هزینه نهایی پیک در تاریخ پرداخت نوبت محاسبه می‌شود و بخشی از دریافتی نوبت‌هاست. درخواست‌های لغو و ردشده حذف شده‌اند.",
  },
};

const number = (value: number) => value.toLocaleString("fa-IR");
const missing = "اطلاعات در دسترس نیست";

function TrendPanel({ kind, trend, period, changePeriod }: {
  kind: keyof typeof definitions; trend: Trend; period: number; changePeriod: (period: number) => void;
}) {
  const [field, setField] = useState<"amount" | "booked" | "count">("amount");
  const [selected, setSelected] = useState<number | null>(null);
  const info = definitions[kind];
  if (!trend) return <p role="alert">{info.title} · {missing}</p>;
  const points = [trend.hours, trend.days.slice(-7), trend.days][period];
  const metrics = ["amount", "booked", "count"] as const;
  const max = Math.max(0, ...points.map(point => point[field]));
  const currency = field === "amount";
  const value = (n: number) => number(n) + (currency ? " تومان" : "");
  const invalid = points.some(p => p.invalid > 0);
  const estimated = points.reduce((sum, point) => sum + point.estimated, 0);
  const current = points[selected ?? points.length - 1];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-bold">{info.title}</h2>
        <div className="flex rounded-xl bg-slate-100 p-1 text-sm">
          {periods.map((label, index) => (
            <button key={label} aria-pressed={period === index} onClick={() => { changePeriod(index); setSelected(null); }}
              className={period === index ? "rounded-lg bg-white px-3 py-2 font-bold text-teal-800 shadow-sm" : "px-3 py-2 text-slate-600"}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        {metrics.map(key => {
          const sum = points.reduce((total, point) => total + point[key], 0);
          return (
            <button key={key} aria-pressed={field === key} onClick={() => setField(key)}
              className={`rounded-xl border p-3 text-right ${field === key ? "border-teal-600 bg-teal-50 text-teal-800" : "border-slate-200 hover:border-teal-600"}`}>
              <span className="block text-xs">{info[key === "count" ? "paid" : key]}</span>
              <strong className="mt-2 block text-lg">
                {key === "amount" && (invalid || !Number.isSafeInteger(sum)) ? missing : number(sum) + (key === "amount" ? " تومان" : "")}
              </strong>
            </button>
          );
        })}
      </div>
      {currency && invalid ? <p>{missing}؛ مبلغ برخی پرداخت‌ها معتبر نیست.</p> : (
        <div dir="ltr" className="overflow-x-auto">
          <div style={{ minWidth: points.length * 32 }}>
            <div className="flex justify-between gap-3 py-2 text-xs" dir="rtl" aria-live="polite">
              <strong>{current?.label} · {current && value(current[field])}</strong>
              <span>بیشترین مقدار {value(max)}</span>
            </div>
            <div className="flex h-48 items-end border-b border-slate-200 bg-[linear-gradient(to_bottom,var(--dashboard-border)_1px,transparent_1px)] bg-[length:100%_25%]">
              {points.map((point, index) => (
                <button key={index} aria-label={point.label + "، " + value(point[field])}
                  title={point.label + " · " + value(point[field])}
                  onFocus={() => setSelected(index)} onMouseEnter={() => setSelected(index)} onClick={() => setSelected(index)}
                  className="flex h-full flex-1 items-end justify-center px-1 hover:bg-teal-50">
                  <span className="w-full max-w-12 rounded-t-md bg-teal-600" style={{
                    height: point[field] ? Math.max(1, point[field] / max * 100) + "%" : "0%",
                    backgroundColor: point === current ? "var(--dashboard-primary)" : undefined,
                  }} />
                </button>
              ))}
            </div>
            <div className="flex pt-2 text-center text-[11px] text-slate-500">
              {points.map((point, index) => (
                <span key={index} className="flex-1" dir="rtl">
                  {index % Math.ceil(points.length / 6) === 0 || index === points.length - 1 ? point.label : ""}
                </span>
              ))}
            </div>
            {!max && <p dir="rtl" className="pt-3 text-center text-sm">برای این شاخص در بازهٔ انتخابی موردی ثبت نشده است.</p>}
          </div>
        </div>
      )}
      {estimated > 0 && <p className="text-sm font-bold text-rose-700">زمان پرداخت {number(estimated)} سفارش پرداخت‌شده نامشخص است. تاریخ ثبت آن‌ها برای محاسبه بازه استفاده شده است.</p>}
      <p className="text-xs leading-6 text-slate-500">{info.description}</p>
      <details>
        <summary className="cursor-pointer py-2 text-sm font-bold text-teal-700">ریز تعداد و مبالغ {periods[period]}</summary>
        <div className="overflow-x-auto">
          <table className="w-full whitespace-nowrap text-right text-sm">
            <thead><tr>{[period === 0 ? "ساعت" : "روز", info.booked, info.paid, info.amount + " (تومان)"].map(title =>
              <th className="p-3" key={title}>{title}</th>)}</tr></thead>
            <tbody>{points.slice().reverse().map(point => (
              <tr className="border-t border-slate-100" key={point.label}>
                <td className="p-3">{point.label}</td>
                <td className="p-3">{number(point.booked)}</td>
                <td className="p-3">{number(point.count)}</td>
                <td className="p-3">{point.invalid ? missing : number(point.amount)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

const tabs = [
  { id: "sales", label: "سفارش‌ها و فروش", icon: ShoppingBag },
  { id: "appointments", label: "نوبت‌ها", icon: CalendarDays },
  { id: "courier", label: "پیک", icon: Truck },
  { id: "stock", label: "موجودی", icon: Boxes },
  { id: "traffic", label: "سبد خرید و رفتار مشتریان", icon: ShoppingCart },
] as const;

export function Reports({ showTraffic, sales, appointments, courier, orders, stock, traffic }: {
  showTraffic: boolean; sales: Trend; appointments: Trend; courier: Trend; orders: ReactNode; stock: ReactNode; traffic: ReactNode;
}) {
  const [tab, setTab] = useState<typeof tabs[number]["id"]>(showTraffic ? "traffic" : "sales");
  const [period, setPeriod] = useState(1);
  const trends = { sales, appointments, courier };
  return (
    <section id="sales" className="dashboard-panel min-w-0 space-y-5">
      <nav aria-label="گزارش‌های فروشگاه" className="flex flex-wrap gap-2 border-b border-slate-200 pb-3 text-sm">
        {tabs.map(({ id, label, icon: Icon }) => (
          <button key={id} onClick={() => {
            if (id === "traffic" && !showTraffic) window.location.assign("/dashboard?report=traffic#sales");
            else setTab(id);
          }} aria-pressed={tab === id}
            className={`flex min-h-11 items-center gap-2 rounded-xl px-3 ${tab === id ? "bg-teal-700 font-bold text-white" : "text-slate-600 hover:bg-teal-50"}`}>
            <Icon size={17} />{label}
          </button>
        ))}
      </nav>
      {tab === "stock" ? stock : tab === "traffic" ? traffic : (
        <>
          <TrendPanel key={tab} kind={tab} trend={trends[tab]} period={period} changePeriod={setPeriod} />
          {tab === "sales" && orders}
          {tab !== "sales" && <a className="inline-block text-sm font-bold text-teal-700" href={tab === "courier" ? "/dashboard/appointments?tab=courier" : "/dashboard/appointments"}>مشاهده فهرست {tab === "courier" ? "پیک" : "نوبت‌ها"}</a>}
        </>
      )}
    </section>
  );
}
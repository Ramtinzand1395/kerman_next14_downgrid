import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { BadgeCheck, Banknote, Boxes, ShoppingBag, type LucideIcon } from "lucide-react";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import Link from "@/app/components/navigation/NavigationFeedback";
import dbConnect from "@/lib/mongodb";
import { Refresh, Reports } from "./OverviewControls";
import User from "@/model/User";
import Traffic from "./OverviewTraffic";
import { available, inventoryList, orderQueues, overview, recentOrders, stockFilters, type RecentOrder } from "./overview-data";

export const dynamic = "force-dynamic";

const missing = "اطلاعات در دسترس نیست";
const panel = "dashboard-panel min-w-0 space-y-4";
const linkStyle = "text-sm font-bold text-teal-700 hover:underline";
const labels: Record<string, string> = {
  pending: "در انتظار پردازش", processing: "در حال پردازش", shipped: "ارسال‌شده",
  delivered: "تحویل‌شده", cancelled: "لغوشده", paid: "پرداخت‌شده", unpaid: "پرداخت‌نشده",
  failed: "پرداخت ناموفق", pending_refund: "در انتظار بازپرداخت",
};
const queues = {
  pending: "سفارش‌های پرداخت‌شده در انتظار پردازش",
  processing: "سفارش‌های پرداخت‌شده در حال پردازش",
  refund: "سفارش‌های در انتظار بازپرداخت",
  low: "کم‌موجودی فروشگاه (۱ عدد)",
  empty: "محصولات ناموجود در فروشگاه",
  draft: "محصولات پیش‌نویس",
};
const format = (value: number | null | undefined) => value?.toLocaleString("fa-IR") ?? missing;
const money = (value: number | null) => value != null && Number.isSafeInteger(value) ? format(value) + " تومان" : missing;
const date = new Intl.DateTimeFormat("fa-IR", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Tehran" });

function Metric({ label, value, note, href, icon: Icon }: {
  label: string; value: string; note: string; href: string; icon: LucideIcon;
}) {
  return (
    <Link href={href} className="dashboard-panel flex flex-col gap-2 hover:border-teal-600">
      <span className="flex items-center justify-between gap-2 text-sm font-bold">
        {label}<Icon size={20} className="text-teal-700" />
      </span>
      <strong className="text-xl xl:text-2xl">{value}</strong>
      <span className="text-xs leading-5 text-slate-500">{note}</span>
    </Link>
  );
}

function Orders({ rows }: { rows: RecentOrder[] | null }) {
  if (!rows) return <p>{missing}</p>;
  if (!rows.length) return <p>سفارشی ثبت نشده است.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full whitespace-nowrap text-right text-sm">
        <thead className="text-slate-500">
          <tr>{["شماره سفارش و اقلام", "مشتری", "مبلغ نهایی", "پرداخت", "پردازش", "زمان ثبت"].map(label =>
            <th key={label} className="px-3 py-3">{label}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map(order => {
            const customer = order.user as { firstName?: string; lastName?: string } | null;
            return (
              <tr key={String(order._id)} className="border-t border-slate-100">
                <td className="p-3">
                  <details>
                    <summary className="cursor-pointer font-bold text-teal-700">
                      {order.invoiceNumber || order.trackingCode || String(order._id)}
                    </summary>
                    <ul className="max-w-64 space-y-2 whitespace-normal pt-3 text-xs">
                      {order.items?.map((item: { productTitle?: string; variantTitle?: string; quantity: number }, index: number) => (
                        <li key={index}>{item.productTitle || "عنوان نامشخص"} {item.variantTitle} × {format(item.quantity)}</li>
                      ))}
                    </ul>
                  </details>
                </td>
                <td className="p-3">{[customer?.firstName, customer?.lastName].filter(Boolean).join(" ") || "—"}</td>
                <td className="p-3">{money(order.finalPrice)}</td>
                <td className="p-3">
                  <span className={order.paymentStatus === "paid" ? "rounded-lg bg-teal-50 px-2 py-1 text-teal-800" : "text-rose-700"}>
                    {labels[order.paymentStatus] || "نامشخص"}
                  </span>
                </td>
                <td className="p-3">{labels[order.status] || "نامشخص"}</td>
                <td className="p-3" dir="ltr">{order.createdAt ? date.format(order.createdAt) : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

async function Queue({ list, page }: { list: keyof typeof queues; page: number }) {
  const skip = (page - 1) * 10;
  const stock = Object.hasOwn(stockFilters, list);
  const items = stock ? await available(inventoryList(list as keyof typeof stockFilters, skip)) : null;
  const orders = stock ? null : await available(recentOrders(orderQueues[list as keyof typeof orderQueues], skip, 11));
  const size = (items ?? orders)?.length;
  return (
    <section className={panel}>
      <Link href="/dashboard" className={linkStyle}>بازگشت به نمای کلی</Link>
      <h1 className="text-xl font-bold">{queues[list]}</h1>
      {stock ? (
        <ul className="divide-y divide-slate-100">
          {!items ? missing : !items.length ? "موردی پیدا نشد." : items.slice(0, 10).map(item =>
            <li className="flex justify-between gap-4 py-3" key={String(item._id)}>
              {item.title}{list !== "draft" && <span>موجودی فروشگاه {format(item.units)}</span>}
            </li>)}
        </ul>
      ) : <Orders rows={orders?.slice(0, 10) ?? null} />}
      <div className="flex gap-4">
        {page > 1 && <Link className={linkStyle} href={`/dashboard?list=${list}&page=${page - 1}`}>صفحه قبل</Link>}
        {size === 11 && <Link className={linkStyle} href={`/dashboard?list=${list}&page=${page + 1}`}>صفحه بعد</Link>}
        <Link className={linkStyle} href={stock ? "/dashboard/products" : "/dashboard/orders"}>{stock ? "مدیریت محصولات" : "مدیریت سفارش‌ها"}</Link>
      </div>
    </section>
  );
}

export default async function DashboardPage({ searchParams }: { searchParams: { list?: string; page?: string; report?: string; carts?: string; state?: string } }) {
  const session = await getServerSession(authOptions);
  if (session?.user?.role !== "superadmin") redirect(session?.user?.role === "admin" ? "/dashboard/store-order" : "/");
  try {
    await dbConnect();
    if (searchParams.report === "traffic" && !await User.exists({ _id: session.user.id, role: "superadmin" })) {
      return <p role="alert">دسترسی به گزارش مجاز نیست.</p>;
    }
  } catch {
    return <div role="alert" className={panel}>{missing} <Refresh /></div>;
  }
  const { list, page } = searchParams;
  if (typeof list === "string" && Object.hasOwn(queues, list)) {
    return <Queue list={list as keyof typeof queues} page={page && /^[1-9]\d{0,4}$/.test(page) ? Number(page) : 1} />;
  }
  const now = new Date();
  const data = await overview(now);
  const paid = data.trend?.hours.reduce((sum, point) => sum + point.count, 0) ?? null;
  const amount = data.trend?.hours.some(point => point.invalid) ? null : data.trend?.hours.reduce((sum, point) => sum + point.amount, 0) ?? null;
  const tasks = [
    { label: "بررسی بازپرداخت", count: data.refund, href: "/dashboard?list=refund", priority: "فوری" },
    { label: "شروع پردازش سفارش پرداخت‌شده", count: data.pending, href: "/dashboard?list=pending", priority: "بالا" },
    { label: "تأیید نوبت", count: data.appointments, href: "/dashboard/appointments?status=pending", priority: "بالا" },
    { label: "پیگیری سفارش در حال پردازش", count: data.processing, href: "/dashboard?list=processing", priority: "عادی" },
    { label: "بررسی موجودی کم", count: data.products?.low, href: "/dashboard?list=low", priority: "عادی" },
  ];
  const active = tasks.filter(task => task.count != null && task.count > 0);
  return (
    <div dir="rtl" className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black">وضعیت فروشگاه</h1>
          <p className="mt-2 text-xs text-slate-500">آخرین به‌روزرسانی {date.format(now)} به وقت تهران · امروز از ساعت ۰۰:۰۰</p>
        </div>
        <Refresh />
      </header>
      <section aria-label="شاخص‌های فروشگاه" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric label="فروش امروز محصولات" value={money(amount)} note={data.trend?.hours.some(point => point.estimated) ? "شامل پرداخت با تاریخ تخمینی" : "پرداخت تأییدشده با احتساب ارسال"} href="/dashboard#sales" icon={Banknote} />
        <Metric label="سفارش‌های امروز" value={format(data.created)} note="تمام سفارش‌های محصول ثبت‌شده امروز" href="/dashboard/orders" icon={ShoppingBag} />
        <Metric label="پرداخت‌شده امروز" value={format(paid)} note="بر اساس گزارش فروش امروز" href="/dashboard/orders" icon={BadgeCheck} />
        <Metric label="ناموجود در فروشگاه" value={format(data.products?.empty)} note="محصولات منتشرشده با موجودی صفر" href="/dashboard?list=empty" icon={Boxes} />
      </section>
      <Reports
        sales={data.trend}
        appointments={data.services?.appointments ?? null}
        courier={data.services?.courier ?? null}
        showTraffic={searchParams.report === "traffic"}
        traffic={searchParams.report === "traffic" ? <Traffic page={searchParams.carts} filter={searchParams.state} /> : null}
        orders={(
      <section className={panel}>
        <div className="flex flex-wrap justify-between gap-2">
          <h2 className="text-lg font-bold">آخرین سفارش‌های محصول</h2>
          <Link className={linkStyle} href="/dashboard/orders">مشاهده همه سفارش‌ها</Link>
        </div>
        <Orders rows={data.orders} />
      </section>
        )}
        stock={(
        <section className={panel + ""}>
          <h2 className="text-lg font-bold">موجودی فروشگاه</h2>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Link href="/dashboard/products" className="flex flex-col gap-2 rounded-xl bg-teal-50 p-3 text-sm text-teal-800">
              کل موجودی فروشگاه<strong className="text-lg">{format(data.products?.total)} عدد</strong>
            </Link>
            {(["empty", "low", "draft"] as const).map(key => (
              <Link key={key} href={`/dashboard?list=${key}`} className="flex flex-col gap-2 rounded-xl bg-slate-50 p-3 text-sm hover:text-teal-700">
                {queues[key]}<strong className="text-lg">{format(data.products?.[key])}</strong>
              </Link>
            ))}
          </div>
          <p className="text-xs text-slate-500">کل موجودی شامل همهٔ مدل‌های محصولات و پیش‌نویس‌هاست. ناموجود و کم‌موجودی برای محصولات منتشرشده با موجودی ثبت‌شده محاسبه می‌شوند.</p>
        </section>
        )}
      />
        <section className={panel}>
          <h2 className="text-lg font-bold">نیازمند رسیدگی</h2>
          {active.map(task => (
            <Link key={task.href} href={task.href} className="flex min-h-11 items-center gap-3 border-b border-slate-100 pb-2 text-sm hover:text-teal-700">
              <span className={task.priority === "عادی" ? "text-xs text-slate-500" : "text-xs font-bold text-rose-700"}>{task.priority}</span>
              {task.label}
              <strong className="mr-auto rounded-lg bg-slate-100 px-3 py-1">{format(task.count)}</strong>
            </Link>
          ))}
          {tasks.some(task => task.count == null) ? <p className="text-sm">اطلاعات برخی صف‌ها در دسترس نیست.</p>
            : !active.length && <p className="text-sm text-teal-700">همهٔ صف‌های بررسی‌شده خالی‌اند.</p>}
        </section>
    </div>
  );
}

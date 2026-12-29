import Link from "@/app/components/navigation/NavigationFeedback";
import StoreActivity from "@/model/StoreActivity";
import User from "@/model/User";
import { day } from "@/lib/store-activity";
import { resolveReportRange } from "@/lib/dashboard-date-range";

const states = {
  all: "همه", open: "فعال", abandoned: "رهاشده", converted: "تبدیل‌شده", empty: "خالی",
};
const format = (n: number) => n.toLocaleString("fa-IR");
const amount = (n: number) => format(n) + " تومان";
const stamp = new Intl.DateTimeFormat("fa-IR", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Tehran" });
const url = (state: string, page = 1) => `/dashboard?report=traffic&state=${state}&carts=${page}#sales`;

type Summary = {
  visits: { count: number; daily: number }[];
  buyers: { count: number; converted: number; registered: number }[];
  timeline: { _id: string; count: number }[];
  states: { _id: string; count: number }[];
};

async function loadReport(page: number, filter: keyof typeof states) {
  const now = new Date();
  const range = resolveReportRange({ range: "last30" }, now);
  const cutoff = new Date(+now - day);
  const scope = { at: { $gte: range.startInclusive, $lte: now } };
  const localDay = (date: Date) => date.toLocaleDateString("sv-SE", { timeZone: "Asia/Tehran" });
  const days = { $gte: localDay(range.startInclusive), $lte: localDay(now) };
  const carts = { kind: "basket" } as const;
  const customer = { $ifNull: ["$user", "$browser"] };
  const status = { $cond: [
    { $and: [{ $eq: ["$state", "open"] }, { $lte: ["$at", cutoff] }] },
    "abandoned", "$state",
  ] };
  const [results, rows] = await Promise.all([
    StoreActivity.aggregate<Summary>([
      { $match: scope },
      { $project: { kind: 1, user: 1, browser: 1, at: 1, state: 1, added: 1 } },
      { $facet: {
        visits: [
          { $match: { kind: "visit" } },
          { $group: { _id: customer, days: { $addToSet: {
            $dateToString: { date: "$at", timezone: "Asia/Tehran", format: "%Y-%m-%d" },
          } } } },
          { $group: { _id: null, count: { $sum: 1 }, daily: { $sum: { $size: "$days" } } } },
        ],
        states: [
          { $match: carts }, { $group: { _id: status, count: { $sum: 1 } } },
        ],
        buyers: [
          { $match: { ...carts, added: { $elemMatch: days } } },
          { $group: {
            _id: customer, converted: { $max: { $cond: [{ $eq: ["$state", "converted"] }, 1, 0] } },
            registered: { $max: { $cond: [{ $ifNull: ["$user", false] }, 1, 0] } },
          } },
          { $group: { _id: null, count: { $sum: 1 }, converted: { $sum: "$converted" }, registered: { $sum: "$registered" } } },
        ],
        timeline: [
          { $match: carts }, { $unwind: "$added" }, { $match: { added: days } },
          { $group: { _id: {
            person: customer, date: "$added",
          } } },
          { $group: { _id: "$_id.date", count: { $sum: 1 } } },
        ],
      } },
    ]).option({ maxTimeMS: 5000 }),
    StoreActivity.find({
      ...scope, ...carts,
      ...(filter === "open" ? { state: "open", at: { $gt: cutoff, $lte: now } }
        : filter === "abandoned" ? { state: "open", at: { $gte: range.startInclusive, $lte: cutoff } }
        : filter === "all" ? {} : { state: filter }),
    }).sort({ at: -1, _id: -1 }).skip((page - 1) * 15).limit(15).lean().maxTimeMS(3000),
  ]);
  const ids = [...new Set(rows.flatMap(row => row.user ? [row.user] : []))];
  const users = ids.length ? await User.find({ _id: { $in: ids }, role: "user" })
    .select("firstName lastName mobile phoneVerifiedAt").lean().maxTimeMS(2000) : [];
  const accounts = new Map(users.map(user => [String(user._id), user]));
  const [stats] = results;
  const counts = new Map(stats.states.map(entry => [entry._id, entry.count]));
  const all = stats.states.reduce((sum, entry) => sum + entry.count, 0);
  const total = filter === "all" ? all : counts.get(filter) ?? 0;
  return { stats, rows, accounts, counts, total, all, cutoff, range };
}

export default async function Traffic({ page, filter }: { page?: string; filter?: string }) {
  const index = page && /^[1-9]\d{0,3}$/.test(page) ? Number(page) : 1;
  const state = filter && Object.hasOwn(states, filter) ? filter as keyof typeof states : "all";
  const report = await loadReport(index, state).catch(() => null);
  if (!report) return <p role="alert">گزارش رفتار مشتریان در دسترس نیست.</p>;
  const { stats, accounts, rows, counts, total, all, cutoff, range } = report;
  const visitors = stats.visits[0]?.count;
  const buyers = stats.buyers[0];
  const rate = buyers?.count ? (buyers.converted / buyers.count).toLocaleString("fa-IR", { style: "percent", maximumFractionDigits: 1 }) : "—";
  const daily = new Map(stats.timeline.map(row => [row._id, row.count]));
  const peak = Math.max(1, ...daily.values());
  const metrics = [
    ["بازدید روزانه · مجموع", stats.visits[0] ? format(stats.visits[0].daily) : "—"],
    ["بازدیدکنندگان یکتا", visitors == null ? "—" : format(visitors)],
    ["افزودن به سبد · کاربران یکتا", buyers ? format(buyers.count) : "—"],
    ["واردشده / مهمان", buyers ? format(buyers.registered) + " / " + format(buyers.count - buyers.registered) : "—"],
    ["خریداران از این سبدها", buyers ? format(buyers.converted) : "—"],
    ["نرخ تبدیل کاربران", rate],
  ];
  return (
    <section className="space-y-5 text-sm">
      <h2 className="text-lg font-bold">سبد خرید و رفتار مشتریان · ۳۰ روز اخیر</h2>
      <p className="text-xs leading-6 text-slate-500">فقط داده‌های ثبت‌شده پس از فعال‌سازی پایش. بازدید روزانه برای هر حساب یا مرورگر مهمان روزی یک بار و بازدیدکنندهٔ یکتا یک بار در کل بازه شمرده می‌شود. بازدید مدیران واردشده حذف می‌شود. نرخ تبدیل سهم افرادی است که در این بازه به سبد افزوده‌اند و همان سبد به پرداخت موفق رسیده است.</p>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {metrics.map(([label, value]) => (
          <div className="rounded-xl border border-slate-200 p-3" key={label}>
            <span className="text-xs">{label}</span>
            <strong className="mt-2 block text-xl">{value}</strong>
          </div>
        ))}
      </div>
      <h3 className="font-bold">روند افزودن به سبد · کاربران یکتای هر روز</h3>
      <div className="max-h-60 overflow-y-auto space-y-2" dir="rtl">
        {range.buckets.slice().reverse().map(bucket => {
          const key = bucket.startInclusive.toLocaleDateString("sv-SE", { timeZone: "Asia/Tehran" });
          const n = daily.get(key);
          return (
            <div className="flex items-center gap-3 text-xs" key={key}>
              <span className="w-16">{bucket.label}</span>
              <div className="h-3 flex-1 rounded bg-slate-100"><div className="h-full rounded bg-teal-600" style={{ width: ((n ?? 0) / peak) * 100 + "%" }} /></div>
              <strong className="w-10">{n == null ? "—" : format(n)}</strong>
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-2">
        {(Object.keys(states) as (keyof typeof states)[]).map(key => (
          <Link key={key} href={url(key)} prefetch={false} aria-current={key === state ? "page" : undefined}
            className={key === state ? "rounded-xl bg-teal-700 px-3 py-2 text-white" : "rounded-xl border border-slate-200 px-3 py-2"}>
            {states[key]} · {format(key === "all" ? all : counts.get(key) ?? 0)}
          </Link>
        ))}
      </div>
      <p className="text-xs leading-6 text-slate-500">سبدهای دارای تغییر در ۳۰ روز اخیر. خط تیره یعنی داده‌ای ثبت نشده است. سبد غیرخالی بعد از ۲۴ ساعت بدون تغییر رهاشده است. مبلغ بر اساس قیمت زمان ثبت سبد و پیش از تخفیف‌های پرداخت است. اطلاعات این بخش پس از ۹۰ روز بی‌فعالیتی حذف می‌شود.</p>
      <div className="overflow-x-auto">
        <table className="w-full whitespace-nowrap text-right text-sm">
          <thead><tr>{["مشتری", "موبایل تأییدشده", "وضعیت", "تعداد", "مبلغ", "آخرین فعالیت", "اقلام"].map(title =>
            <th key={title} className="p-3">{title}</th>)}</tr></thead>
          <tbody>{rows.map(row => {
            const account = row.user ? accounts.get(row.user) : null;
            const status = row.state === "open" && row.at <= cutoff ? "abandoned" : row.state;
            const sum = row.lines.reduce((value, line) => value + line.price * line.quantity, 0);
            return (
              <tr key={row._id} className="border-t border-slate-100 align-top">
                <td className="p-3">{account ? (
                  <Link prefetch={false} className="font-bold text-teal-700 underline" href={"/dashboard/users?customer=" + row.user}>
                    {[account.firstName, account.lastName].filter(Boolean).join(" ") || "پروفایل مشتری"}
                  </Link>
                ) : row.user ? "حساب در دسترس نیست" : "مهمان"}</td>
                <td className="p-3" dir="ltr">{account?.phoneVerifiedAt && account.mobile ? account.mobile : "—"}</td>
                <td className="p-3">{status && states[status]}</td>
                <td className="p-3">{format(row.lines.reduce((sum, line) => sum + line.quantity, 0))}</td>
                <td className="p-3">{Number.isSafeInteger(sum) ? amount(sum) : "—"}</td>
                <td className="p-3" dir="ltr">{stamp.format(row.at)}</td>
                <td className="p-3">
                  {row.lines.length ? <details>
                    <summary className="cursor-pointer font-bold text-teal-700">جزئیات سبد</summary>
                    <ul className="w-60 space-y-2 whitespace-normal pt-2">
                      {row.lines.map(line => (
                        <li key={line.id + line.variant}>
                          {line.kind === "service" ? "خدمت" : "محصول"} · {line.title}
                          <div>{format(line.quantity)} × {amount(line.price)}</div>
                        </li>
                      ))}
                    </ul>
                  </details> : "خالی"}
                </td>
              </tr>
            );
          })}</tbody>
        </table>
        {!rows.length && <p className="py-4">سبدی برای این فیلتر ثبت نشده است.</p>}
      </div>
      <div className="flex gap-4 text-teal-700">
        {index > 1 && <Link prefetch={false} href={url(state, index - 1)}>صفحهٔ قبل</Link>}
        {index * 15 < total && <Link prefetch={false} href={url(state, index + 1)}>صفحهٔ بعد</Link>}
      </div>
    </section>
  );
}
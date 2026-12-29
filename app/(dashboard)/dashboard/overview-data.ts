import { recordedStoreUnitsExpression } from "@/lib/product-inventory";
import Order from "@/model/Order";
import Product from "@/model/Product";
import User from "@/model/User";
import Appointment from "@/model/Appointment";
import { resolveReportRange, bucketIndexForDate } from "@/lib/dashboard-date-range";

export const orderQueues = {
  pending: { paymentStatus: "paid", status: "pending" },
  processing: { paymentStatus: "paid", status: "processing" },
  refund: { paymentStatus: "pending_refund" },
};

export function recentOrders(filter = {}, skip = 0, limit = 5) {
  return Order.find(filter)
    .select("trackingCode invoiceNumber user createdAt finalPrice paymentStatus status items.productTitle items.variantTitle items.quantity")
    .sort({ createdAt: -1, _id: -1 })
    .skip(skip).limit(limit)
    .populate({ path: "user", model: User, select: "firstName lastName" })
    .lean().maxTimeMS(5000);
}

export type RecentOrder = Awaited<ReturnType<typeof recentOrders>>[number];

// The daily report can start at the current clock time. Use the calendar
// boundary of the final Tehran day for both hourly sales and today's counts.
function reportPeriods(now: Date) {
  const month = resolveReportRange({ range: "last30" }, now);
  const midnight = month.buckets[month.buckets.length - 1].startInclusive;
  return { month, today: resolveReportRange({ range: "today" }, midnight) };
}

type Totals = { amount: number; count: number; booked: number; estimated: number; invalid: number };
type BucketRow = Totals & { _id: Date };

function hourly(path: string) {
  // MongoDB 4.4 compatible. Keep Tehran's half-hour offset in the key.
  return { $toDate: { $dateToString: {
    date: path, format: "%Y-%m-%dT%H:00:00%z", timezone: "Asia/Tehran",
  } } };
}

function series(now: Date, rows: BucketRow[], { today, month }: ReturnType<typeof reportPeriods>) {
  function group(range: typeof month) {
    const points = range.buckets.filter(bucket => bucket.startInclusive <= now)
      .map(bucket => ({ label: bucket.label, amount: 0, count: 0, booked: 0, estimated: 0, invalid: 0 }));
    for (const row of rows) {
      const index = bucketIndexForDate(row._id, range.buckets);
      if (index < 0) continue;
      const point = points[index];
      point.amount += row.amount;
      point.count += row.count;
      point.booked += row.booked;
      point.estimated += row.estimated;
      point.invalid += row.invalid;
      if (!Number.isSafeInteger(point.amount)) point.invalid++;
    }
    return points;
  }
  return { hours: group(today), days: group(month) };
}

const validMoney = (field: string) => ({
  $and: [{ $isNumber: field }, { $gte: [field, 0] }],
});

async function sales(now: Date, periods = reportPeriods(now)) {
  const dates = { $gte: periods.month.startInclusive, $lte: now };
  const rows = await Order.aggregate<BucketRow>([
    { $match: { $or: [{ createdAt: dates }, { paymentVerifiedAt: dates }] } },
    { $project: {
      entries: [
        { at: "$createdAt", booked: 1, paid: false },
        { at: { $ifNull: ["$paymentVerifiedAt", "$createdAt"] }, booked: 0, paid: { $and: [
          { $eq: ["$paymentStatus", "paid"] },
          { $in: ["$status", ["pending", "processing", "shipped", "delivered"]] },
        ] } },
      ],
      finalPrice: 1, paymentVerifiedAt: 1,
    } },
    { $unwind: "$entries" },
    { $match: { "entries.at": dates } },
    { $group: {
      _id: hourly("$entries.at"),
      booked: { $sum: "$entries.booked" },
      estimated: { $sum: { $cond: [{ $and: ["$entries.paid", { $eq: [{ $ifNull: ["$paymentVerifiedAt", null] }, null] }] }, 1, 0] } },
      count: { $sum: { $cond: ["$entries.paid", 1, 0] } },
      amount: { $sum: { $cond: ["$entries.paid", "$finalPrice", 0] } },
      invalid: { $sum: { $cond: [{ $and: ["$entries.paid", { $not: [validMoney("$finalPrice")] }] }, 1, 0] } },
    } },
  ]).option({ maxTimeMS: 5000 });
  return series(now, rows, periods);
}

async function serviceTrends(now: Date, periods: ReturnType<typeof reportPeriods>) {
  const dates = { $gte: periods.month.startInclusive, $lte: now };
  const courier = { $eq: ["$fulfillment", "courier"] };
  const valid = { $and: [
    validMoney("$payment.amount"),
    { $or: [{ $not: [courier] }, { $and: [
      validMoney("$pricing.shippingFinalAmount"),
      { $lte: ["$pricing.shippingFinalAmount", "$payment.amount"] },
    ] }] },
  ] };
  const rows = await Appointment.aggregate<BucketRow & { courier: boolean }>([
    { $match: {
      status: { $nin: ["cancelled", "rejected"] },
      $or: [{ startsAt: dates }, { "courier.pickupDate": dates }, { "payment.paidAt": dates }],
    } },
    { $project: {
      entries: [
        { at: "$startsAt", courier: false, booked: 1, count: 0, amount: 0, invalid: 0 },
        { at: { $cond: [courier, "$courier.pickupDate", null] }, courier: true, booked: 1, count: 0, amount: 0, invalid: 0 },
        ...[false, true].map(isCourier => ({
          at: { $cond: [{ $and: [
            { $eq: ["$payment.status", "paid"] },
            ...(isCourier ? [courier] : []),
          ] }, "$payment.paidAt", null] },
          courier: isCourier, booked: 0, count: 1,
          amount: isCourier ? "$pricing.shippingFinalAmount" : "$payment.amount",
          invalid: { $cond: [isCourier ? valid : validMoney("$payment.amount"), 0, 1] },
        })),
      ],
    } },
    { $unwind: "$entries" },
    { $match: { "entries.at": dates } },
    { $group: {
      _id: { time: hourly("$entries.at"), courier: "$entries.courier" },
      booked: { $sum: "$entries.booked" }, count: { $sum: "$entries.count" },
      amount: { $sum: "$entries.amount" }, invalid: { $sum: "$entries.invalid" },
    } },
    { $project: { _id: "$_id.time", courier: "$_id.courier", estimated: { $literal: 0 }, booked: 1, count: 1, amount: 1, invalid: 1 } },
  ]).option({ maxTimeMS: 5000 });
  return {
    appointments: series(now, rows.filter(row => !row.courier), periods),
    courier: series(now, rows.filter(row => row.courier), periods),
  };
}

// Mirror getProductOnlineStock for aggregation without loading the catalogue.
const inventoryStages = [
  { $match: { deletedAt: null, status: { $in: ["draft", "published"] } } },
  { $project: {
    title: 1, status: 1,
    units: recordedStoreUnitsExpression(),
  } },
];

export const stockFilters = {
  empty: { status: "published", units: 0 },
  low: { status: "published", units: { $gt: 0, $lt: 2 } },
  draft: { status: "draft" },
};

export function inventoryList(key: keyof typeof stockFilters, skip: number) {
  return Product.aggregate<{ _id: unknown; title: string; units: number }>([
    ...inventoryStages, { $match: stockFilters[key] }, { $sort: { _id: -1 } },
    { $skip: skip }, { $limit: 11 },
  ]).option({ maxTimeMS: 5000 });
}

async function inventory() {
  type Counts = Record<keyof typeof stockFilters | "total", { count: number }[]>;
  const [counts] = await Product.aggregate<Counts>([
    ...inventoryStages,
    { $facet: {
      total: [{ $group: { _id: null, count: { $sum: "$units" } } }],
      draft: [{ $match: stockFilters.draft }, { $count: "count" }],
      empty: [{ $match: stockFilters.empty }, { $count: "count" }],
      low: [{ $match: stockFilters.low }, { $count: "count" }],
    } },
  ]).option({ maxTimeMS: 5000 });
  return {
    total: counts.total[0]?.count ?? 0,
    draft: counts.draft[0]?.count ?? 0,
    empty: counts.empty[0]?.count ?? 0,
    low: counts.low[0]?.count ?? 0,
  };
}

export async function available<T>(query: PromiseLike<T>) {
  try {
    return await query;
  } catch (error) {
    console.error("[overview]", error);
    return null;
  }
}

export async function overview(now: Date) {
  const periods = reportPeriods(now);
  const dates = { $gte: periods.today.startInclusive, $lte: now };
  const [trend, created, pending, processing, refund, appointments, products, orders, services] = await Promise.all([
    available(sales(now, periods)),
    available(Order.countDocuments({ createdAt: dates }).maxTimeMS(5000)),
    available(Order.countDocuments(orderQueues.pending).maxTimeMS(5000)),
    available(Order.countDocuments(orderQueues.processing).maxTimeMS(5000)),
    available(Order.countDocuments(orderQueues.refund).maxTimeMS(5000)),
    available(Appointment.countDocuments({ status: "pending" }).maxTimeMS(5000)),
    available(inventory()),
    available(recentOrders()),
    available(serviceTrends(now, periods)),
  ]);
  return { trend, created, pending, processing, refund, appointments, products, orders, services };
}

import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import { accountMutationIsSameOrigin } from "@/lib/account-email";
import dbConnect from "@/lib/mongodb";
import { moderateReview } from "@/lib/review-moderation";
import { approvedProductReviews, pendingProductReviews, deliveryCriteria, reviewKinds, reviewStatuses, reviewStatus } from "@/lib/review-status";
import Appointment from "@/model/Appointment";
import ServiceReview from "@/model/ServiceReview";
import DeliveryReview from "@/model/DeliveryReview";
import Comment from "@/model/Comment";
import User from "@/model/User";
import Product from "@/model/Product";
import Order from "@/model/Order";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers });
const kind = z.enum(reviewKinds);
const date = z.iso.date();
const filters = z.object({
  tab: kind.default("product"), status: z.enum(reviewStatuses).optional(),
  from: date.optional(), to: date.optional(), rating: z.coerce.number().int().min(1).max(5).optional(),
  kind: z.enum(["product", "game_install", "repair", "other"]).optional(),
  page: z.coerce.number().int().positive().max(10000).default(1),
  countOnly: z.literal("1").optional(),
});
const change = z.object({
  kind, id: z.string().regex(/^[a-f0-9]{24}$/i), status: z.enum(reviewStatuses),
  reason: z.string().trim().max(500).optional(), revision: z.iso.datetime().optional(),
}).strict();

async function adminId() {
  const user = (await getServerSession(authOptions))?.user;
  return user?.role === "superadmin" ? user.id : null;
}

function courierStats(status?: "approved") {
  const group = {
    _id: null, count: { $sum: 1 }, average: { $avg: "$rating" },
    satisfied: { $sum: { $cond: [{ $gte: ["$rating", 4] }, 1, 0] } },
    low: { $sum: { $cond: [{ $lte: ["$rating", 2] }, 1, 0] } },
    ...Object.fromEntries(Object.keys(deliveryCriteria).map((key) => [key, { $avg: `$criteria.${key}` }])),
  };
  return status ? [{ $match: { status } }, { $group: group }] : [{ $group: group }];
}

export async function GET(req: Request) {
  if (!await adminId()) return json({ error: "دسترسی غیرمجاز است." }, 403);
  const parsed = filters.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) return json({ error: "فیلتر نامعتبر است." }, 400);
  const { tab, status, from, to, rating, kind: orderKind, page, countOnly } = parsed.data;
  if (from && to && from > to) return json({ error: "بازهٔ تاریخ نامعتبر است." }, 400);
  await dbConnect();
  const counts = Promise.all([Comment.countDocuments(pendingProductReviews), DeliveryReview.countDocuments({ status: "pending" }), ServiceReview.countDocuments({ status: "pending" })])
    .then(([product, delivery, service]) => ({ product, delivery, service }));
  if (countOnly) return json({ pending: await counts });
  const range = {
    ...(from ? { $gte: new Date(`${from}T00:00:00+03:30`) } : {}),
    ...(to ? { $lte: new Date(`${to}T23:59:59.999+03:30`) } : {}),
  };
  const common = { ...(rating ? { rating } : {}), ...(from || to ? { createdAt: range } : {}) };
  const limit = 25;
  const skip = (page - 1) * limit;
  const sort = { createdAt: -1 as const, _id: -1 as const };
  const user = { path: "user", select: "username", model: User };
  if (tab === "product") {
    const statusFilter = status === "pending" ? pendingProductReviews : status === "approved" ? approvedProductReviews : status ? { status } : {};
    const filter = { ...common, ...statusFilter };
    const [rows, total, pending] = await Promise.all([
      Comment.find(filter).select("text rating verified status createdAt updatedAt user product order +rejectionReason +reviewedAt +reviewedBy")
        .populate(user).populate({ path: "product", model: Product, select: "title slug" })
        .populate({ path: "order", model: Order, select: "trackingCode invoiceNumber" })
        .sort(sort).skip(skip).limit(limit).lean(),
      Comment.countDocuments(filter), counts,
    ]);
    return json({ rows: rows.map((row) => ({ ...row, status: reviewStatus(row) })), total, limit, pending });
  }
  const filter = { ...common, ...(status ? { status } : {}), ...(orderKind ? { kind: orderKind } : {}) };
  if (tab === "service") {
    if (orderKind === "product") return json({ error: "نوع خدمت نامعتبر است." }, 400);
    const serviceFilter = { ...common, ...(status ? { status } : {}), ...(orderKind ? { kind: orderKind } : {}) };
    const [rows, total, pending] = await Promise.all([
      ServiceReview.find(serviceFilter).populate(user)
        .populate({ path: "appointment", model: Appointment, select: "trackingCode" })
        .sort(sort).skip(skip).limit(limit).lean(),
      ServiceReview.countDocuments(serviceFilter), counts,
    ]);
    return json({ rows, total, limit, pending });
  }
  const [rows, total, [stats], pending] = await Promise.all([
    DeliveryReview.find(filter).populate(user).sort(sort).skip(skip).limit(limit).lean(),
    DeliveryReview.countDocuments(filter),
    DeliveryReview.aggregate([{ $match: { ...(from || to ? { createdAt: range } : {}), ...(orderKind ? { kind: orderKind } : {}) } },
      { $facet: { official: courierStats("approved"), raw: courierStats() } }]),
    counts,
  ]);
  return json({ rows, total, limit, pending, stats: { official: stats?.official[0] ?? null, raw: stats?.raw[0] ?? null } });
}

export async function PATCH(req: Request) {
  const admin = await adminId();
  if (!admin || !accountMutationIsSameOrigin(req)) return json({ error: "دسترسی غیرمجاز است." }, 403);
  const parsed = change.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "درخواست بررسی نامعتبر است." }, 400);
  await dbConnect();
  const { kind: type, id, status, reason, revision } = parsed.data;
  const result = await moderateReview(type, id, admin, status, reason, revision);
  if (result === "missing") return json({ error: "نظر پیدا نشد." }, 404);
  if (result === "conflict") return json({ error: "نظر تغییر کرده است. فهرست را تازه‌سازی کنید." }, 409);
  return json({ success: true });
}

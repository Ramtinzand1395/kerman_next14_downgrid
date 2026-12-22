import { requireAdmin, fail, ok } from "@/lib/loyalty/api";
import { storeCustomerMobile, asciiDigits } from "@/lib/store-customer-mobile";
import BusinessSmsEvent from "@/model/BusinessSmsEvent";
import User from "@/model/User";
import { canResendSms, hasOriginalSmsPayload } from "@/lib/sms/business";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const params = new URL(req.url).searchParams;
  const page = Math.max(1, Math.min(10000, Math.floor(Number(params.get("page")) || 1)));
  const limit = 25;
  const filter: Record<string, unknown> = {};
  const mobile = params.get("mobile")?.trim();
  if (mobile) {
    const normalized = storeCustomerMobile(mobile);
    const digits = asciiDigits(mobile).replace(/[\s()-]/g, "");
    if (!normalized && !/^\d{3,11}$/.test(digits)) return fail("شماره موبایل معتبر نیست.", 422);
    filter.destination = normalized || new RegExp(`^${digits}`);
  }
  const eventType = params.get("type");
  if (eventType) filter.eventType = eventType.slice(0, 80);

  const from = params.get("from");
  const to = params.get("to");
  if (from || to) {
    const start = from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? new Date(`${from}T00:00:00+03:30`) : null;
    const end = to && /^\d{4}-\d{2}-\d{2}$/.test(to) ? new Date(`${to}T23:59:59.999+03:30`) : null;
    if ((from && (!start || !Number.isFinite(start.getTime()))) || (to && (!end || !Number.isFinite(end.getTime())))) {
      return fail("تاریخ معتبر نیست.", 422);
    }
    filter.createdAt = { ...(start && { $gte: start }), ...(end && { $lte: end }) };
  }
  const baseFilter = { ...filter };
  const stale = new Date(Date.now() - 300_000);
  const status = params.get("status");
  if (status === "unknown") filter.$or = [{ status }, { status: "sending", attemptedAt: { $lte: stale } }];
  else if (status === "pending") filter.$or = [{ status }, { status: "sending", attemptedAt: { $gt: stale } }];
  else if (status && ["sent", "delivered", "failed"].includes(status)) filter.status = status;

  const [rows, total, successful, failed, types] = await Promise.all([
    BusinessSmsEvent.find(filter).select("+destination +args").sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    BusinessSmsEvent.countDocuments(filter),
    BusinessSmsEvent.countDocuments({ ...baseFilter, status: { $in: ["sent", "delivered"] } }),
    BusinessSmsEvent.countDocuments({ ...baseFilter, status: "failed" }),
    BusinessSmsEvent.distinct("eventType"),
  ]);
  const recipients = await User.find({ mobile: { $in: [...new Set(rows.map(row => row.destination))] } })
    .select("mobile firstName lastName username +storeProfile").lean();
  const names = new Map(recipients.map(user => [user.mobile,
    [user.firstName || user.storeProfile?.name, user.lastName || user.storeProfile?.lastName].filter(Boolean).join(" ") ||
      (user.username !== "کاربر" ? user.username : "")]));
  const items = rows.map(row => ({
    id: String(row._id),
    mobile: row.destination,
    name: names.get(row.destination) || "",
    type: row.eventType,
    template: row.bodyId,
    entity: row.entityType,
    entityId: String(row.entityId),
    status: row.status === "sending" && row.attemptedAt <= stale ? "unknown" : row.status === "sending" ? "pending" : row.status,
    attempts: row.attempts,
    createdAt: row.createdAt,
    sentAt: row.sentAt,
    attemptedAt: row.attemptedAt,
    providerId: row.providerId,
    providerStatus: row.providerStatus,
    errorCode: row.errorCode,
    deliveredAt: row.deliveredAt,
    deliveryCheckedAt: row.deliveryCheckedAt,
    history: row.attemptHistory ?? [],
    hasOriginalPayload: hasOriginalSmsPayload(row),
    canRetry: canResendSms(row),
  }));
  return ok({ items, page, pages: Math.max(1, Math.ceil(total / limit)), total, successful, failed, types,
    deliveryAvailable: Boolean(process.env.MELIPAYAMAK_STATUS_URL?.trim()) });
}

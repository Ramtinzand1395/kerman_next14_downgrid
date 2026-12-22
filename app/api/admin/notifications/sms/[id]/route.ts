import mongoose from "mongoose";
import { requireAdmin, fail, ok, withRateLimit } from "@/lib/loyalty/api";
import { retryBusinessSms } from "@/lib/sms/business";
import BusinessSmsEvent from "@/model/BusinessSmsEvent";

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  if (!mongoose.isValidObjectId(params.id)) return fail("شناسه پیامک نامعتبر است.", 422);
  const body = await req.json().catch(() => null);
  if (body?.action !== "retry" || body.confirm !== true || !Number.isSafeInteger(body.attempts) || body.attempts < 0 || body.attempts === Number.MAX_SAFE_INTEGER) {
    return fail("درخواست ارسال مجدد معتبر نیست.", 422);
  }
  const limited = withRateLimit(`sms-retry:${auth.userId}`, { limit: 10, windowMs: 60_000 });
  if (limited) return limited;
  const result = await retryBusinessSms(params.id, body.attempts, auth.userId);
  if (!result) return fail("پیام در حال ارسال است، اطلاعات اولیه آن قابل استفاده نیست یا وضعیت پیام تغییر کرده است. گزارش را به‌روزرسانی کنید.", 409);
  return ok(result);
}

export async function PATCH(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  if (!mongoose.isValidObjectId(params.id)) return fail("شناسه پیامک نامعتبر است.", 422);
  const url = process.env.MELIPAYAMAK_STATUS_URL?.trim();
  if (!url) return fail("استعلام تحویل برای سرویس فعلی پیکربندی نشده است.", 503);
  const limited = withRateLimit(`sms-delivery:${auth.userId}`, { limit: 20, windowMs: 60_000 });
  if (limited) return limited;
  const row = await BusinessSmsEvent.findOne({
    _id: params.id, providerId: { $type: "string" }, status: { $in: ["sent", "unknown"] },
  }).lean();
  if (!row?.providerId) return fail("شناسه معتبر سرویس برای استعلام موجود نیست.", 409);
  try {
    const response = await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recIds: [row.providerId] }),
      signal: AbortSignal.timeout(8000), cache: "no-store",
    });
    if (!response.ok) return fail("استعلام وضعیت انجام نشد.", 502);
    const data = await response.json();
    const code = data?.resultsAsCode?.[0];
    if (!Number.isInteger(code)) return fail("پاسخ وضعیت سرویس نامعتبر است.", 502);
    const checkedAt = new Date();
    const delivered = code === 1;
    const rejected = [2, 3, 16, 35, 300, 500].includes(code);
    const update = {
      deliveryCheckedAt: checkedAt,
      ...(delivered ? { status: "delivered", deliveredAt: checkedAt, retryable: false, errorCode: null }
        : rejected ? { status: "failed", failedAt: checkedAt, retryable: row.eventType !== "OTP" && row.bodyId !== 401950,
          errorCode: `DELIVERY_${code}` } : {}),
    };
    const saved = await BusinessSmsEvent.findOneAndUpdate({
      _id: row._id, providerId: row.providerId, status: row.status, attempts: row.attempts,
    }, { $set: update }, { returnDocument: "after" });
    if (!saved) return fail("وضعیت پیامک تغییر کرده است. دوباره تلاش کنید.", 409);
    return ok({ status: saved.status });
  } catch {
    return fail("ارتباط با سرویس استعلام انجام نشد.", 502);
  }
}

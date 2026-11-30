import { NextResponse } from "next/server";
import { z } from "zod";
import { accountMutationIsSameOrigin } from "@/lib/account-email";
import { fail, ok, requireAdmin } from "@/lib/loyalty/api";
import { runCatalogTransaction } from "@/lib/pos/catalog-outbox";
import HybridCheckout from "@/model/HybridCheckout";
import TempPayment from "@/model/TempPayment";
import WalletLog from "@/model/Loyalty Club/WalletLog";

const refundSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{24}$/i),
  amount: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  reference: z.string().trim().min(3).max(100).regex(/^[a-z0-9_-]+$/i).transform((value) => value.toUpperCase()),
}).strict();

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const items = await HybridCheckout.find({ status: "refund_required" })
    .sort({ gatewayVerifiedAt: 1 }).limit(50)
    .select("_id authority gatewayAmount paymentRefId gatewayVerifiedAt releaseReason").lean();
  return NextResponse.json({ items }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function PUT(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  if (!accountMutationIsSameOrigin(req)) return fail("درخواست نامعتبر است.", 403);
  const parsed = refundSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail("اطلاعات بازپرداخت را بررسی کنید.", 400);
  const { id, amount, reference } = parsed.data;
  try {
    const result = await runCatalogTransaction(async (session) => {
      const attempt = await HybridCheckout.findById(id).session(session);
      if (!attempt || attempt.gatewayAmount !== amount || !attempt.authority || !attempt.gatewayVerifiedAt) return false;
      if (attempt.status === "refunded") return attempt.refundReference === reference;
      if (attempt.status !== "refund_required") return false;
      attempt.status = "refunded";
      attempt.refundReference = reference;
      attempt.refundRecordedAt = new Date();
      await attempt.save({ session });
      await HybridCheckout.updateOne({ _id: id }, { $set: { refundRecordedBy: auth.userId } }, { session });
      await TempPayment.updateOne({ authority: attempt.authority, hybridAttempt: id }, { $set: { status: "failed" } }, { session });
      await WalletLog.create([{
        wallet: attempt.wallet, user: attempt.user, action: "record_external_checkout_refund", success: true,
        amount, performedBy: auth.userId, context: { reservationId: id, reference, authority: attempt.authority },
      }], { session });
      return true;
    });
    return result ? ok({ recorded: true }) : fail("مبلغ یا وضعیت بازپرداخت با پرداخت ثبت‌شده مطابقت ندارد.", 409);
  } catch (error) {
    if ((error as { code?: number })?.code === 11000) return fail("این شماره مرجع قبلاً ثبت شده است.", 409);
    return fail("ثبت بازپرداخت انجام نشد. دوباره تلاش کنید.", 503);
  }
}

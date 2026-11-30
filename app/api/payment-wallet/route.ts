import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { z } from "zod";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import { accountMutationIsSameOrigin } from "@/lib/account-email";
import { CheckoutPricingError } from "@/lib/checkout-pricing";
import { HybridCheckoutError, startWalletOnlyCheckout } from "@/lib/hybrid-checkout";
import dbConnect from "@/lib/mongodb";
import { InvalidShippingDestinationError, ShippingMethodUnavailableError } from "@/lib/shipping";
import Order from "@/model/Order";
import { checkoutPayloadSchema } from "@/validations/checkout-payment";

const schema = checkoutPayloadSchema.extend({ expectedTotalToman: z.number().int().min(0) }).strict();
const fail = (status: number, code: string, error: string) => NextResponse.json({ success: false, code, error }, { status });

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  const userId = session?.user?.id;
  if (!userId) return fail(401, "AUTH_REQUIRED", "ابتدا وارد حساب کاربری شوید.");
  if (!accountMutationIsSameOrigin(req)) return fail(403, "INVALID_ORIGIN", "درخواست نامعتبر است.");
  const key = req.headers.get("Idempotency-Key")?.trim();
  if (!key || !/^[a-zA-Z0-9_-]{16,128}$/.test(key)) {
    return fail(400, "IDEMPOTENCY_KEY_REQUIRED", "برای پرداخت دوباره صفحه را بارگذاری کنید.");
  }
  try {
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(400, "INVALID_INPUT", "اطلاعات پرداخت معتبر نیست.");
    await dbConnect();
    const previous = await Order.findOne({ user: userId, clientRequestKey: key }).select("_id paymentStatus").lean();
    if (previous) {
      if (previous.paymentStatus === "paid") return NextResponse.json({ success: true, orderId: String(previous._id), reused: true });
      return fail(409, "LEGACY_PAYMENT_REVIEW", "وضعیت درخواست قبلی پرداخت باید بررسی شود.");
    }
    const { expectedTotalToman, shippingMethod, ...payload } = parsed.data;
    const receipt = await startWalletOnlyCheckout(userId, key, expectedTotalToman, {
      ...payload, shippingMethod: shippingMethod ?? undefined,
    });
    return NextResponse.json({ success: true, ...receipt }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof HybridCheckoutError) return fail(error.status, error.code, error.message);
    if (error instanceof CheckoutPricingError || error instanceof InvalidShippingDestinationError
      || error instanceof ShippingMethodUnavailableError) return fail(400, "CHECKOUT_INVALID", error.message);
    if (error instanceof Error && ["INSUFFICIENT_STOCK", "VARIANT_REQUIRED", "INVALID_VARIANT", "INACTIVE_VARIANT"].includes(error.message)) {
      return fail(409, "CHECKOUT_INVALID", "موجودی یا مدل انتخابی محصولات را بررسی کنید.");
    }
    console.error("[payment-wallet] checkout will be retried", error instanceof Error ? error.name : "unknown");
    return fail(503, "CHECKOUT_PENDING", "پرداخت تکمیل نشد. همین درخواست را دوباره بررسی کنید.");
  }
}

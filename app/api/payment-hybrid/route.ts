import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { z } from "zod";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import { accountMutationIsSameOrigin } from "@/lib/account-email";
import dbConnect from "@/lib/mongodb";
import { CheckoutPricingError } from "@/lib/checkout-pricing";
import { HybridCheckoutError, quoteHybridCheckout, releaseExpiredHybridCheckouts, startHybridCheckout } from "@/lib/hybrid-checkout";
import { InvalidShippingDestinationError, ShippingMethodUnavailableError } from "@/lib/shipping";

const id = z.string().regex(/^[0-9a-f]{24}$/i);
const payload = z.object({
  addressId: id.optional(),
  shippingMethod: z.enum(["kerman_local", "national_collect", "tipax", "post_pishtaz"]).nullish(),
  couponCode: z.string().max(64).optional(),
  items: z.array(z.object({
    productId: id, variantId: id.optional(), quantity: z.number().int().min(1).max(999),
  }).strict()).min(1).max(100),
  analytics: z.unknown().optional(),
}).strict();

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("quote"), useWallet: z.boolean().default(true), payload }).strict(),
  z.object({ action: z.literal("start"), useWallet: z.boolean().default(true), payload, requestId: z.uuid(), confirmation: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
]);

const errorResponse = (error: string, status: number, code: string) =>
  NextResponse.json({ success: false, error, code }, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: Request) {
  if (!accountMutationIsSameOrigin(req)) return errorResponse("درخواست نامعتبر است.", 403, "INVALID_ORIGIN");
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) return errorResponse("ابتدا وارد حساب کاربری شوید.", 401, "AUTH_REQUIRED");
    const raw = await req.text();
    if (raw.length > 24_000) return errorResponse("درخواست بیش از حد بزرگ است.", 413, "INVALID_INPUT");
    const body = bodySchema.safeParse(JSON.parse(raw));
    if (!body.success) return errorResponse("درخواست پرداخت معتبر نیست.", 400, "INVALID_INPUT");
    const userId = session.user.id;
    const checkout = { ...body.data.payload, shippingMethod: body.data.payload.shippingMethod ?? undefined };
    if (process.env.HYBRID_CHECKOUT_ENABLED !== "true" && body.data.action === "quote") {
      return errorResponse("پرداخت ترکیبی موقتاً در دسترس نیست.", 503, "HYBRID_DISABLED");
    }
    await dbConnect();
    if (body.data.action === "quote") {
      await releaseExpiredHybridCheckouts(userId);
      const { quote } = await quoteHybridCheckout(userId, checkout, undefined, body.data.useWallet);
      return NextResponse.json({ success: true, quote }, { headers: { "Cache-Control": "no-store" } });
    }
    const result = await startHybridCheckout(userId, body.data.requestId, body.data.confirmation, checkout, body.data.useWallet);
    return NextResponse.json({ success: true, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof HybridCheckoutError) return errorResponse(error.message, error.status, error.code);
    if (error instanceof CheckoutPricingError || error instanceof InvalidShippingDestinationError
      || error instanceof ShippingMethodUnavailableError) return errorResponse(error.message, 400, "CHECKOUT_INVALID");
    if (error instanceof SyntaxError) return errorResponse("درخواست پرداخت معتبر نیست.", 400, "INVALID_INPUT");
    if (error instanceof Error && ["INSUFFICIENT_STOCK", "VARIANT_REQUIRED", "INVALID_VARIANT", "INACTIVE_VARIANT"].includes(error.message)) {
      return errorResponse("موجودی یا مدل انتخابی محصولات را بررسی کنید.", 409, "CHECKOUT_INVALID");
    }
    console.error("[hybrid-checkout] initiation failed", error instanceof Error ? error.name : "unknown");
    return errorResponse("پرداخت تکمیل نشد. وضعیت همین درخواست را دوباره بررسی کنید.", 503, "CHECKOUT_PENDING");
  }
}

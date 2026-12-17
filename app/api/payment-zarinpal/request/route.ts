import { randomUUID, createHash } from "node:crypto";
import { findCheckoutAttemptForRequest, HybridCheckoutError, quoteHybridCheckout, startHybridCheckout } from "@/lib/hybrid-checkout";
import { accountMutationIsSameOrigin } from "@/lib/account-email";
import dbConnect from "@/lib/mongodb";
import { parseAnalyticsSession } from "@/lib/analytics/ecommerce";
import { summarizeOrderMoney } from "@/lib/orderSummary";
import { callWalletGateway, checkoutGatewayMinimum, WALLET_AUTHORITY } from "@/lib/loyalty/wallet-zarinpal";
import Order from "@/model/Order";
import TempPayment from "@/model/TempPayment";
import { historicalPaymentReview } from "@/lib/historical-payment-review.mjs";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { getSiteUrl } from "@/lib/baseUrl";
import { CheckoutPricingError, priceCheckout, type CheckoutPayload } from "@/lib/checkout-pricing";
import { InvalidShippingDestinationError, ShippingMethodUnavailableError } from "@/lib/shipping";

const PENDING_PAYMENT_TTL_MS = 15 * 60 * 1000;
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session) {
    return NextResponse.json(
      {
        success: false,
        code: "AUTH_REQUIRED",
        error: "نشست کاربری شما منقضی شده است؛ لطفاً دوباره وارد شوید.",
      },
      {
        status: 401,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }

  if (!accountMutationIsSameOrigin(req)) {
    return NextResponse.json({ success: false, error: "درخواست نامعتبر است." }, { status: 403 });
  }
  try {
    await dbConnect();
    const review = historicalPaymentReview();

    const payload: CheckoutPayload & { expectedTotalToman?: number } = await req.json();
    const idempotencyKey = req.headers.get("Idempotency-Key")?.trim() || null;
    const requestId = idempotencyKey
      ? createHash("sha256").update("gateway-spin:" + idempotencyKey).digest("hex").slice(0, 32)
      : randomUUID();
    if (idempotencyKey) {
      const existing = await findCheckoutAttemptForRequest(session.user.id, requestId);
      if (existing?.snapshot.spinShippingRewardId) {
        if (payload.expectedTotalToman !== undefined && payload.expectedTotalToman !== existing.snapshot.finalPrice) {
          return NextResponse.json({ success: false, error: "مبلغ درخواست با پرداخت موجود مطابقت ندارد." }, { status: 409 });
        }
        const result = await startHybridCheckout(session.user.id, requestId, existing.confirmation, payload, false);
        return NextResponse.json({ success: true, ...result });
      }
      await TempPayment.init();
      const stored = await TempPayment.findOne({ userId: session.user.id, idempotencyKey,
        purpose: { $nin: ["hybrid_checkout", "wallet_charge"] } }).lean();
      if (stored) {
        if (payload.expectedTotalToman !== undefined && payload.expectedTotalToman !== stored.finalPrice) {
          return NextResponse.json({ success: false, error: "مبلغ درخواست با پرداخت موجود مطابقت ندارد." }, { status: 409 });
        }
        if (!review?.tempPaymentIds.includes(String(stored._id)) && stored.status === "initiated" && stored.expiresAt > new Date()) {
          return NextResponse.json({ success: true, authority: stored.authority,
            url: "https://payment.zarinpal.com/pg/StartPay/" + stored.authority, reused: true });
        }
        const paid = await Order.findOne({ paymentAuthority: stored.authority, user: session.user.id, paymentStatus: "paid" }).select("_id").lean();
        if (paid) return NextResponse.json({ success: true, orderId: String(paid._id), reused: true });
        return NextResponse.json({ success: false, error: "وضعیت پرداخت قبلی را بررسی کنید." }, { status: 409 });
      }
    }
    const { couponItems: _couponItems, ...snapshot } = await priceCheckout(session.user.id, payload);
    const { finalPrice } = snapshot;
    if (payload.expectedTotalToman !== undefined && payload.expectedTotalToman !== finalPrice) {
      return NextResponse.json({ success: false, code: "QUOTE_CHANGED", summary: summarizeOrderMoney(snapshot),
        error: "مبلغ سفارش تغییر کرده است. مبلغ جدید را بررسی و تأیید کنید." }, { status: 409 });
    }
    if (snapshot.spinShippingRewardId) {
      const user = session.user.id;
      const { quote } = await quoteHybridCheckout(user, payload, undefined, false);
      if (quote.summary.payable !== finalPrice || !quote.spinShipping) {
        return NextResponse.json({ success: false, code: "QUOTE_CHANGED", summary: quote.summary,
          error: "وضعیت جایزه ارسال تغییر کرده است. مبلغ جدید را تأیید کنید." }, { status: 409 });
      }
      const result = await startHybridCheckout(user, requestId, quote.confirmation, payload, false);
      return NextResponse.json({ success: true, ...result });
    }
    const merchant_id = process.env.ZARINPAL_MERCHANT_ID?.trim();
    if (!merchant_id) {
      return NextResponse.json(
        { success: false, error: "Merchant ID تنظیم نشده است" },
        { status: 500 },
      );
    }

    const callback_url = `${getSiteUrl()}/api/payment-zarinpal/verify`;
    const amount = finalPrice * 10;

    if (!Number.isSafeInteger(amount) || finalPrice < checkoutGatewayMinimum()) {
      return NextResponse.json(
        { success: false, error: "مبلغ پرداخت نامعتبر است" },
        { status: 400 },
      );
    }
    const result = await callWalletGateway("request", {
      merchant_id, amount, currency: "IRR", callback_url, description: "پرداخت سفارش",
    }).catch(() => null);
    const authority = result?.data?.authority;
    if (!result?.ok || result.code !== 100 || result.data?.code !== 100 || !authority || !WALLET_AUTHORITY.test(authority)) {
      return NextResponse.json({ success: false, error: "پاسخ درگاه پرداخت معتبر نیست. دوباره تلاش کنید." }, { status: 502 });
    }

    try {
      await TempPayment.create({
        authority, idempotencyKey, status: "initiated", failedAt: null,
        expiresAt: new Date(Date.now() + PENDING_PAYMENT_TTL_MS),
        userId: session.user.id, ...snapshot, gatewayAmount: amount,
        analyticsSession: parseAnalyticsSession(payload.analytics),
      });
    } catch (error) {
      if (idempotencyKey && (error as { code?: number })?.code === 11000) {
        const winner = await TempPayment.findOne({ userId: session.user.id, idempotencyKey, status: "initiated",
          finalPrice, purpose: { $nin: ["hybrid_checkout", "wallet_charge"] } }).lean();
        if (winner?.authority && !review?.tempPaymentIds.includes(String(winner._id))) return NextResponse.json({
          success: true, authority: winner.authority, url: "https://payment.zarinpal.com/pg/StartPay/" + winner.authority, reused: true,
        });
      }
      throw error;
    }

    console.info(
      JSON.stringify({
        event: "payment.request.created",
        authority,
        userId: session.user.id,
      }),
    );

    return NextResponse.json({
      success: true,
      authority,
      url: `https://payment.zarinpal.com/pg/StartPay/${authority}`,
    });
  } catch (error) {
    if (error instanceof HybridCheckoutError) {
      return NextResponse.json({ success: false, code: error.code, error: error.message }, { status: error.status });
    }
    if (
      error instanceof CheckoutPricingError ||
      error instanceof InvalidShippingDestinationError ||
      error instanceof ShippingMethodUnavailableError
    ) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: 400 },
      );
    }

    if (error instanceof Error && error.message === "INSUFFICIENT_STOCK") {
      return NextResponse.json(
        { success: false, error: "موجودی برخی محصولات کافی نیست." },
        { status: 409 },
      );
    }

    if (error instanceof Error && error.message === "VARIANT_REQUIRED") {
      return NextResponse.json(
        { success: false, error: "انتخاب مدل برای محصول چندمدلی الزامی است." },
        { status: 400 },
      );
    }

    if (error instanceof Error && error.message === "INACTIVE_VARIANT") {
      return NextResponse.json(
        { success: false, error: "مدل انتخابی غیرفعال شده است." },
        { status: 400 },
      );
    }

    if (error instanceof Error && error.message === "INVALID_VARIANT") {
      return NextResponse.json(
        { success: false, error: "مدل انتخابی برای محصول معتبر نیست." },
        { status: 400 },
      );
    }

    const message =
      error instanceof Error
        ? error.message
        : "درخواست پرداخت ساخته نشد؛ دوباره تلاش کنید.";
    return NextResponse.json(
      { success: false, error: message },
      { status: 500 },
    );
  }
}

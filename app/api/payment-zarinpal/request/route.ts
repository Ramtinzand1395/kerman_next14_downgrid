import dbConnect from "@/lib/mongodb";
import { parseAnalyticsSession } from "@/lib/analytics/ecommerce";
import { summarizeOrderMoney } from "@/lib/orderSummary";
import { checkoutGatewayMinimum } from "@/lib/loyalty/wallet-zarinpal";
import TempPayment from "@/model/TempPayment";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { getSiteUrl } from "@/lib/baseUrl";
import { CheckoutPricingError, priceCheckout, type CheckoutPayload } from "@/lib/checkout-pricing";
import { InvalidShippingDestinationError, ShippingMethodUnavailableError } from "@/lib/shipping";

type ZarinpalResponse = {
  data?: {
    code?: number;
    authority?: string;
    message?: string;
  };
  errors?: {
    code?: number;
    message?: string;
  };
};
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

  try {
    await dbConnect();

    const payload: CheckoutPayload & { expectedTotalToman?: number } = await req.json();
    const idempotencyKey = req.headers.get("Idempotency-Key")?.trim() || null;
    const { couponItems: _couponItems, ...snapshot } = await priceCheckout(session.user.id, payload);
    const { finalPrice } = snapshot;
    if (payload.expectedTotalToman !== undefined && payload.expectedTotalToman !== finalPrice) {
      return NextResponse.json({ success: false, code: "QUOTE_CHANGED", summary: summarizeOrderMoney(snapshot),
        error: "مبلغ سفارش تغییر کرده است. مبلغ جدید را بررسی و تأیید کنید." }, { status: 409 });
    }
    const merchant_id = process.env.ZARINPAL_MERCHANT_ID?.trim();
    if (!merchant_id) {
      return NextResponse.json(
        { success: false, error: "Merchant ID تنظیم نشده است" },
        { status: 500 },
      );
    }

    if (idempotencyKey) {
      const existingPayment = await TempPayment.findOne({
        userId: session.user.id,
        idempotencyKey,
        purpose: { $nin: ["hybrid_checkout", "wallet_charge"] },
      }).lean();

      if (
        existingPayment &&
        existingPayment.authority &&
        existingPayment.status === "initiated" &&
        existingPayment.finalPrice === finalPrice
      ) {
        return NextResponse.json({
          success: true,
          authority: existingPayment.authority,
          url: `https://payment.zarinpal.com/pg/StartPay/${existingPayment.authority}`,
          reused: true,
        });
      }
    }

    const callback_url = `${getSiteUrl()}/api/payment-zarinpal/verify`;
    const amount = finalPrice * 10;

    if (!Number.isSafeInteger(amount) || finalPrice < checkoutGatewayMinimum()) {
      return NextResponse.json(
        { success: false, error: "مبلغ پرداخت نامعتبر است" },
        { status: 400 },
      );
    }
    const zarinResponse = await fetch(
      "https://payment.zarinpal.com/pg/v4/payment/request.json",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          merchant_id,
          amount,
          description: "پرداخت سفارش",
          callback_url,
        }),
        cache: "no-store",
      },
    );

    const result = (await zarinResponse.json()) as ZarinpalResponse;
    if (!zarinResponse.ok) {
      return NextResponse.json(
        {
          success: false,
          error:
            result?.errors?.message ||
            "اتصال به زرین‌پال برقرار نشد؛ دوباره تلاش کنید.",
        },
        { status: 502 },
      );
    }

    if (result.data?.code !== 100 || !result.data.authority) {
      return NextResponse.json(
        {
          success: false,
          error:
            result?.errors?.message ||
            result?.data?.message ||
            "درخواست پرداخت ساخته نشد؛ دوباره تلاش کنید.",
        },
        { status: 500 },
      );
    }

    const authority = result.data.authority;

    await TempPayment.findOneAndUpdate(
      { authority, purpose: { $nin: ["hybrid_checkout", "wallet_charge"] } },
      {
        authority,
        idempotencyKey,
        status: "initiated",
        failedAt: null,
        expiresAt: new Date(Date.now() + PENDING_PAYMENT_TTL_MS),
        userId: session.user.id,
        ...snapshot,
        gatewayAmount: amount,
        analyticsSession: parseAnalyticsSession(payload.analytics),
      },
      { upsert: true, setDefaultsOnInsert: true },
    );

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

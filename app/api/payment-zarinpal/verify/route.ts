import { callWalletGateway } from "@/lib/loyalty/wallet-zarinpal";

import { snapshotOrderPurchasePrices } from "@/lib/order-purchase-prices";
import dbConnect from "@/lib/mongodb";
import Order from "@/model/Order";
import Product from "@/model/Product";
import TempPayment from "@/model/TempPayment";
import { historicalPaymentReview } from "@/lib/historical-payment-review.mjs";
import User from "@/model/User";
import { verifyHybridCheckout } from "@/lib/hybrid-checkout";
import { verifyWalletCharge } from "@/lib/loyalty/wallet-charge-callback";
import { profileRoute } from "@/lib/profileRoutes";
import { onSuccessfulPurchase } from "@/lib/loyalty/purchase.hooks";
import { applyCoupon } from "@/lib/loyalty/coupon.service";
import { NextRequest, NextResponse } from "next/server";
import { getSiteUrl } from "@/lib/baseUrl";
import { notifyInventoryFailure, notifyLowInventory, notifyOrderPaid, notifyPaymentFailed } from "@/lib/notifications/events";
import { smsProductOrderPaid } from "@/lib/sms/order-patterns";
import mongoose from "mongoose";
import { adjustProductInventoriesWithCatalogChange } from "@/lib/pos/catalog-outbox";
import { tracksStoreStock } from "@/lib/product-inventory";
import {
  buildOrderIdentifiers,
  ensurePaidOrderIdentifiers,
} from "@/lib/orderIdentifiers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

type ZarinpalVerifyResponse = {
  data?: {
    code?: number;
    ref_id?: number;
    card_pan?: string;
    fee_type?: string;
    fee?: number;
  };
};

const PAYMENT_PROCESSING_TTL_MS = 15 * 60 * 1000;

async function retryLoyaltyForPaidOrder(orderId: string) {
  try {
    await onSuccessfulPurchase({ orderId });
  } catch (error) {
    console.error(
      `[loyalty] zarinpal retry failed orderId=${orderId}`,
      error,
    );
  }
}

function withPaymentQuery(
  baseUrl: string,
  path: string,
  params: Record<string, string | number | undefined | null>,
) {
  const url = new URL(`${baseUrl}${path}`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

export async function GET(req: NextRequest) {
  const baseUrl = getSiteUrl();
  const { searchParams } = new URL(req.url);

  const authority =
    searchParams.get("Authority") ?? searchParams.get("authority") ?? "";
  const status = searchParams.get("Status") ?? searchParams.get("status") ?? "";
  const retried = searchParams.get("retried") ?? "";

  const failedUrl = withPaymentQuery(baseUrl, "/payment-failed", {
    authority,
    status,
    retried: retried === "1" ? "1" : undefined,
  });

  const pendingUrl = withPaymentQuery(baseUrl, "/payment-pending", {
    authority,
  });

  try {
    await dbConnect();
    const review = historicalPaymentReview();
    if (authority && review?.tempPaymentIds.length && await TempPayment.exists({
      authority, _id: { $in: review.tempPaymentIds },
    })) return NextResponse.redirect(withPaymentQuery(baseUrl, "/payment-pending", { authority, review: "historical" }));
    const hybrid = authority ? await verifyHybridCheckout(authority, status) : null;
    if (hybrid) {
      if (hybrid.appointmentId) {
        return NextResponse.redirect(new URL(profileRoute("services", {
          servicePayment: hybrid.status === "completed" ? "paid" : hybrid.status === "released" ? "failed" : "pending",
        }) + "#appointment-" + hybrid.appointmentId, baseUrl));
      }
      const path = hybrid.status === "completed" ? "/payment-success"
        : hybrid.status === "released" ? "/payment-failed" : "/payment-pending";
      return NextResponse.redirect(withPaymentQuery(baseUrl, path, {
        authority, hybrid: hybrid.status || "pending",
        orderId: path === "/payment-success" ? String(hybrid.id) : undefined,
      }));
    }
    const walletCharge = authority ? await verifyWalletCharge(authority, status) : null;
    if (walletCharge) {
      return NextResponse.redirect(new URL(profileRoute("wallet", {
        charge: walletCharge,
        authority: walletCharge === "pending" ? authority : undefined,
      }), baseUrl));
    }
    if (!authority || (status !== "OK" && status !== "NOK")) return NextResponse.redirect(failedUrl);

    const merchant_id = process.env.ZARINPAL_MERCHANT_ID?.trim();
    if (!merchant_id) return NextResponse.redirect(failedUrl);

    const alreadyPaidOrder = await Order.findOne({
      paymentAuthority: authority,
      paymentStatus: { $in: ["paid", "pending_refund"] },
    }).lean();

    if (alreadyPaidOrder) {
      if (alreadyPaidOrder.paymentStatus === "paid") {
        await ensurePaidOrderIdentifiers(alreadyPaidOrder._id);
        await retryLoyaltyForPaidOrder(alreadyPaidOrder._id.toString());
      }
      const successPath =
        alreadyPaidOrder.paymentStatus === "pending_refund"
          ? "/payment-pending"
          : "/payment-success";

      const successUrl = withPaymentQuery(baseUrl, successPath, {
        orderId: alreadyPaidOrder._id?.toString(),
        authority,
        refId: alreadyPaidOrder.paymentRefId,
      });

      return NextResponse.redirect(successUrl);
    }

    const temp = await TempPayment.findOne({ authority, purpose: { $nin: ["wallet_charge", "hybrid_checkout", "appointment_checkout"] } }).lean();
    if (!temp) return NextResponse.redirect(failedUrl);

    if (!Number.isSafeInteger(temp.finalPrice) || temp.finalPrice <= 0
      || !Number.isSafeInteger(temp.gatewayAmount) || temp.gatewayAmount !== temp.finalPrice * 10) {
      return NextResponse.redirect(pendingUrl);
    }
    const gateway = await callWalletGateway("verify", {
      merchant_id, amount: temp.gatewayAmount, authority,
    }).catch(() => null);
    const code = gateway?.data?.code;
    if (!gateway?.ok || gateway.code !== code || (code !== 100 && code !== 101)
      || (gateway.data?.amount !== undefined && gateway.data.amount !== temp.gatewayAmount)) {
      if (gateway?.code === -51 && gateway.status < 500) {
        await TempPayment.updateOne({ authority, status: "initiated", purpose: { $nin: ["wallet_charge", "hybrid_checkout", "appointment_checkout"] } },
          { $set: { status: "failed", failedAt: null } });
        await notifyPaymentFailed({ userId: temp.userId, paymentId: authority }).catch(() => undefined);
        return NextResponse.redirect(failedUrl);
      }
      return NextResponse.redirect(pendingUrl);
    }
    const result = gateway as ZarinpalVerifyResponse;
    if (temp.status === "failed" || temp.status === "refund_required") {
      await TempPayment.updateOne({ _id: temp._id, status: { $in: ["failed", "refund_required"] } },
        { $set: { status: "refund_required", failedAt: null } });
      return NextResponse.redirect(pendingUrl);
    }

    const duplicateOrder = await Order.findOne({
      paymentAuthority: authority,
      paymentStatus: { $in: ["paid", "pending_refund"] },
    }).lean();

    if (duplicateOrder) {
      if (duplicateOrder.paymentStatus === "paid") {
        await ensurePaidOrderIdentifiers(duplicateOrder._id);
        await retryLoyaltyForPaidOrder(duplicateOrder._id.toString());
      }
      const successPath =
        duplicateOrder.paymentStatus === "pending_refund"
          ? "/payment-pending"
          : "/payment-success";

      const duplicateUrl = withPaymentQuery(baseUrl, successPath, {
        orderId: duplicateOrder._id.toString(),
        authority,
        refId: duplicateOrder.paymentRefId,
      });

      return NextResponse.redirect(duplicateUrl);
    }

    // Claim the payment before performing any side effects. Only one callback
    // can atomically change initiated -> paid_pending, so concurrent callbacks
    // cannot decrement inventory or create the order a second time.
    const claimedTemp = await TempPayment.findOneAndUpdate(
      { authority, status: { $in: ["initiated", "paid_pending"] }, purpose: { $nin: ["wallet_charge", "hybrid_checkout", "appointment_checkout"] } },
      {
        $set: {
          status: "paid_pending",
          failedAt: null,
          expiresAt: new Date(Date.now() + PAYMENT_PROCESSING_TTL_MS),
        },
      },
      { returnDocument: "after" },
    ).lean();

    if (!claimedTemp) {
      // The winning callback may have completed between the earlier duplicate
      // check and this failed claim.
      const completedOrder = await Order.findOne({
        paymentAuthority: authority,
        paymentStatus: { $in: ["paid", "pending_refund"] },
      }).lean();

      if (completedOrder) {
        if (completedOrder.paymentStatus === "paid") {
          await ensurePaidOrderIdentifiers(completedOrder._id);
          await retryLoyaltyForPaidOrder(completedOrder._id.toString());
        }
        const completedPath =
          completedOrder.paymentStatus === "pending_refund"
            ? "/payment-pending"
            : "/payment-success";
        const completedUrl = withPaymentQuery(baseUrl, completedPath, {
          orderId: completedOrder._id.toString(),
          authority,
          refId: completedOrder.paymentRefId,
        });
        return NextResponse.redirect(completedUrl);
      }

      return NextResponse.redirect(pendingUrl);
    }

    const inventoryByIdentity = new Map<
      string,
      { product: string; variantId?: string; quantity: number }
    >();
    for (const item of temp.items as Array<{
      product: string;
      variantId?: string;
      quantity: number;
    }>) {
      const product = String(item.product);
      const variantId = item.variantId ? String(item.variantId) : undefined;
      const key = `${product}:${variantId ?? "single"}`;
      const previous = inventoryByIdentity.get(key);
      inventoryByIdentity.set(key, {
        product,
        variantId,
        quantity: (previous?.quantity ?? 0) + Number(item.quantity),
      });
    }
    const inventoryItems = [...inventoryByIdentity.values()];

    const newOrderId = new mongoose.Types.ObjectId();
    const identifiers = buildOrderIdentifiers(newOrderId);
    let order: any = null;
    const inventoryResult = await adjustProductInventoriesWithCatalogChange(
      inventoryItems.map((item) => ({
        productId: item.product,
        variantId: item.variantId,
        quantityDelta: -item.quantity,
        requireAvailable: item.quantity,
        source: "zarinpal" as const,
        idempotencyKey: `zarinpal:${authority}:decrement:${item.product}:${item.variantId ?? "single"}`,
      })),
      {
        afterAdjustments: async (transactionSession, products) => {
          const existing = await Order.findOne({ paymentAuthority: authority, paymentStatus: "paid" })
            .session(transactionSession);
          if (existing) {
            order = existing;
            return;
          }
          const settled = await TempPayment.updateOne({ _id: temp._id, status: "paid_pending" },
            { $set: { status: "completed" } }, { session: transactionSession });
          if (!settled.matchedCount) throw new Error("CHECKOUT_SETTLEMENT_STATE_CHANGED");
          const [createdOrder] = await Order.create(
            [
              {
                _id: newOrderId,
                user: temp.userId,
                address: temp.address,
                addressSnapshot: temp.addressSnapshot,
                buyerSnapshot: temp.buyerSnapshot,
                sellerSnapshot: temp.sellerSnapshot,
                items: temp.items,
                salePurchasePrices: await snapshotOrderPurchasePrices(temp.items, transactionSession),
                totalPrice: temp.totalPrice,
                shippingCost: temp.shippingCost,
                shippingPaymentType:
                  temp.shippingPaymentType ||
                  (temp.shippingCost > 0 ? "PREPAID" : "COLLECT"),
                shipping: temp.shipping || null,
                finalPrice: temp.finalPrice,
                couponCode: temp.couponCode ?? null,
                couponDiscount: temp.couponDiscount ?? 0,
                paymentStatus: "paid",
                inventoryDebitedPhysicalProducts: [...new Set(products.filter(tracksStoreStock).map(product => String(product._id)))],
                paymentGateway: "zarinpal",
                paymentAuthority: authority,
                paymentRefId: result?.data?.ref_id ?? null,
                paymentCardPan: result?.data?.card_pan ?? null,
                paymentFeeType: result?.data?.fee_type ?? null,
                paymentFee: result?.data?.fee ?? null,
                paymentVerifiedAt: new Date(),
                ...(temp.analyticsSession ? {
                  purchaseAnalytics: { session: temp.analyticsSession, nextAttemptAt: new Date() },
                } : {}),
                ...identifiers,
              },
            ],
            { session: transactionSession, ordered: true },
          );
          order = createdOrder;
        },
      },
    ).catch((error) => {
      console.error("[pos.catalog.outbox] zarinpal inventory transaction failed", error);
      return null;
    });

    if (!inventoryResult || !order) {
      await notifyInventoryFailure({
        productId: inventoryItems[0]?.product ?? authority,
        eventId: authority,
      }).catch(() => undefined);
      // Zarinpal has already confirmed the money. Keep paid_pending and route
      // the customer to review; never label a confirmed payment as failed.
      return NextResponse.redirect(pendingUrl);
    }

    await User.findByIdAndUpdate(temp.userId, {
      $addToSet: { orders: order._id },
    }).catch((error) =>
      console.error("[payment-zarinpal] user order link failed", error),
    );

    await Promise.all([
      notifyOrderPaid({
        orderId: order._id,
        userId: temp.userId,
        amount: Number(order.finalPrice),
        gateway: "zarinpal",
      }),
      notifyLowInventory(inventoryItems.map((item) => item.product)),
    ]).catch((error) => console.error("[notifications] zarinpal order event failed:", error));

    await smsProductOrderPaid({
      _id: order._id,
      trackingCode: order.trackingCode,
      finalPrice: Number(order.finalPrice),
      paymentStatus: order.paymentStatus,
      paymentRefId: order.paymentRefId,
      buyerSnapshot: order.buyerSnapshot,
    }).catch((error) => console.error("[business-sms] paid product order SMS failed", error));

    // ── باشگاه مشتریان: اعمال قطعی کوپن + XP/کش‌بک/VIP/ماموریت/نشان/رفرال ──
    // خطای این بخش‌ها سفارش پرداخت‌شده را برنمی‌گرداند ولی لاگ می‌شود.
    try {
      const tempItems = temp.items as Array<{ product: unknown; total: number }>;
      const itemProducts = tempItems.map(
        (i) => String(i.product),
      );
      const productDocs = await Product.find({ _id: { $in: itemProducts } })
        .select("category")
        .lean();
      const categoryOf = new Map(
        productDocs.map((p) => [String(p._id), String(p.category)]),
      );
      const categoryIds = [...new Set(categoryOf.values())];
      const couponItems = tempItems.map((item) => {
        const productId = String(item.product);
        return {
        productId,
        amount: Math.max(0, Math.round(Number(item.total) || 0)),
        categoryIds: categoryOf.has(productId)
          ? [categoryOf.get(productId)!]
          : [],
        };
      });

      if (temp.couponCode) {
        const applied = await applyCoupon({
          code: temp.couponCode,
          userId: String(temp.userId),
          orderId: order._id.toString(),
          orderAmount: temp.totalPrice,
          items: couponItems,
        });
        if (!applied.ok) {
          console.error(
            `[loyalty] applyCoupon failed for order ${order._id}:`,
            applied.error,
          );
        }
      }

      // Only record verified orders. Do not block the payment response on reporting.
      void import("@/lib/store-activity").then(({ recordConversion }) =>
        recordConversion(temp.userId, order._id, temp.items)
      ).catch(() => console.warn("[store-activity] conversion unavailable"));

      await onSuccessfulPurchase({
        userId: String(temp.userId),
        orderId: order._id.toString(),
        orderAmount: temp.finalPrice,
        categoryIds,
      });
    } catch (err) {
      console.error("[loyalty] post-payment hooks failed:", err);
    }

    const successUrl = withPaymentQuery(baseUrl, "/payment-success", {
      orderId: order._id.toString(),
      authority,
      refId: result?.data?.ref_id,
    });

    console.info(
      JSON.stringify({
        event: "payment.verify.completed",
        authority,
        orderId: order._id.toString(),
      }),
    );

    return NextResponse.redirect(successUrl);
  } catch (error) {
    console.error(error);
    return NextResponse.redirect(pendingUrl);
  }
}

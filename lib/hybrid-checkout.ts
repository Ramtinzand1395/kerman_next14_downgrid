import { Types, type ClientSession } from "mongoose";
import { createHash, randomUUID } from "node:crypto";
import { parseAnalyticsSession } from "@/lib/analytics/ecommerce";
import { payableServiceStages } from "@/lib/appointments/courier-policy";
import { findCheckoutAppointment, isPayableAppointment, servicePaymentLock, servicePaymentSnapshot } from "@/lib/appointments/checkout";
import { reconcileLegacyAppointmentPayment } from "@/lib/appointments/legacy-payment";
import SpinHistory from "@/model/Loyalty Club/SpinHistory";
import { findSpinShippingReward, priceCheckout, qualifiesForFreeShipping, type CheckoutPayload } from "@/lib/checkout-pricing";
import { splitCheckout } from "@/lib/hybrid-checkout-policy";
import { releaseCoupon, reserveCheckoutCoupon } from "@/lib/loyalty/coupon.service";
import { allocateWalletFunds, walletAvailable, type WalletCreditBucket } from "@/lib/loyalty/wallet-allocation";
import {
  callWalletGateway, checkoutGatewayMinimum, WALLET_AUTHORITY, walletCallbackUrl,
  walletMerchant, walletStartPay, walletTomanToRial,
} from "@/lib/loyalty/wallet-zarinpal";
import { notifyInventoryFailure, notifyLowInventory, notifyOrderPaid } from "@/lib/notifications/events";
import { getOrCreateWallet } from "@/lib/loyalty/wallet.service";
import { onSuccessfulPurchase } from "@/lib/loyalty/purchase.hooks";
import { snapshotOrderPurchasePrices } from "@/lib/order-purchase-prices";
import { buildOrderIdentifiers } from "@/lib/orderIdentifiers";
import { summarizeOrderMoney } from "@/lib/orderSummary";
import { tracksStoreStock } from "@/lib/product-inventory";
import { adjustProductInventoriesWithCatalogChange, InventoryAdjustmentUnavailableError, runCatalogTransaction } from "@/lib/pos/catalog-outbox";
import { smsProductOrderPaid } from "@/lib/sms/order-patterns";
import HybridCheckout from "@/model/HybridCheckout";
import Appointment from "@/model/Appointment";
import { notifyAdmins, notifyUser } from "@/lib/notifications/service";
import { profileRoute } from "@/lib/profileRoutes";
import Wallet from "@/model/Loyalty Club/Wallet";
import WalletLog from "@/model/Loyalty Club/WalletLog";
import { recoverCashbackFromRefund, reverseOrderLoyalty, type LoyaltyReviewItem } from "@/lib/loyalty/cancellation.service";
import WalletTransaction from "@/model/Loyalty Club/WalletTransaction";
import Order from "@/model/Order";
import Product from "@/model/Product";
import PosCatalogChange from "@/model/PosCatalogChange";
import TempPayment from "@/model/TempPayment";
import User from "@/model/User";

const holdDurationMs = 15 * 60_000;
const leaseDurationMs = 45_000;
const activeStates: Attempt["status"][] = ["reserved", "awaiting_gateway"];
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const attemptId = (userId: string, requestId: string) => new Types.ObjectId(hash(userId + ":" + requestId).slice(0, 24));
type Attempt = NonNullable<Awaited<ReturnType<typeof findAttempt>>>;
type PaymentPayload = CheckoutPayload & { appointmentId?: string };
const serviceId = (payload: PaymentPayload) => payload.appointmentId;
const serviceCartSignature = (payload: PaymentPayload) => JSON.stringify([
  payload.addressId ?? null, payload.shippingMethod ?? null, payload.couponCode ?? null,
  (payload.items ?? []).map(({ productId, variantId, quantity }) => `${productId}:${variantId ?? ""}:${quantity}`).sort(),
]);
const serviceOriginalAmount = (attempt: Attempt) =>
  serviceAmount(attempt) + (attempt.snapshot.appointmentShippingDiscount ?? 0);
const serviceAmount = (attempt: Attempt) => attempt.appointment ? attempt.appointmentAmount ?? attempt.snapshot.finalPrice : 0;
const productTender = (attempt: Attempt) => {
  const total = attempt.snapshot.finalPrice - serviceAmount(attempt);
  const wallet = Math.min(total, attempt.walletAmount);
  return { total, wallet, gateway: total - wallet };
};
const checkoutInProgress = () => new HybridCheckoutError("SERVICE_PAYMENT_IN_PROGRESS", 409, "پرداخت خدمات در حال بررسی است. وضعیت را دوباره بررسی کنید.");
const legacyInitiationCutoff = () => new Date(Date.now() - 120_000);

export function findCheckoutAttemptForRequest(userId: string, requestId: string) {
  return findAttempt(attemptId(userId, requestId));
}

function findAttempt(id: Types.ObjectId, session?: ClientSession) {
  return HybridCheckout.findById(id).session(session ?? null).lean();
}

export class HybridCheckoutError extends Error {
  constructor(readonly code: string, readonly status: number, message: string) { super(message); }
}

export async function releaseExpiredHybridCheckouts(userId: string) {
  const attempts = await HybridCheckout.find({ user: userId, status: { $in: activeStates }, expiresAt: { $lte: new Date() } })
    .select("_id").sort({ expiresAt: 1 }).limit(20).lean();
  for (const attempt of attempts) await resolveUnfulfilled(attempt._id, "expired", true);
}

export async function quoteHybridCheckout(userId: string, payload: PaymentPayload, session?: ClientSession, useWallet = true) {
  const appointmentId = serviceId(payload);
  let appointment = appointmentId ? await findCheckoutAppointment(appointmentId, userId, session) : null;
  if (!session && appointmentId && isPayableAppointment(appointment) &&
      appointment?.payment?.status === "pending" && appointment.payment.authority && !appointment.payment.checkoutAttempt) {
    await reconcileLegacyAppointmentPayment(appointment);
    appointment = await findCheckoutAppointment(appointmentId, userId);
  }
  if (appointmentId) {
    if (!appointment) throw new HybridCheckoutError("SERVICE_NOT_FOUND", 404, "درخواست خدمات پیدا نشد.");
    if (!isPayableAppointment(appointment) || appointment.payment?.status === "paid") {
      throw new HybridCheckoutError("SERVICE_NOT_PAYABLE", 409, "این درخواست در حال حاضر قابل پرداخت نیست.");
    }
    const staleLegacyInitiation = appointment.payment?.status === "initiating" && !appointment.payment.authority
      && appointment.payment.startedAt && appointment.payment.startedAt < legacyInitiationCutoff();
    if (["pending", "initiating"].includes(appointment.payment?.status) && !staleLegacyInitiation) {
      const current = appointment.payment.checkoutAttempt ? await findAttempt(appointment.payment.checkoutAttempt, session) : null;
      if (!session && current && current.serviceRequestId && String(current.appointment) === appointmentId
        && (current.serviceCartSignature ?? serviceCartSignature({})) === serviceCartSignature(payload)
        && String(current.user) === userId && activeStates.includes(current.status) && current.expiresAt > new Date()) {
        const summary = summarizeOrderMoney(current.snapshot);
        if (!current.snapshot.items.length) summary.freeShippingReason ??= current.snapshot.appointmentShippingReason;
        const { walletAmount, gatewayAmount } = current;
        return {
          quote: { walletAmount, gatewayAmount, summary, confirmation: current.confirmation, requestId: current.serviceRequestId,
            spinShipping: !!current.snapshot.spinShippingRewardId,
            appointmentShippingReason: current.snapshot.appointmentShippingReason,
            adjusted: false, blocked: false, availableBalance: walletAmount, postPurchaseBalance: 0,
            minimum: checkoutGatewayMinimum(), walletActive: true },
          snapshot: current.snapshot, wallet: null, now: new Date(), appointmentAmount: serviceAmount(current),
        };
      }
      throw checkoutInProgress();
    }
  }
  const originalAmount = appointment?.pricing.finalAmount ?? 0;
  const snapshot = appointment && !payload.items?.length
    ? servicePaymentSnapshot(appointment)
    : await priceCheckout(userId, payload, session, Boolean(appointment));
  const courierFee = appointment?.fulfillment === "courier" ? appointment.pricing.shippingFinalAmount ?? 0 : 0;
  if (courierFee > 0) {
    if (await qualifiesForFreeShipping(originalAmount - courierFee, "courier")) {
      snapshot.appointmentShippingReason = "loyalty_minimum";
    } else if (!snapshot.spinShippingRewardId) {
      const reward = await findSpinShippingReward(userId, session);
      if (reward) {
        snapshot.spinShippingRewardId = reward;
        snapshot.appointmentShippingReason = "spin_reward";
      }
    }
    if (snapshot.appointmentShippingReason) snapshot.appointmentShippingDiscount = courierFee;
  }
  const appointmentAmount = originalAmount - (snapshot.appointmentShippingDiscount ?? 0);
  if (appointment && snapshot.items.length) snapshot.finalPrice += appointmentAmount;
  else if (snapshot.appointmentShippingDiscount) {
    snapshot.finalPrice = appointmentAmount;
    snapshot.shippingCost = 0;
  }
  const wallet = await Wallet.findOne({ user: userId }).session(session ?? null);
  const now = new Date();
  const availableBalance = walletAvailable(wallet, now);
  const minimum = checkoutGatewayMinimum();
  const split = splitCheckout(snapshot.finalPrice, useWallet ? availableBalance : 0, minimum);
  split.postPurchaseBalance = availableBalance - split.walletAmount;
  const summary = summarizeOrderMoney(snapshot);
  if (!snapshot.items.length) summary.freeShippingReason ??= snapshot.appointmentShippingReason;
  const confirmation = hash(JSON.stringify({
    userId, appointmentId, appointmentAmount, address: snapshot.addressSnapshot, shipping: snapshot.shipping, coupon: snapshot.couponCode,
    items: snapshot.items.map((item) => [
      String(item.product), String(item.variantId ?? ""), item.quantity, item.price, item.discountPrice,
    ]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    summary, availableBalance, useWallet, spinShippingRewardId: snapshot.spinShippingRewardId, ...split,
  }));
  return {
    quote: { ...split, summary, availableBalance, minimum, confirmation, spinShipping: !!snapshot.spinShippingRewardId,
      appointmentShippingReason: snapshot.appointmentShippingReason, walletActive: wallet?.isActive !== false },
    snapshot, wallet, now, appointmentAmount,
  };
}

function orderInventoryLines(items: readonly { product: unknown; variantId?: unknown; quantity: number }[]) {
  const quantities = new Map<string, { productId: string; variantId?: string; quantity: number }>();
  for (const item of items) {
    const productId = String(item.product);
    const variantId = item.variantId ? String(item.variantId) : undefined;
    const key = productId + ":" + (variantId ?? "single");
    const quantity = (quantities.get(key)?.quantity ?? 0) + item.quantity;
    quantities.set(key, { productId, variantId, quantity });
  }
  return quantities;
}

async function createPaidProductOrder(attempt: Attempt, verifiedAt: Date, session: ClientSession) {
  const { couponItems: _couponItems, ...snapshot } = attempt.snapshot;
  const orderId = attempt._id;
  const adjusted = await adjustProductInventoriesWithCatalogChange([...orderInventoryLines(snapshot.items)].map(([key, item]) => ({
    productId: item.productId, variantId: item.variantId, quantityDelta: -item.quantity,
    requireAvailable: item.quantity, source: "wallet", idempotencyKey: "hybrid:" + orderId + ":" + key,
  })), { session });

  if (attempt.expiresAt <= new Date()) throw expired();
  const tender = productTender(attempt);
  const gateway = tender.gateway ? (tender.wallet ? "mixed" : "zarinpal") : tender.wallet ? "wallet" : null;
  await Order.create([{
    ...snapshot, finalPrice: tender.total, _id: orderId, user: attempt.user,
    paymentStatus: "paid", paymentGateway: gateway, paymentVerifiedAt: verifiedAt,
    inventoryDebitedPhysicalProducts: [...new Set(adjusted?.filter(tracksStoreStock).map(product => String(product._id)))],
    paymentAuthority: attempt.authority, paymentRefId: attempt.paymentRefId,
    walletPaidAmount: tender.wallet, gatewayPaidAmount: tender.gateway,
    walletReservationId: attempt._id,
    salePurchasePrices: await snapshotOrderPurchasePrices(snapshot.items, session),
    ...(attempt.analyticsSession ? { purchaseAnalytics: { session: attempt.analyticsSession, nextAttemptAt: verifiedAt } } : {}),
    ...buildOrderIdentifiers(orderId),
  }], { session });
  await User.updateOne({ _id: attempt.user }, { $addToSet: { orders: orderId } }, { session });
}

async function settleCheckout(attempt: Attempt, session: ClientSession) {
  const { _id: id, snapshot, appointment } = attempt;
  const verifiedAt = new Date();
  if (attempt.expiresAt <= verifiedAt) throw expired();
  if (attempt.walletAmount + attempt.gatewayAmount !== snapshot.finalPrice
    || walletTomanToRial(attempt.gatewayAmount) !== attempt.gatewayRial
    || (attempt.gatewayAmount > 0 && (!attempt.authority || !attempt.gatewayVerifiedAt))) {
    throw new Error("HYBRID_PAYMENT_SNAPSHOT_INCONSISTENT");
  }

  if (snapshot.spinShippingRewardId) {
    const consumed = await SpinHistory.updateOne({
      _id: snapshot.spinShippingRewardId, user: attempt.user, shippingReservation: id, shippingUsedAt: null,
    }, { $set: { shippingUsedAt: verifiedAt } }, { session });
    if (!consumed.modifiedCount) throw expired();
  }
  if (appointment) {
    const tender = productTender(attempt);
    const shippingDiscount = snapshot.appointmentShippingDiscount ?? 0;
    const updated = await Appointment.updateOne({
      ...servicePaymentLock(appointment, attempt.user, id), ...payableServiceStages,
      "pricing.finalAmount": serviceOriginalAmount(attempt),
    }, { $set: {
      "payment.status": "paid", "payment.paidAt": verifiedAt,
      "payment.walletPaidAmount": attempt.walletAmount - tender.wallet,
      "payment.gatewayPaidAmount": attempt.gatewayAmount - tender.gateway,
      ...(attempt.authority ? { "payment.authority": attempt.authority } : {}),
      ...(attempt.paymentRefId ? { "payment.refId": String(attempt.paymentRefId) } : {}),
      ...(shippingDiscount ? {
        "pricing.shippingFreeReason": snapshot.appointmentShippingReason,
        "pricing.shippingFinalAmount": 0, "pricing.finalAmount": serviceAmount(attempt),
      } : {}),
    }, ...(shippingDiscount ? { $inc: {
      "pricing.shippingDiscountAmount": shippingDiscount,
      "pricing.totalDiscountAmount": shippingDiscount,
      "pricing.discountAmount": shippingDiscount,
    } } : {}), $push: { history: { from: "pending", to: "paid", actorType: "system", at: verifiedAt, note: "پرداخت خدمات تأیید شد" } } }, { session });
    if (!updated.matchedCount) throw expired();
    if (shippingDiscount) await Appointment.updateOne({ _id: appointment, courier: { $type: "object" } }, {
      $set: { "courier.finalShippingCost": 0 }, $inc: { "courier.freeShippingDiscount": shippingDiscount },
    }, { session });
  }
  if (!appointment || snapshot.items.length) {
    await createPaidProductOrder(attempt, verifiedAt, session);
  }
  const debit = attempt.walletAmount && await WalletTransaction.findOneAndUpdate(
    { reservationId: id, idempotencyKey: "hybrid-debit:" + id, status: "pending", amount: attempt.walletAmount },
    { $set: { status: "completed", ref: appointment
      ? { kind: "Appointment", item: appointment }
      : { kind: "Order", item: id } } },
    { session, returnDocument: "after" },
  );
  if (attempt.walletAmount && !debit) throw new Error("HYBRID_DEBIT_MISSING");
  const completed = await HybridCheckout.updateOne(
    { _id: id, status: { $in: activeStates } },
    { $set: { status: "completed", nextEffectsAt: verifiedAt } }, { session },
  );
  if (!completed.matchedCount) throw new Error("HYBRID_RESERVATION_CHANGED");
  if (attempt.authority) {
    await TempPayment.updateOne({ authority: attempt.authority, hybridAttempt: id },
      { $set: { status: "completed" } }, { session });
  }
}

const expired = () => new HybridCheckoutError("RESERVATION_EXPIRED", 409, "مهلت پرداخت این سفارش پایان یافته است.");

async function reserve(userId: string, requestId: string, confirmation: string, payload: PaymentPayload, useWallet: boolean, walletOnlyRequest?: string) {
  const id = attemptId(userId, requestId);
  const appointment = serviceId(payload);
  try {
    return await runCatalogTransaction(async (session) => {
      const existing = await findAttempt(id, session);
      if (existing) return existing;
      const { quote, snapshot, wallet, now, appointmentAmount } = await quoteHybridCheckout(userId, payload, session, useWallet);
      if (quote.confirmation !== confirmation) {
        throw new HybridCheckoutError("QUOTE_CHANGED", 409, "مبلغ یا موجودی تغییر کرده است. مبلغ جدید را بررسی و تأیید کنید.");
      }
      if (walletOnlyRequest && quote.gatewayAmount) {
        throw new HybridCheckoutError("WALLET_INSUFFICIENT", 402, "موجودی قابل استفاده کیف پول کافی نیست.");
      }
      if (quote.blocked) throw new HybridCheckoutError("GATEWAY_MINIMUM", 409, "مانده سفارش کمتر از حداقل مبلغ درگاه است.");
      if (!appointment && !snapshot.spinShippingRewardId && snapshot.finalPrice && (!quote.walletAmount || !wallet)) {
        throw new HybridCheckoutError("GATEWAY_ONLY", 409, "پرداخت این سفارش از طریق درگاه انجام می‌شود.");
      }
      if (!walletOnlyRequest && process.env.HYBRID_CHECKOUT_ENABLED !== "true"
        && ((!appointment && !snapshot.spinShippingRewardId) || (quote.walletAmount && quote.gatewayAmount))) {
        throw new HybridCheckoutError("HYBRID_DISABLED", 503, "پرداخت ترکیبی موقتاً در دسترس نیست. پرداخت با درگاه را انتخاب کنید.");
      }
      const merchant = quote.gatewayAmount ? walletMerchant() : null;
      if (quote.gatewayAmount && (!merchant || !walletCallbackUrl())) {
        throw new HybridCheckoutError("GATEWAY_CONFIG", 503, "درگاه پرداخت موقتاً در دسترس نیست.");
      }
      const funds = wallet && quote.walletAmount ? allocateWalletFunds(wallet, quote.walletAmount, now) : null;
      if (quote.walletAmount && !funds) throw new HybridCheckoutError("QUOTE_CHANGED", 409, "موجودی کیف پول تغییر کرده است.");
      const expiresAt = new Date(Math.min(now.getTime() + holdDurationMs,
        ...(funds?.credits ?? []).map((credit) => credit.expiresAt.getTime())));
      if (appointment) {
        const locked = await Appointment.updateOne({
          _id: appointment, user: userId, reservationFinalizedAt: { $ne: null },
          "pricing.known": true, "pricing.finalAmount": appointmentAmount + (snapshot.appointmentShippingDiscount ?? 0),
          $and: [payableServiceStages, { $or: [
            { "payment.status": { $in: [null, "unpaid", "failed"] } },
            { "payment.status": "initiating", "payment.authority": null, "payment.startedAt": { $lt: legacyInitiationCutoff() } },
          ] }],
        }, { $set: { payment: { status: "pending", amount: appointmentAmount, startedAt: now, checkoutAttempt: id } } }, { session });
        if (!locked.matchedCount) throw checkoutInProgress();
      }

      if (snapshot.spinShippingRewardId) {
        const reserved = await SpinHistory.updateOne({
          _id: snapshot.spinShippingRewardId, user: userId, shippingReservation: null, shippingUsedAt: null,
        }, { $set: { shippingReservation: id } }, { session });
        if (!reserved.modifiedCount) throw new HybridCheckoutError("QUOTE_CHANGED", 409, "جایزه ارسال در پرداخت دیگری رزرو شده است.");
      }

      if (snapshot.couponCode && !await reserveCheckoutCoupon({
        code: snapshot.couponCode, userId, orderId: String(id), orderAmount: snapshot.totalPrice,
        items: snapshot.couponItems, discount: snapshot.couponDiscount,
      }, session)) throw new HybridCheckoutError("QUOTE_CHANGED", 409, "ظرفیت یا مبلغ کد تخفیف تغییر کرده است.");

      if (funds && wallet) {
        const balanceBefore = wallet.balance;
        wallet.balance -= quote.walletAmount;
        wallet.version += 1;
        wallet.expiringCredits = funds.buckets;
        await wallet.save({ session });
        const [debit] = await WalletTransaction.create([{
          wallet: wallet._id, user: userId, type: "payment", status: "pending", amount: quote.walletAmount,
          balanceAfter: wallet.balance, reservationId: id, idempotencyKey: "hybrid-debit:" + id,
          description: "رزرو موجودی برای پرداخت سفارش",
        }], { session });
        await WalletLog.create([{
          wallet: wallet._id, user: userId, action: "reserve_checkout", success: true, amount: quote.walletAmount,
          balanceBefore, balanceAfter: wallet.balance, walletVersion: wallet.version,
          transaction: debit._id, context: { reservationId: id },
        }], { session });
      }
      const [attempt] = await HybridCheckout.create([{
        _id: id, user: userId, wallet: wallet?._id, confirmation, walletOnlyRequest, snapshot, status: "reserved",
        walletAmount: quote.walletAmount, gatewayAmount: quote.gatewayAmount,
        gatewayRial: walletTomanToRial(quote.gatewayAmount), credits: funds?.credits ?? [], expiresAt,
        merchantFingerprint: merchant?.fingerprint,
        ...(appointment ? { appointment, appointmentAmount, serviceRequestId: requestId, serviceCartSignature: serviceCartSignature(payload) } : {}),
        analyticsSession: parseAnalyticsSession(payload.analytics),
      }], { session });
      if (!attempt.gatewayAmount) await settleCheckout(attempt.toObject(), session);
      return { ...attempt.toObject(), status: attempt.gatewayAmount ? attempt.status : "completed" as const };
    });
  } catch (error) {
    if (error instanceof InventoryAdjustmentUnavailableError) {
      throw new HybridCheckoutError("INSUFFICIENT_STOCK", 409, "موجودی برخی محصولات کافی نیست.");
    }
    if ((error as { code?: number })?.code === 11000) {
      const existing = await findAttempt(id);
      if (existing) return existing;
    }
    throw error;
  }
}

async function restoreWallet(attempt: Attempt, amount: number, gatewayRefund: number, session: ClientSession) {
  if (!attempt.wallet) throw new Error("HYBRID_WALLET_MISSING");
  const wallet = await Wallet.findOne({ _id: attempt.wallet, user: attempt.user }).session(session);
  if (!wallet) throw new Error("HYBRID_WALLET_MISSING");
  const now = new Date();
  const eligible = attempt.credits.filter((credit) => credit.expiresAt > now);
  const expiredAmount = attempt.credits.reduce((sum, credit) => credit.expiresAt <= now ? sum + credit.amount : sum, 0);
  const restored = amount - expiredAmount + gatewayRefund;
  const balanceBefore = wallet.balance;
  if (!Number.isSafeInteger(balanceBefore) || balanceBefore < 0 || restored < 0
    || !Number.isSafeInteger(balanceBefore + restored)) throw new Error("WALLET_BALANCE_OUT_OF_RANGE");
  wallet.balance += restored;
  wallet.version += 1;
  wallet.expiringCredits.push(...eligible);
  await wallet.save({ session });
  return { restored, balanceBefore, balanceAfter: wallet.balance, walletVersion: wallet.version, expiredAmount };
}

async function releaseFunds(attempt: Attempt, reason: string, session: ClientSession) {
  if (attempt.appointment && !attempt.gatewayVerifiedAt) {
    await Appointment.updateOne(servicePaymentLock(attempt.appointment, attempt.user, attempt._id),
      { $set: { "payment.status": "failed" } }, { session });
  }
  if (attempt.snapshot.spinShippingRewardId) await SpinHistory.updateOne({
    _id: attempt.snapshot.spinShippingRewardId, shippingReservation: attempt._id, shippingUsedAt: null,
  }, { $unset: { shippingReservation: 1 } }, { session });
  await releaseCoupon(String(attempt._id), session);
  if (!attempt.walletAmount) return;
  const balance = await restoreWallet(attempt, attempt.walletAmount, 0, session);
  const debit = await WalletTransaction.findOneAndUpdate({
    reservationId: attempt._id, idempotencyKey: "hybrid-debit:" + attempt._id, status: "pending",
  }, { $set: { status: "cancelled", balanceAfter: balance.balanceAfter } }, { session, returnDocument: "after" });
  if (!debit) throw new Error("HYBRID_PENDING_DEBIT_MISSING");
  await WalletLog.create([{
    wallet: attempt.wallet, user: attempt.user, action: "release_checkout", success: true,
    amount: balance.restored, balanceBefore: balance.balanceBefore, balanceAfter: balance.balanceAfter,
    walletVersion: balance.walletVersion,
    transaction: debit._id, context: { reservationId: attempt._id, reason, expiredAmount: balance.expiredAmount },
  }], { session });
}

async function resolveUnfulfilled(id: Types.ObjectId, reason: string, onlyExpired = false) {
  return runCatalogTransaction(async (session) => {
    const attempt = await findAttempt(id, session);
    if (!attempt || attempt.status === "completed" || attempt.status === "refunded") return attempt?.status;
    if (onlyExpired && attempt.expiresAt > new Date()) return attempt.status;
    if (activeStates.includes(attempt.status)) await releaseFunds(attempt, reason, session);
    const status = attempt.gatewayVerifiedAt ? "refund_required" : "released";
    if (attempt.status !== status) {
      await HybridCheckout.updateOne({ _id: id }, { $set: { status, releaseReason: reason } }, { session });
      if (attempt.authority) {
        await TempPayment.updateOne({ authority: attempt.authority, hybridAttempt: id },
          { $set: { status: status === "refund_required" ? "refund_required" : "failed" } }, { session });
      }
    }
    return status;
  });
}

/** Full-wallet checkout stays atomic even when mixed tender is disabled. */
export async function startWalletOnlyCheckout(userId: string, key: string, expectedTotal: number, payload: CheckoutPayload) {
  const requestId = "wallet-only:" + key;
  const fingerprint = hash(JSON.stringify([
    expectedTotal, payload.addressId, payload.shippingMethod, payload.couponCode?.trim().toUpperCase(),
    payload.items?.map((item) => [item.productId, item.variantId ?? "", item.quantity])
      .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))),
  ]));
  let attempt = await findAttempt(attemptId(userId, requestId));
  if (!attempt) {
    const { quote } = await quoteHybridCheckout(userId, payload);
    if (quote.summary.payable !== expectedTotal) {
      throw new HybridCheckoutError("QUOTE_CHANGED", 409, "مبلغ سفارش تغییر کرده است. مبلغ جدید را بررسی کنید.");
    }
    attempt = await reserve(userId, requestId, quote.confirmation, payload, true, fingerprint);
  }
  if (attempt.walletOnlyRequest !== fingerprint || String(attempt.user) !== userId || attempt.gatewayAmount) {
    throw new HybridCheckoutError("REQUEST_CONFLICT", 409, "شناسه پرداخت قبلاً برای سفارش دیگری استفاده شده است.");
  }
  if (attempt.status !== "completed") throw new Error("WALLET_ONLY_SETTLEMENT_INCOMPLETE");
  await runHybridEffects(attempt._id).catch(reportEffectsFailure);
  return { orderId: String(attempt._id) };
}

export async function startHybridCheckout(userId: string, requestId: string, confirmation: string, payload: PaymentPayload, useWallet = true) {
  const appointment = serviceId(payload);
  let attempt = await findAttempt(attemptId(userId, requestId));
  if (!attempt) {
    if (!appointment && useWallet && process.env.HYBRID_CHECKOUT_ENABLED !== "true") {
      throw new HybridCheckoutError("HYBRID_DISABLED", 503, "پرداخت ترکیبی موقتاً در دسترس نیست.");
    }
    attempt = await reserve(userId, requestId, confirmation, payload, useWallet);
  }
  if (String(attempt.user) !== userId || attempt.confirmation !== confirmation
    || (attempt.appointment ? String(attempt.appointment) : undefined) !== appointment
    || (appointment && (attempt.serviceCartSignature ?? serviceCartSignature({})) !== serviceCartSignature(payload))) {
    throw new HybridCheckoutError("REQUEST_CONFLICT", 409, "شناسه پرداخت قبلاً برای مبلغ دیگری استفاده شده است.");
  }
  if (attempt.status === "completed") {
    await runHybridEffects(attempt._id).catch(reportEffectsFailure);
    return appointment && !attempt.snapshot.items.length ? { appointmentId: appointment } : { orderId: String(attempt._id) };
  }
  if (!activeStates.includes(attempt.status) || attempt.expiresAt <= new Date()) {
    if (activeStates.includes(attempt.status)) await resolveUnfulfilled(attempt._id, "expired", true);
    throw expired();
  }
  if (attempt.gatewayVerifiedAt) return { pending: true, authority: attempt.authority };
  if (attempt.authority) return { url: walletStartPay(attempt.authority), authority: attempt.authority };
  const merchant = walletMerchant();
  const callback = walletCallbackUrl();
  if (!merchant || merchant.fingerprint !== attempt.merchantFingerprint || !callback) {
    throw new HybridCheckoutError("GATEWAY_CONFIG", 503, "درگاه پرداخت موقتاً در دسترس نیست.");
  }
  await TempPayment.init();
  const leaseId = randomUUID();
  const now = new Date();
  const claimed = await HybridCheckout.updateOne({
    _id: attempt._id, status: "reserved", expiresAt: { $gt: now }, authority: null,
    $or: [{ leaseUntil: null }, { leaseUntil: { $lte: now } }],
  }, { $set: { leaseId, leaseUntil: new Date(now.getTime() + leaseDurationMs) } });
  if (!claimed.matchedCount) return { pending: true };
  const leased = { _id: attempt._id, status: "reserved" as const, authority: null, leaseId };
  const gateway = await callWalletGateway("request", {
    merchant_id: merchant.id, amount: attempt.gatewayRial, currency: "IRR",
    callback_url: callback, description: appointment ? "پرداخت خدمات کرمان آتاری" : "پرداخت مانده سفارش کرمان آتاری",
  }).catch(() => null);
  const authority = gateway?.data?.authority;
  if (!gateway?.ok || gateway.code !== 100 || gateway.data?.code !== 100
    || typeof authority !== "string" || !WALLET_AUTHORITY.test(authority)) {
    if (gateway && gateway.status < 500 && typeof gateway.code === "number" && gateway.code < 0) {
      await runCatalogTransaction(async (session) => {
        const held = await HybridCheckout.findOne(leased).session(session).lean();
        if (!held) return;
        await releaseFunds(held, "request_rejected", session);
        await HybridCheckout.updateOne(leased, { $set: { status: "released", releaseReason: "request_rejected" } }, { session });
      });
      throw new HybridCheckoutError("GATEWAY_REJECTED", 502, "درگاه درخواست پرداخت را نپذیرفت.");
    }
    await HybridCheckout.updateOne(leased, { $unset: { leaseId: 1, leaseUntil: 1 } });
    throw new HybridCheckoutError("GATEWAY_PENDING", 503, "پاسخ درگاه دریافت نشد. همین پرداخت را دوباره بررسی کنید.");
  }
  await runCatalogTransaction(async (session) => {
    const bound = await HybridCheckout.updateOne({ ...leased, expiresAt: { $gt: new Date() } },
      { $set: { authority, status: "awaiting_gateway" }, $unset: { leaseId: 1, leaseUntil: 1 } }, { session });
    if (!bound.matchedCount) throw expired();
    const { couponItems: _couponItems, ...snapshot } = attempt.snapshot;
    await TempPayment.create([{
      ...snapshot, authority, userId, purpose: appointment ? "appointment_checkout" : "hybrid_checkout",
      appointment: attempt.appointment, hybridAttempt: attempt._id,
      gatewayAmount: attempt.gatewayRial, status: "initiated", analyticsSession: attempt.analyticsSession,
    }], { session });
  });
  return { url: walletStartPay(authority), authority };
}

async function settleVerified(id: Types.ObjectId) {
  try {
    const status = await runCatalogTransaction(async (session) => {
      const attempt = await findAttempt(id, session);
      if (!attempt?.gatewayVerifiedAt) throw new Error("HYBRID_GATEWAY_NOT_VERIFIED");
      if (attempt.status === "completed" || attempt.status === "refunded" || attempt.status === "refund_required") {
        return attempt.status;
      }
      if (!activeStates.includes(attempt.status) || attempt.expiresAt <= new Date()) throw expired();
      await settleCheckout(attempt, session);
      return "completed";
    });
    if (status === "completed") await runHybridEffects(id).catch(reportEffectsFailure);
    return status;
  } catch (error) {
    if (error instanceof InventoryAdjustmentUnavailableError || (error instanceof HybridCheckoutError && error.code === "RESERVATION_EXPIRED")) {
      const reason = error instanceof InventoryAdjustmentUnavailableError ? "inventory_unavailable" : "expired_or_released";
      const outcome = await resolveUnfulfilled(id, reason);
      if (reason === "inventory_unavailable" && outcome === "refund_required") {
        const attempt = await findAttempt(id);
        await notifyInventoryFailure({ productId: String(attempt?.snapshot.items[0]?.product), eventId: String(id) }).catch(reportEffectsFailure);
      }
      return outcome;
    }
    throw error;
  }
}

export async function verifyHybridCheckout(authority: string, status: string) {
  const payment = await TempPayment.findOne({ authority, purpose: { $in: ["hybrid_checkout", "appointment_checkout"] } }).lean();
  if (!payment) return null;
  const id = payment.hybridAttempt as Types.ObjectId;
  const attempt = id ? await findAttempt(id) : null;
  if (!attempt || attempt.authority !== authority || String(attempt.user) !== String(payment.userId)
    || String(attempt.appointment ?? "") !== String(payment.appointment ?? "")
    || payment.gatewayAmount !== attempt.gatewayRial || attempt.gatewayRial !== walletTomanToRial(attempt.gatewayAmount)) {
    return { status: "pending", id: null };
  }
  const appointmentId = attempt.snapshot.items.length ? undefined : attempt.appointment?.toString();
  if (attempt.status === "completed") {
    await runHybridEffects(id).catch(reportEffectsFailure);
    return { status: "completed", id, appointmentId };
  }
  if (attempt.status === "refund_required" || attempt.status === "refunded") return { status: "refund_required", id, appointmentId };
  try {
    if (!attempt.gatewayVerifiedAt) {
      if (status !== "OK" && status !== "NOK") return { status: "pending", id, appointmentId };
      const merchant = walletMerchant();
      if (!merchant || merchant.fingerprint !== attempt.merchantFingerprint) return { status: "pending", id, appointmentId };
      const gateway = await callWalletGateway("verify", {
        merchant_id: merchant.id, amount: attempt.gatewayRial, authority,
      }).catch(() => null);
      if (gateway?.code === -51 && gateway.status < 500) return { status: await resolveUnfulfilled(id, status === "NOK" ? "cancelled" : "gateway_unpaid"), id, appointmentId };
      if (!gateway?.ok || gateway.code !== gateway.data?.code || (gateway.code !== 100 && gateway.code !== 101)
        || (gateway.data?.amount !== undefined && gateway.data.amount !== attempt.gatewayRial)) {
        return { status: "pending", id, appointmentId };
      }
      const paymentRefId = Number(gateway.data?.ref_id);
      await HybridCheckout.updateOne({ _id: id, authority, gatewayVerifiedAt: null }, { $set: {
        gatewayVerifiedAt: new Date(),
        ...(Number.isSafeInteger(paymentRefId) && paymentRefId > 0 ? { paymentRefId } : {}),
      } });
    }
    return { status: await settleVerified(id), id, appointmentId };
  } catch (error) {
    console.error("[hybrid-checkout] callback will be retried", error instanceof Error ? error.name : "unknown");
    return { status: "pending", id, appointmentId };
  }
}

const reportEffectsFailure = (error: unknown) => console.error(
  "[hybrid-checkout] follow-up failed", error instanceof Error ? error.name : "unknown",
);

async function runHybridEffects(id: Types.ObjectId) {
  const attempt = await findAttempt(id);
  if (attempt?.status !== "completed" || attempt.effectsCompletedAt) return;
  // Analytics runs outside settlement and cannot reject the purchase.
  void import("./store-activity").then(({ recordConversion }) =>
    recordConversion(attempt.user, id, attempt.snapshot.items, attempt.appointment)
  ).catch(() => console.warn("[store-activity] conversion unavailable"));
  if (attempt.appointment) {
    const appointment = await Appointment.findOne({ _id: attempt.appointment, "payment.checkoutAttempt": id, "payment.status": "paid" })
      .select("trackingCode").lean();
    if (!appointment) return;
    const common = {
      title: "پرداخت خدمات انجام شد",
      message: `پرداخت درخواست ${appointment.trackingCode} ثبت شد.`,
      type: "REQUEST_STATUS_CHANGED" as const, category: "request" as const,
      entityType: "Appointment", entityId: attempt.appointment, eventKey: `APPOINTMENT_PAID:${attempt.appointment}:${id}`,
    };
    await Promise.all([
      notifyUser({ ...common, userId: attempt.user, link: profileRoute("services") }),
      notifyAdmins({ ...common, link: "/dashboard/appointments" }),
    ]);
    if (!attempt.snapshot.items.length) {
      await HybridCheckout.updateOne({ _id: id, effectsCompletedAt: null },
        { $set: { effectsCompletedAt: new Date() }, $unset: { nextEffectsAt: 1 } });
      return;
    }
  }
  const order = await Order.findOne({ _id: id, paymentStatus: "paid", status: { $ne: "cancelled" } }).lean();
  if (!order) return;
  await Promise.all([
    onSuccessfulPurchase({ orderId: String(id) }),
    notifyOrderPaid({
      orderId: id, userId: attempt.user, amount: order.finalPrice,
      gateway: order.gatewayPaidAmount ? (order.walletPaidAmount ? "mixed" : "zarinpal") : "wallet",
      walletAmount: order.walletPaidAmount, gatewayAmount: order.gatewayPaidAmount,
    }),
    notifyLowInventory(attempt.snapshot.items.map((item) => String(item.product)), String(id)),
    smsProductOrderPaid(order),
  ]);
  const loyalty = await Order.exists({ _id: id, loyaltyProcessedAt: { $type: "date" } });
  if (loyalty) {
    await HybridCheckout.updateOne({ _id: id, effectsCompletedAt: null }, { $set: { effectsCompletedAt: new Date() }, $unset: { nextEffectsAt: 1 } });
  }
}

export async function recoverHybridCheckouts() {
  const now = new Date();
  let failures = 0;
  const failed = (error: unknown) => { failures++; reportEffectsFailure(error); };
  const expiredAttempts = await HybridCheckout.find({ status: { $in: activeStates }, expiresAt: { $lte: now } })
    .sort({ expiresAt: 1 }).select("_id").limit(30).lean();
  for (const attempt of expiredAttempts) await resolveUnfulfilled(attempt._id, "expired", true).catch(failed);
  const transitioning = await HybridCheckout.find({
    status: { $in: [...activeStates, "released"] }, gatewayVerifiedAt: { $type: "date" },
  }).sort({ gatewayVerifiedAt: 1 }).select("_id").limit(30).lean();
  for (const attempt of transitioning) await settleVerified(attempt._id).catch(failed);
  const effects = await HybridCheckout.find({
    status: "completed", nextEffectsAt: { $lte: now }, effectsCompletedAt: null,
  }).sort({ nextEffectsAt: 1 }).select("_id").limit(30).lean();
  for (const attempt of effects) {
    await HybridCheckout.updateOne({ _id: attempt._id, effectsCompletedAt: null },
      { $set: { nextEffectsAt: new Date(Date.now() + 60_000) } });
    await runHybridEffects(attempt._id).catch(failed);
  }
  return { expired: expiredAttempts.length, verified: transitioning.length, followUps: effects.length, failures };
}

export async function refundCancelledOrder(orderId: string, performedBy: string, set: Record<string, unknown>) {
  return runCatalogTransaction(async (session) => {
    const order = await Order.findOneAndUpdate({
      _id: orderId, paymentStatus: "paid", status: { $ne: "cancelled" },
    }, { $set: set }, { session, returnDocument: "after" });
    if (!order) return null;
    if (!order.user || !Number.isSafeInteger(order.finalPrice) || order.finalPrice < 0) {
      throw new Error("ORDER_REFUND_REQUIRES_REVIEW");
    }

    const userId = String(order.user);
    const refundKey = "refund:" + orderId;
    if (await WalletTransaction.exists({ idempotencyKey: refundKey }).session(session)) {
      throw new Error("ORDER_REFUND_ALREADY_RECORDED");
    }
    const attempt = order.walletReservationId ? await findAttempt(order.walletReservationId, session) : null;
    if (order.walletReservationId && (
      !attempt || attempt.status !== "completed" || String(attempt.user) !== userId
      || productTender(attempt).wallet !== order.walletPaidAmount || productTender(attempt).gateway !== order.gatewayPaidAmount
      || productTender(attempt).total !== order.finalPrice
    )) throw new Error("HYBRID_REFUND_ATTEMPT_MISSING");

    const inventory = [...orderInventoryLines(order.items)];
    const recorded = order.inventoryDebitedPhysicalProducts;
    const legacyGatewayDebit = !recorded && order.paymentGateway === "zarinpal" && order.paymentAuthority && inventory.length > 0
      && await PosCatalogChange.countDocuments({
        idempotencyKey: { $in: inventory.map(([key]) => `zarinpal:${order.paymentAuthority}:decrement:${key}`) },
      }).session(session) === inventory.length;
    if (recorded || attempt || legacyGatewayDebit) {
      const physicalIds = new Set((recorded ?? await Product.find({
        _id: { $in: inventory.map(([, item]) => item.productId) },
        isDigital: { $ne: true }, isOnlineGame: { $ne: true },
      }).distinct("_id").session(session)).map(String));
      await adjustProductInventoriesWithCatalogChange(inventory.flatMap(([key, item]) =>
        physicalIds.has(item.productId) ? [{
          productId: item.productId, variantId: item.variantId, quantityDelta: item.quantity,
          source: "system" as const, idempotencyKey: "order-restock:" + orderId + ":" + key,
        }] : []), { session });
    }

    const debits = !attempt ? await WalletTransaction.find({
      user: userId, "ref.kind": "Order", "ref.item": order._id, type: "payment", status: "completed",
    }).select("amount meta.creditSources").limit(2).session(session).lean() : [];
    const walletTender = order.paymentGateway === "wallet"
      && (order.walletPaidAmount == null || order.walletPaidAmount === order.finalPrice)
      && (order.gatewayPaidAmount == null || order.gatewayPaidAmount === 0) ? order.finalPrice
      : order.paymentGateway === "mixed" && Number.isSafeInteger(order.walletPaidAmount)
        && Number.isSafeInteger(order.gatewayPaidAmount) && order.walletPaidAmount > 0
        && order.gatewayPaidAmount > 0 && order.walletPaidAmount + order.gatewayPaidAmount === order.finalPrice
        ? order.walletPaidAmount : null;
    const legacyDebit = debits.length === 1 && debits[0].amount === walletTender ? debits[0] : null;
    const gatewayOnly = order.paymentGateway === "zarinpal" && !debits.length
      && (order.walletPaidAmount == null || order.walletPaidAmount === 0)
      && (order.gatewayPaidAmount == null || order.gatewayPaidAmount === order.finalPrice);
    const legacySources = legacyDebit?.meta?.creditSources;
    const validSources = (value: unknown): value is WalletCreditBucket[] => Array.isArray(value) && value.every(
      (bucket) => bucket && Number.isSafeInteger(bucket.amount) && bucket.amount >= 0
        && bucket.expiresAt instanceof Date && Number.isFinite(bucket.expiresAt.getTime()),
    );
    const verifiedLegacySources = validSources(legacySources)
      && legacySources.reduce((sum, bucket) => sum + bucket.amount, 0) <= (walletTender ?? 0);
    const unverifiedWalletSources = !attempt && !gatewayOnly && !verifiedLegacySources;
    let remainingProductWallet = attempt ? productTender(attempt).wallet : 0;
    const sources = attempt ? attempt.credits.flatMap((credit) => {
      const amount = Math.min(remainingProductWallet, credit.amount);
      remainingProductWallet -= amount;
      return amount ? [{ ...credit, amount }] : [];
    }) : (verifiedLegacySources ? legacySources : []);
    const now = new Date();
    const items: LoyaltyReviewItem[] = [];
    if (!validSources(sources)) {
      throw new Error("ORDER_REFUND_SOURCE_MISMATCH");
    }
    const expired = sources.reduce((sum, bucket) => bucket.expiresAt <= now ? sum + bucket.amount : sum, 0);
    const usable = sources.filter((bucket) => bucket.expiresAt > now);
    if (sources.reduce((sum, bucket) => sum + bucket.amount, 0) > (attempt?.walletAmount ?? walletTender ?? 0)) {
      throw new Error("ORDER_REFUND_SOURCE_MISMATCH");
    }

    if (unverifiedWalletSources) {
      items.push({ kind: "refund_source", reason: "missing_attribution", unit: "toman", awarded: order.finalPrice, recovered: 0 });
    }
    const refundBase = unverifiedWalletSources ? 0 : order.finalPrice - expired;
    const livePromotional = usable.reduce((total, bucket) => total + bucket.amount, 0);
    const cashbackRecovered = await recoverCashbackFromRefund(order, refundBase - livePromotional, now, session, items);
    const amount = refundBase - cashbackRecovered;
    if (!Number.isSafeInteger(amount) || amount < 0) throw new Error("ORDER_REFUND_AMOUNT_INVALID");

    if (amount > 0) {
      const wallet = attempt?.wallet
        ? await Wallet.findOne({ _id: attempt.wallet, user: userId }).session(session)
        : await getOrCreateWallet(userId, session);
      if (!wallet || !Number.isSafeInteger(wallet.balance) || wallet.balance < 0
        || !Number.isSafeInteger(wallet.balance + amount)) throw new Error("ORDER_REFUND_WALLET_UNAVAILABLE");
      let sourceRoom = amount;
      const credits = usable.flatMap((bucket) => {
        const restored = Math.min(sourceRoom, bucket.amount);
        sourceRoom -= restored;
        return restored ? [{ ...bucket, amount: restored }] : [];
      });
      const balanceBefore = wallet.balance;
      wallet.balance += amount;
      wallet.version += 1;
      wallet.expiringCredits.push(...credits);
      await wallet.save({ session });
      const [transaction] = await WalletTransaction.create([{
        wallet: wallet._id, user: userId, type: "refund", status: "completed",
        amount, balanceAfter: wallet.balance, idempotencyKey: refundKey, ref: { kind: "Order", item: orderId },
        reservationId: attempt?._id, performedBy, description: "بازگشت وجه سفارش لغوشده",
      }], { session });
      await WalletLog.create([{
        wallet: wallet._id, user: userId, action: "credit_refund", success: true, amount,
        balanceBefore, balanceAfter: wallet.balance, walletVersion: wallet.version, performedBy, transaction: transaction._id,
        context: { expiredAmount: expired, cashbackRecovered, reservationId: attempt?._id },
      }], { session });
    }
    order.walletRefundedAmount = amount;
    order.walletRefundedAt = now;
    order.cashbackRecoveredAmount = cashbackRecovered;
    await reverseOrderLoyalty(order, now, session, items);
    order.set("loyaltyReversal", { reversedAt: now, reviewPending: items.length > 0, items });
    order.set("loyaltyProcessingToken", undefined);
    order.set("loyaltyProcessingStartedAt", undefined);
    order.set("loyaltyProcessingExpiresAt", undefined);
    await order.save({ session });
    if (attempt?.snapshot.shipping?.freeReason === "spin_reward" && attempt.snapshot.spinShippingRewardId) {
      await SpinHistory.updateOne({
        _id: attempt.snapshot.spinShippingRewardId, shippingReservation: attempt._id, shippingUsedAt: { $ne: null },
      }, { $unset: { shippingReservation: 1, shippingUsedAt: 1 } }, { session });
    }
    await releaseCoupon(orderId, session, now);
    if (attempt) await HybridCheckout.updateOne({ _id: attempt._id },
      { $set: { effectsCompletedAt: now }, $unset: { nextEffectsAt: 1 } }, { session });
    return order;
  });
}

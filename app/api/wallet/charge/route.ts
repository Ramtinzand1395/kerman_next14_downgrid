import { createHash, randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { z } from "zod";
import { accountMutationIsSameOrigin } from "@/lib/account-email";
import { fail, ok, parseBody, requireUser, withRateLimit } from "@/lib/loyalty/api";
import { getOrCreateWallet } from "@/lib/loyalty/wallet.service";
import {
  callWalletGateway, WALLET_AUTHORITY, walletCallbackUrl, walletMerchant, walletStartPay, walletTomanToRial,
} from "@/lib/loyalty/wallet-zarinpal";
import WalletTransaction from "@/model/Loyalty Club/WalletTransaction";
import TempPayment from "@/model/TempPayment";
import { historicalPaymentReview } from "@/lib/historical-payment-review.mjs";
import { chargeWalletSchema } from "@/validations/loyalty.validation";

const schema = chargeWalletSchema.extend({ requestId: z.uuid() }).strict();
const leaseDurationMs = 45_000;
const errorResponse = (message: string, status: number, code: string, retryable = false) =>
  fail(message, status, { code, retryable });

export async function POST(req: Request) {
  try {
    if (!accountMutationIsSameOrigin(req)) return errorResponse("درخواست نامعتبر است.", 403, "INVALID_ORIGIN");
    const auth = await requireUser();
    if ("error" in auth) return auth.error;
    const { data, error } = await parseBody(req, schema);
    if (error) return error;
    if (!data) return errorResponse("درخواست نامعتبر است.", 400, "INVALID_INPUT");

    const merchant = walletMerchant();
    const callbackUrl = walletCallbackUrl();
    if (!merchant || !callbackUrl) return errorResponse("درگاه پرداخت پیکربندی نشده است.", 503, "GATEWAY_CONFIG", true);
    const { amount, requestId } = data;
    const key = "charge:v2:" + auth.userId + ":" + requestId;
    const id = new mongoose.Types.ObjectId(createHash("sha256").update(key).digest("hex").slice(0, 24));
    const scope = { _id: id, user: auth.userId, type: "charge", idempotencyKey: key };
    const existing = await WalletTransaction.findOne(scope).lean();
    if (existing && historicalPaymentReview()?.walletChargeIds.includes(String(existing._id))) {
      return errorResponse("درخواست شارژ قبلی در حال بررسی است.", 409, "CHARGE_UNDER_REVIEW");
    }

    if (existing && (existing.amount !== amount || existing.chargeInitiation?.merchantFingerprint !== merchant.fingerprint)) {
      return errorResponse("اطلاعات این درخواست شارژ تغییر کرده است.", 409, "CHARGE_CONFLICT");
    }
    if (existing?.status === "completed") return ok({ completed: true });
    if (existing && existing.status !== "pending") {
      return errorResponse("درخواست قبلی پایان یافته است. دوباره تلاش کنید.", 409, "CHARGE_ENDED");
    }
    if (existing?.gateway?.authority) {
      const authority = existing.gateway.authority;
      if (!WALLET_AUTHORITY.test(authority) || !await TempPayment.exists({
        authority, purpose: "wallet_charge", userId: auth.userId, walletTransaction: id,
      })) throw new Error("WALLET_AUTHORITY_MISMATCH");
      return ok({ paymentUrl: walletStartPay(authority), authority });
    }
    if (existing?.chargeInitiation?.leaseUntil > new Date()) {
      return errorResponse("درخواست شارژ در حال ثبت است. کمی بعد دوباره تلاش کنید.", 409, "CHARGE_IN_PROGRESS", true);
    }
    const limited = withRateLimit("wallet-charge:" + auth.userId, { limit: 5, windowMs: 10 * 60_000 });
    if (limited) return limited;

    const wallet = await getOrCreateWallet(auth.userId);
    if (wallet.isActive === false) return errorResponse("کیف پول غیرفعال است.", 409, "WALLET_INACTIVE", true);
    await TempPayment.init();

    // The ledger row is the durable intent. Only its current lease holder can
    // persist an authority, and an unpersisted authority is never returned.
    const leaseId = randomUUID();
    const now = new Date();
    const claim = {
      ...scope, amount, status: "pending", "gateway.authority": null,
      "chargeInitiation.merchantFingerprint": merchant.fingerprint,
      $or: [{ "chargeInitiation.leaseUntil": null }, { "chargeInitiation.leaseUntil": { $lte: now } }],
    };
    try {
      await WalletTransaction.updateOne(claim, {
        $setOnInsert: {
          wallet: wallet._id, description: "شارژ کیف پول",
          "gateway.provider": "zarinpal",
        },
        $set: {
          "chargeInitiation.leaseId": leaseId,
          "chargeInitiation.leaseUntil": new Date(now.getTime() + leaseDurationMs),
        },
      }, { upsert: true, setDefaultsOnInsert: false });
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === 11000)) throw error;
      return errorResponse("درخواست شارژ در حال ثبت است. کمی بعد دوباره تلاش کنید.", 409, "CHARGE_IN_PROGRESS", true);
    }

    const leased = { ...scope, status: "pending", "gateway.authority": null, "chargeInitiation.leaseId": leaseId };
    const release = { "chargeInitiation.leaseId": 1, "chargeInitiation.leaseUntil": 1 };
    const gatewayAmount = walletTomanToRial(amount);
    const gateway = await callWalletGateway("request", {
      merchant_id: merchant.id, amount: gatewayAmount, currency: "IRR", callback_url: callbackUrl,
      description: "شارژ کیف پول کرمان آتاری",
    }).catch(() => null);
    const authority = gateway?.data?.authority;
    if (!gateway?.ok || gateway.code !== 100 || gateway.data?.code !== 100 || typeof authority !== "string" || !WALLET_AUTHORITY.test(authority)) {
      const rejected = typeof gateway?.code === "number" && gateway.code < 0;
      await WalletTransaction.updateOne(leased, {
        $unset: release, ...(rejected ? { $set: { status: "failed" } } : {}),
      });
      return errorResponse("اتصال به درگاه پرداخت برقرار نشد؛ دوباره تلاش کنید.", 502,
        rejected ? "GATEWAY_REJECTED" : "GATEWAY_UNAVAILABLE", !rejected);
    }

    await mongoose.connection.transaction(async (session) => {
      const updated = await WalletTransaction.updateOne(leased, {
        $set: { "gateway.authority": authority }, $unset: release,
      }, { session });
      if (!updated.matchedCount) throw new Error("WALLET_CHARGE_LEASE_EXPIRED");
      await TempPayment.create([{
        authority, userId: auth.userId, purpose: "wallet_charge", walletTransaction: id,
        gatewayAmount, totalPrice: amount, finalPrice: amount, status: "initiated",
      }], { session, ordered: true });
    }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
    return ok({ paymentUrl: walletStartPay(authority), authority });
  } catch (error) {
    console.error("[wallet-charge] initiation failed", error instanceof Error ? error.name : "unknown");
    return errorResponse("ثبت شارژ انجام نشد؛ چند لحظه دیگر دوباره تلاش کنید.", 503, "CHARGE_PERSISTENCE_FAILED", true);
  }
}

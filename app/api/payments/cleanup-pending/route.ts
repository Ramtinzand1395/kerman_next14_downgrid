import { randomUUID, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { recoverHybridCheckouts } from "@/lib/hybrid-checkout";
import dbConnect from "@/lib/mongodb";
import TempPayment from "@/model/TempPayment";
import { historicalPaymentReview } from "@/lib/historical-payment-review.mjs";

export const dynamic = "force-dynamic";
const leaseDurationMs = 10 * 60_000;

function isAuthorized(req: Request) {
  const secret = process.env.CRON_SECRET;
  const authorization = req.headers.get("authorization");
  const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : req.headers.get("x-cron-token");
  if (!secret || !token) return false;
  const supplied = Buffer.from(token);
  const expected = Buffer.from(secret);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

async function handler(req: Request) {
  if (!isAuthorized(req)) return NextResponse.json({ success: false }, { status: 401 });
  const owner = randomUUID();
  try {
    const mongoose = await dbConnect();
    const leases = mongoose.connection.db!.collection<{ _id: string; owner: string; expiresAt: Date }>("jobleases");
    const now = new Date();
    const id = "payment-cleanup";
    try {
      await leases.updateOne({ _id: id, expiresAt: { $lte: now } },
        { $set: { owner, expiresAt: new Date(now.getTime() + leaseDurationMs) } }, { upsert: true, writeConcern: { w: "majority" } });
    } catch (error) {
      if ((error as { code?: number })?.code === 11000) return NextResponse.json({ success: false, busy: true }, { status: 409 });
      throw error;
    }

    try {
      const legacyOrders = { $nin: ["wallet_charge", "hybrid_checkout", "appointment_checkout"] };
      const historicalReview = historicalPaymentReview();
      const activePayments = historicalReview?.tempPaymentIds.length ? { _id: { $nin: historicalReview.tempPaymentIds } } : {};
      // Keep exposed authorities available for late verification. The failed
      // TTL only applies when failedAt is a date.
      const failed = await TempPayment.updateMany({
        ...activePayments, status: "initiated", expiresAt: { $lte: now }, purpose: legacyOrders,
      }, { $set: { status: "failed", failedAt: null } });
      const review = await TempPayment.updateMany({
        ...activePayments, status: "paid_pending", expiresAt: { $lte: now }, purpose: legacyOrders,
      }, { $set: { status: "refund_required" } });
      const hybrid = await recoverHybridCheckouts();
      const result = { failedMatched: failed.matchedCount, refundMatched: review.matchedCount, hybrid };
      console.info(JSON.stringify({ event: "payment.cleanup", ...result }));
      return NextResponse.json({ success: hybrid.failures === 0, ...result }, { status: hybrid.failures ? 503 : 200 });
    } finally {
      await leases.deleteOne({ _id: id, owner }, { writeConcern: { w: "majority" } });
    }
  } catch (error) {
    console.error("[payment-cleanup] reconciliation failed", error instanceof Error ? error.name : "unknown");
    return NextResponse.json({ success: false }, { status: 503 });
  }
}

export const GET = handler;
export const POST = handler;

import { recoverHybridCheckouts } from "@/lib/hybrid-checkout";
import dbConnect from "@/lib/mongodb";
import TempPayment from "@/model/TempPayment";
import { NextRequest, NextResponse } from "next/server";

function isAuthorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  // Vercel Cron با GET + Authorization: Bearer صدا می‌زند
  const bearer = req.headers.get("authorization");
  if (bearer === `Bearer ${secret}`) return true;
  return req.headers.get("x-cron-token") === secret;
}

async function handler(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 },
    );
  }

  await dbConnect();
  const now = new Date();
  const failedResult = await TempPayment.updateMany(
    {
      status: "initiated",
      expiresAt: { $lte: now },
      purpose: { $ne: "hybrid_checkout" },
    },
    {
      $set: {
        status: "failed",
        failedAt: now,
      },
    },
  );

  const refundResult = await TempPayment.updateMany(
    {
      status: "paid_pending",
      expiresAt: { $lte: now },
      purpose: { $ne: "hybrid_checkout" },
    },
    {
      $set: {
        status: "refund_required",
      },
    },
  );

  const hybrid = await recoverHybridCheckouts();

  console.info(
    JSON.stringify({
      event: "payment.cleanup.expired",
      failedMatched: failedResult.matchedCount,
      failedModified: failedResult.modifiedCount,
      refundMatched: refundResult.matchedCount,
      refundModified: refundResult.modifiedCount,
    }),
  );

  return NextResponse.json({
    success: true,
    hybrid,
    failedMatched: failedResult.matchedCount,
    failedModified: failedResult.modifiedCount,
    refundMatched: refundResult.matchedCount,
    refundModified: refundResult.modifiedCount,
  });
}

export async function GET(req: NextRequest) {
  return handler(req);
}

export async function POST(req: NextRequest) {
  return handler(req);
}

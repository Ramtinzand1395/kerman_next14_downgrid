import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { MongoClient, ObjectId } from "mongodb";
import { validatePaymentDrain } from "./verify-pinned-fallback.mjs";
import { inspectChargeLinks } from "./reconcile-owner-wallet-test-charges.mjs";

export async function checkHistoricalPaymentReview(db, review, now = new Date()) {
  const tempIds = review.tempPaymentIds.map((id) => new ObjectId(id));
  const chargeIds = review.walletChargeIds.map((id) => new ObjectId(id));
  const payments = db.collection("temppayments");
  const charges = db.collection("wallettransactions");
  if (tempIds.length && (await payments.indexes()).some((index) => index.expireAfterSeconds !== undefined
    && (Object.keys(index.key).length !== 1 || index.key.failedAt !== 1))) {
    throw new Error("Unrecognized payment expiration index");
  }
  if (chargeIds.length && (await charges.indexes()).some((index) => index.expireAfterSeconds !== undefined)) {
    throw new Error("Unrecognized wallet charge expiration index");
  }
  const [retainedPayments, retainedCharges, livePayment, liveCharge] = await Promise.all([
    payments.countDocuments({ _id: { $in: tempIds },
      purpose: { $nin: ["wallet_charge", "hybrid_checkout"] },
      status: { $in: ["initiated", "failed"] }, failedAt: null,
      createdAt: { $lt: now },
      $or: [{ expiresAt: null }, { expiresAt: { $lte: now } }],
    }),
    charges.find({ _id: { $in: chargeIds }, type: "charge", status: "pending", createdAt: { $lt: now } }, {
      projection: { user: 1, wallet: 1, idempotencyKey: 1, gateway: 1, chargeInitiation: 1, balanceAfter: 1,
        "ref.item": 1, reservationId: 1 },
    }).toArray(),
    payments.findOne({ _id: { $nin: tempIds }, status: { $in: ["initiated", "paid_pending", "refund_required"] } },
      { projection: { _id: 1 } }),
    charges.findOne({ _id: { $nin: chargeIds }, type: "charge", status: "pending" }, { projection: { _id: 1 } }),
  ]);
  if (retainedPayments !== tempIds.length || retainedCharges.length !== chargeIds.length) {
    throw new Error("Historical review rows do not match the approved inactive local scope");
  }
  if (livePayment || liveCharge) throw new Error("Unresolved payment outside the approved historical review scope");
  for (const charge of retainedCharges) {
    const { ownedWallet, ...evidence } = await inspectChargeLinks(db, charge, charge.user, undefined, now);
    if (!ownedWallet || Object.values(evidence).some(Boolean)) throw new Error("Historical charge has conflicting local evidence");
  }
  return { retainedPayments, retainedCharges: retainedCharges.length };
}

async function main() {
  // The verifier runs first and checks the protected approval and runtime scope.
  const review = validatePaymentDrain(JSON.parse(await readFile(process.argv[2], "utf8")));
  if (!review) return;
  const uri = new URL(process.env.MONGODB_URI);
  if (uri.protocol !== "mongodb+srv:" || uri.host !== process.argv[3] || uri.pathname !== "/test") {
    throw new Error("Wrong audit database");
  }
  const client = new MongoClient(uri.href, { readConcern: { level: "majority" }, serverSelectionTimeoutMS: 10_000 });
  try { console.log(JSON.stringify(await checkHistoricalPaymentReview(client.db("test"), review))); }
  finally { await client.close(); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(() => {
    console.error("Historical payment review preflight failed. Review the private scope and audit database access.");
    process.exitCode = 1;
  });
}

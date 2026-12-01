import { MongoClient } from "mongodb";
import { inspectIndexTarget, readinessIndexes } from "./payment-readiness-indexes.mjs";

if (process.argv.length !== 2) throw new Error("This audit only supports read-only execution");
if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is required");
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
const money = (field) => ({
  $let: { vars: { n: { $convert: { input: "$" + field, to: "double", onError: -1, onNull: -1 } } }, in: {
    $and: [{ $isNumber: "$" + field }, { $gte: ["$$n", 0] }, { $lte: ["$$n", Number.MAX_SAFE_INTEGER] },
      { $eq: ["$$n", { $trunc: "$$n" }] }],
  } },
});
try {
  await client.connect();
  const db = client.db();
  const topology = await db.command({ hello: 1 });
  const collections = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((row) => row.name));
  const count = (name, filter) => db.collection(name).countDocuments(filter, { maxTimeMS: 60_000 });
  const indexSpecs = [
    ["wallets", { user: 1 }, true],
    ["wallettransactions", { idempotencyKey: 1 }, true],
    ["temppayments", { authority: 1 }, true],
    ["temppayments", { userId: 1, idempotencyKey: 1 }, true, { idempotencyKey: { $type: "string" } }],
    ["orders", { paymentAuthority: 1 }, true, undefined, true, "unique_payment_authority"],
    ["orders", { clientRequestKey: 1 }, true, undefined, true],
    ["orders", { trackingCode: 1 }, true, undefined, true],
    ["orders", { invoiceNumber: 1 }, true, undefined, true],
    ["couponusages", { order: 1 }, true, undefined, false, "unique_coupon_usage_order"],
    ["couponusages", { coupon: 1, user: 1, usageSlot: 1 }, true, { releasedAt: null, usageSlot: { $type: "number" } }],
    ["hybridcheckouts", { refundReference: 1 }, true, { refundReference: { $type: "string" } }],
    ["hybridcheckouts", { status: 1, expiresAt: 1 }, false],
    ["hybridcheckouts", { status: 1, nextEffectsAt: 1 }, false],
    ["poscatalogchanges", { idempotencyKey: 1 }, true, { idempotencyKey: { $type: "string" } }],
    ["notifications", { deduplicationKey: 1 }, true, { deduplicationKey: { $type: "string" } }],
    ["supportconversations", { legacyContactMessageId: 1 }, true, { legacyContactMessageId: { $type: "objectId" } }],
    ["supportmessages", { legacyContactMessageId: 1 }, true, { legacyContactMessageId: { $type: "objectId" } }],
    ["users", { verifiedEmailKey: 1 }, true, { verifiedEmailKey: { $type: "string" } }],
    ["users", { googleSubject: 1 }, true, { googleSubject: { $type: "string" } }],
  ];
  const indexResults = [];
  for (const [name, key, unique, partial, sparse, requiredName] of indexSpecs) {
    const indexes = collections.has(name) ? await db.collection(name).indexes() : [];
    if (requiredName) {
      const [, , options] = readinessIndexes.find(([, , target]) => target.name === requiredName);
      const target = inspectIndexTarget(indexes, key, options);
      indexResults.push({ collection: name, fields: Object.keys(key), present: target.action === "present",
        requiredName, canonicalPresent: target.action === "present" && target.name === requiredName,
        ...(target.action === "present" ? { actualName: target.name } : {}),
      });
      continue;
    }
    const found = indexes.some((index) => JSON.stringify(index.key) === JSON.stringify(key)
      && Boolean(index.unique) === unique && (!sparse || index.sparse === true)
      && (!partial || JSON.stringify(index.partialFilterExpression) === JSON.stringify(partial)));
    indexResults.push({ collection: name, fields: Object.keys(key), present: found });
  }
  const ttl = collections.has("emaillinkchallenges") ? await db.collection("emaillinkchallenges").indexes() : [];
  const splitRows = { $or: [{ paymentGateway: "mixed" }, { walletPaidAmount: { $exists: true } }, { gatewayPaidAmount: { $exists: true } }] };
  const review = {
    invalidWalletBalances: await count("wallets", { $expr: { $not: [money("balance")] } }),
    invalidLedgerAmounts: await count("wallettransactions", { $expr: { $not: [money("amount")] } }),
    invalidRecordedSplits: await count("orders", { $and: [splitRows, { $expr: { $not: [{ $and: [
      money("finalPrice"), money("walletPaidAmount"), money("gatewayPaidAmount"),
      { $eq: ["$finalPrice", { $add: [
        { $convert: { input: "$walletPaidAmount", to: "double", onError: -1, onNull: -1 } },
        { $convert: { input: "$gatewayPaidAmount", to: "double", onError: -1, onNull: -1 } },
      ] }] },
    ] }] } }] }),
    invalidGatewaySnapshots: await count("temppayments", { purpose: { $nin: ["hybrid_checkout"] }, $expr: { $not: [{ $and: [
      money("finalPrice"), money("gatewayAmount"),
      { $eq: ["$gatewayAmount", { $multiply: [{ $convert: { input: "$finalPrice", to: "double", onError: -1, onNull: -1 } }, 10] }] },
    ] }] } }),
    legacyWalletOrdersUnpaid: await count("orders", { paymentGateway: "wallet", paymentStatus: "unpaid" }),
    legacyStandaloneMarkedWallets: await count("wallets", { "appliedCreditKeys.0": { $exists: true } }),
    awaitingGateway: await count("hybridcheckouts", { status: { $in: ["reserved", "awaiting_gateway"] } }),
    externalRefundReview: await count("hybridcheckouts", { status: { $in: ["refund_required", "refunded"] } }),
    legacyGatewayRefundReview: await count("temppayments", { status: { $in: ["paid_pending", "refund_required"] },
      purpose: { $nin: ["hybrid_checkout", "wallet_charge"] } }),
  };
  console.log(JSON.stringify({
    mode: "read-only", replicaSet: Boolean(topology.setName),
    emailChallengeTtl: ttl.some((index) => index.key?.expiresAt === 1 && index.expireAfterSeconds === 0),
    indexes: indexResults, review,
  }, null, 2));
} catch (error) {
  console.error("Payment readiness audit failed", error instanceof Error ? error.name : "unknown");
  process.exitCode = 1;
} finally {
  await client.close();
}

import assert from "node:assert/strict";
import test from "node:test";
import { MongoClient, ObjectId } from "mongodb";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { inspectGateway, inspectOwner } from "./scripts/inspect-payment-reconciliation.mjs";
import { reviewOwnerTestCharges, validateChargeManifest } from "./scripts/reconcile-owner-wallet-test-charges.mjs";

test("private inspection and exact reconciliation guards on a local replica set", {
  skip: process.env.PAYMENT_RECONCILIATION_LOCAL_TESTS !== "true", timeout: 60_000,
}, async (t) => {
  const replica = await MongoMemoryReplSet.create({ replSet: { ip: "127.0.0.1", count: 1 } });
  const client = new MongoClient(replica.getUri("reconciliation_inspection"));
  t.after(async () => { await client.close(); await replica.stop(); });
  await client.connect();
  const db = client.db();
  const now = new Date();
  const createdAt = new Date(now - 3 * 86_400_000);
  const updatedAt = new Date(now - 2 * 86_400_000);
  const ownerId = new ObjectId();
  const wallet = new ObjectId();
  const syntheticAuthority = "synthetic-private-authority";
  const syntheticReference = "synthetic-private-reference";
  await db.collection("users").insertOne({ _id: ownerId, mobile: "synthetic-private-mobile" });
  await db.collection("wallets").insertOne({ _id: wallet, user: ownerId, balance: 123 });
  const rows = Array.from({ length: 5 }, (_, i) => ({
    _id: new ObjectId(), user: ownerId, wallet, type: "charge", amount: 100_000, status: "pending",
    createdAt, updatedAt, idempotencyKey: "test-" + i,
  }));
  await db.collection("wallettransactions").insertMany(rows);
  await db.collection("temppayments").insertOne({ userId: ownerId, status: "initiated", authority: syntheticAuthority,
    purpose: "order", gatewayAmount: 125_000, createdAt, updatedAt });
  const order = await db.collection("orders").insertOne({ user: ownerId, paymentStatus: "paid",
    paymentAuthority: syntheticAuthority, paymentRefId: syntheticReference, finalPrice: 12_500, createdAt });
  const read = (inspect) => client.withSession({ snapshot: true }, inspect);
  const selection = { ownerId: String(ownerId), transactionIds: rows.slice(0, 4).map((row) => String(row._id)) };
  assert.equal((await read((s) => inspectOwner(db, { ownerId: String(ownerId) }, s, now))).summary.matched, 5);
  const { report: draft, summary } = await read((s) => inspectOwner(db, selection, s, now));
  assert.deepEqual(summary, { matched: 4, locallyEligible: 4, totalToman: 400_000, merchantEvidencePending: true });
  assert.equal(draft.charges[0].expectedCreatedAt, createdAt.toISOString());
  assert.throws(() => validateChargeManifest(draft, now), /missing_or_invalid_gateway_evidence/);
  for (const [i, row] of draft.charges.entries()) Object.assign(row, {
    gatewayFinding: "no_successful_or_settleable_payment", checkedAt: now.toISOString(), evidenceRef: "TEST-" + i,
  });
  validateChargeManifest(draft, now);
  const gateway = await read((s) => inspectGateway(db, s, now));
  assert.equal(gateway.summary.initiatedToman, "12500");
  assert.deepEqual(gateway.report.initiatedRequests[0].matchingPaidOrderIds, [String(order.insertedId)]);
  assert.doesNotMatch(JSON.stringify(gateway), /synthetic-private/);

  const payment = await db.collection("temppayments").insertOne({ userId: ownerId, idempotencyKey: rows[0].idempotencyKey });
  await assert.rejects(read((s) => inspectOwner(db, selection, s, now)), /owner_charge_evidence_conflict/);
  await assert.rejects(reviewOwnerTestCharges(db, draft, { now }), /charge_has_payment_record/);
  await db.collection("temppayments").deleteOne({ _id: payment.insertedId });
  const log = await db.collection("walletlogs").insertOne({ transaction: rows[0]._id, success: true, action: "credit_charge" });
  await assert.rejects(reviewOwnerTestCharges(db, draft, { now }), /charge_has_wallet_settlement_log/);
  await db.collection("walletlogs").deleteOne({ _id: log.insertedId });
  const apply = () => client.withSession((session) => session.withTransaction(
    () => reviewOwnerTestCharges(db, draft, { session, approval: "TEST-CHANGE", now }),
    { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } },
  ));
  assert.equal((await apply()).eligible, 4);
  assert.equal((await apply()).alreadyReconciled, 4);
  assert.equal((await db.collection("wallets").findOne({ _id: wallet })).balance, 123);
  assert.equal((await db.collection("orders").findOne({ _id: order.insertedId })).paymentStatus, "paid");
  assert.equal(await db.collection("wallettransactions").countDocuments({ status: "pending" }), 1);
});

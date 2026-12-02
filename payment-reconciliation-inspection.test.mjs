import assert from "node:assert/strict";
import test from "node:test";
import { MongoClient, ObjectId } from "mongodb";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { inspectGateway, inspectOwner } from "./scripts/inspect-payment-reconciliation.mjs";
import { reviewOwnerTestCharges, validateChargeManifest } from "./scripts/reconcile-owner-wallet-test-charges.mjs";
import { auditFinancialReconciliation } from "./scripts/audit-financial-reconciliation.mjs";
import { checkHistoricalPaymentReview } from "./scripts/check-historical-payment-review.mjs";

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
  const secondOwner = new ObjectId();
  const secondWallet = new ObjectId();
  const syntheticAuthority = "synthetic-private-authority";
  const syntheticReference = "synthetic-private-reference";
  await db.collection("users").insertMany([{ _id: ownerId, mobile: "synthetic-private-mobile" }, { _id: secondOwner }]);
  await db.collection("wallets").insertMany([
    { _id: wallet, user: ownerId, balance: 123 }, { _id: secondWallet, user: secondOwner, balance: 456 },
  ]);
  const rows = Array.from({ length: 5 }, (_, i) => ({
    _id: new ObjectId(), user: i === 2 || i === 3 ? secondOwner : ownerId,
    wallet: i === 2 || i === 3 ? secondWallet : wallet, type: "charge", amount: 100_000, status: "pending",
    createdAt, updatedAt, idempotencyKey: "test-" + i,
  }));
  await db.collection("wallettransactions").insertMany(rows);
  const attempt = await db.collection("temppayments").insertOne({ userId: ownerId, status: "initiated", authority: syntheticAuthority,
    purpose: "order", gatewayAmount: 125_000, createdAt, updatedAt });
  const order = await db.collection("orders").insertOne({ user: ownerId, paymentStatus: "paid",
    paymentAuthority: syntheticAuthority, paymentRefId: syntheticReference, finalPrice: 12_500, createdAt });
  const read = (inspect) => client.withSession({ snapshot: true }, inspect);
  const ownerIds = [String(ownerId), String(secondOwner)];
  const selection = { ownerIds, charges: rows.slice(0, 4).map((row) => ({
    transactionId: String(row._id), ownerId: String(row.user),
  })) };
  assert.equal((await read((s) => inspectOwner(db, { ownerIds }, s, now))).summary.matched, 5);
  const { report: draft, summary } = await read((s) => inspectOwner(db, selection, s, now));
  assert.deepEqual(summary, { matched: 4, locallyEligible: 4, totalToman: 400_000, merchantEvidencePending: true });
  assert.equal(draft.charges[0].expectedCreatedAt, createdAt.toISOString());
  assert.throws(() => validateChargeManifest(draft, now), /missing_or_invalid_gateway_evidence/);
  for (const [i, row] of draft.charges.entries()) Object.assign(row, {
    gatewayFinding: "no_successful_or_settleable_payment", checkedAt: now.toISOString(), evidenceRef: "TEST-" + i,
  });
  validateChargeManifest(draft, now);
  const audit = (ownerManifest = draft) => auditFinancialReconciliation(client, db.databaseName, { ownerManifest, now });
  assert.equal((await audit()).ownerTestCharges.manifestMatches.amountToman, 400_000n);
  const swapped = structuredClone(draft);
  [swapped.charges[0].ownerId, swapped.charges[2].ownerId] = [swapped.charges[2].ownerId, swapped.charges[0].ownerId];
  await assert.rejects(read((s) => inspectOwner(db, swapped, s, now)), /owner_scope_changed_or_too_large/);
  await assert.rejects(reviewOwnerTestCharges(db, swapped, { now }), /charge_scope_or_gateway_conflict/);
  assert.equal((await audit(swapped)).ownerTestCharges.manifestMissingOrWrongOwner, 2);
  const wrongWallet = structuredClone(draft);
  wrongWallet.charges[0].walletId = String(secondWallet);
  await assert.rejects(reviewOwnerTestCharges(db, wrongWallet, { now }), /charge_scope_or_gateway_conflict/);
  await db.collection("wallets").updateOne({ _id: wallet }, { $set: { user: secondOwner } });
  await assert.rejects(read((s) => inspectOwner(db, selection, s, now)), /owner_charge_evidence_conflict/);
  await assert.rejects(reviewOwnerTestCharges(db, draft, { now }), /charge_scope_or_gateway_conflict/);
  await db.collection("wallets").updateOne({ _id: wallet }, { $set: { user: ownerId } });
  for (const change of [
    (m) => { m.charges[1].transactionId = m.charges[0].transactionId; },
    (m) => { delete m.charges[0].expectedCreatedAt; },
    (m) => { m.charges[0].amountToman++; m.charges[1].amountToman--; },
    (m) => { m.charges[0].ownerId = m.charges[2].ownerId; },
    (m) => { m.charges.pop(); },
    (m) => { m.charges.push(m.charges[0]); },
  ]) {
    const invalid = structuredClone(draft);
    change(invalid);
    assert.throws(() => validateChargeManifest(invalid, now), /invalid_charge_manifest/);
  }
  const gateway = await read((s) => inspectGateway(db, s, now));
  assert.equal(gateway.summary.initiatedToman, "12500");
  assert.deepEqual(gateway.report.initiatedRequests[0].matchingPaidOrderIds, [String(order.insertedId)]);
  assert.doesNotMatch(JSON.stringify(gateway), /synthetic-private/);

  const review = { tempPaymentIds: [String(attempt.insertedId)], walletChargeIds: rows.map((row) => String(row._id)) };
  assert.deepEqual(await checkHistoricalPaymentReview(db, review, now), { retainedPayments: 1, retainedCharges: 5 });
  await assert.rejects(checkHistoricalPaymentReview(db, { ...review, walletChargeIds: review.walletChargeIds.slice(0, 4) }, now),
    /outside the approved historical review scope/);
  assert.equal((await db.collection("temppayments").findOne({ _id: attempt.insertedId })).status, "initiated");

  const payment = await db.collection("temppayments").insertOne({ userId: ownerId, idempotencyKey: rows[0].idempotencyKey });
  await assert.rejects(read((s) => inspectOwner(db, selection, s, now)), /owner_charge_evidence_conflict/);
  await assert.rejects(reviewOwnerTestCharges(db, draft, { now }), /charge_has_payment_record/);
  await db.collection("temppayments").deleteOne({ _id: payment.insertedId });
  const log = await db.collection("walletlogs").insertOne({ transaction: rows[0]._id, success: true, action: "credit_charge" });
  await assert.rejects(reviewOwnerTestCharges(db, draft, { now }), /charge_has_wallet_settlement_log/);
  await assert.rejects(checkHistoricalPaymentReview(db, review, now), /conflicting local evidence/);
  await db.collection("walletlogs").deleteOne({ _id: log.insertedId });
  const apply = () => client.withSession((session) => session.withTransaction(
    () => reviewOwnerTestCharges(db, draft, { session, approval: "TEST-CHANGE", now }),
    { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } },
  ));
  const last = new ObjectId(draft.charges.at(-1).transactionId);
  await db.command({ collMod: "wallettransactions", validator: {
    $or: [{ _id: { $ne: last } }, { status: { $ne: "failed" } }],
  } });
  await assert.rejects(apply(), { code: 121 });
  assert.equal(await db.collection("wallettransactions").countDocuments({ status: "pending" }), 5);
  assert.equal(await db.collection("wallettransactions").countDocuments({ "meta.ownerTestChargeReconciliation": { $exists: true } }), 0);
  await db.command({ collMod: "wallettransactions", validator: {} });
  assert.equal((await apply()).eligible, 4);
  assert.equal((await apply()).alreadyReconciled, 4);
  assert.equal((await audit()).ownerTestCharges.manifestAlreadyMarked.count, 4);
  const marker = (await db.collection("wallettransactions").findOne({ _id: last })).meta.ownerTestChargeReconciliation;
  assert.equal(marker.originalUpdatedAt.toISOString(), updatedAt.toISOString());
  assert.equal((await db.collection("wallets").findOne({ _id: wallet })).balance, 123);
  assert.equal((await db.collection("wallets").findOne({ _id: secondWallet })).balance, 456);
  assert.equal((await db.collection("orders").findOne({ _id: order.insertedId })).paymentStatus, "paid");
  assert.equal(await db.collection("wallettransactions").countDocuments({ status: "pending" }), 1);
});

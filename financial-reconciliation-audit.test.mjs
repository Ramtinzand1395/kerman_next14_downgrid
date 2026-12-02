import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { MongoClient, ObjectId } from "mongodb";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { auditFinancialReconciliation, serializeFinancialAudit } from "./scripts/audit-financial-reconciliation.mjs";

test("snapshot unavailable fails closed or explicitly labels independent reads", async () => {
  const concerns = [];
  const db = { collection: () => ({ find: (_filter, options) => ({
    toArray() {
      concerns.push(options.readConcern?.level ?? "snapshot");
      if (options.session.snapshot) throw Object.assign(new Error("unsupported"), { code: 72 });
      return [];
    },
  }) }) };
  const client = {
    db: () => db,
    withSession: (options, run) => run ? run(options) : options({}),
  };
  await assert.rejects(auditFinancialReconciliation(client, "test"), { code: 72 });
  const report = await auditFinancialReconciliation(client, "test", { allowInconsistent: true });
  assert.equal(report.consistency, "independent_majority_reads");
  assert.equal(report.reliablePointInTime, false);
  assert.deepEqual(concerns, ["snapshot", "snapshot", ...Array(7).fill("majority")]);
});

test("replica-set financial audit only reads one snapshot and emits aggregates", {
  skip: process.env.FINANCIAL_AUDIT_LOCAL_TESTS !== "true", timeout: 120_000,
}, async () => {
  const mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, ip: "127.0.0.1" } });
  const uri = mongo.getUri("financial_audit_test");
  const client = new MongoClient(uri, { monitorCommands: true });
  try {
    const db = client.db();
    const user = new ObjectId(), wallet = new ObjectId(), unknownWallet = new ObjectId();
    const secondOwner = new ObjectId();
    const unexplainedWallet = new ObjectId(), ambiguousWallet = new ObjectId();
    const order = new ObjectId(), held = new ObjectId(), released = new ObjectId();
    const gift = new ObjectId();
    const time = (minute) => new Date(Date.UTC(2026, 9, 1, 0, minute));
    const expiry = new Date(Date.UTC(2026, 11, 4));
    await db.collection("wallets").insertMany([
      { _id: wallet, user, balance: 1190, expiringCredits: [{ sourceTx: gift, amount: 120, expiresAt: expiry }] },
      { _id: unknownWallet, user: secondOwner, balance: 99, expiringCredits: [{ amount: 10, expiresAt: time(0) }] },
      { _id: unexplainedWallet, user, balance: 290 },
      { _id: ambiguousWallet, user, balance: 30, appliedCreditKeys: ["unmatched-legacy-key"] },
    ]);
    function transaction(minute, fields) {
      return { _id: new ObjectId(), user, wallet, status: "completed", createdAt: time(minute),
        updatedAt: time(minute), idempotencyKey: "private-key-" + minute, ...fields };
    }
    const events = [
      [transaction(1, { _id: gift, type: "gift", amount: 200, balanceAfter: 1200, expiresAt: expiry }), "credit_gift", 1000, 1200],
      [transaction(2, { type: "payment", status: "pending", amount: 100, balanceAfter: 1100, reservationId: held }), "reserve_checkout", 1200, 1100],
      [transaction(3, { type: "payment", status: "cancelled", amount: 50, balanceAfter: 1090, reservationId: released }), "reserve_checkout", 1100, 1050],
      [transaction(5, { type: "payment", amount: 80, balanceAfter: 1010, reservationId: order, ref: { kind: "Order", item: order } }), "reserve_checkout", 1090, 1010],
      [transaction(6, { type: "cashback", amount: 25, balanceAfter: 1035, ref: { kind: "Order", item: order } }), "credit_cashback", 1010, 1035],
      [transaction(7, { type: "refund", amount: 155, balanceAfter: 1190, ref: { kind: "Order", item: order } }), "credit_refund", 1035, 1190],
      [transaction(1, { wallet: unexplainedWallet, type: "gift", amount: 50, balanceAfter: 300, idempotencyKey: "private-key-other" }), "credit_gift", 250, 300],
    ];
    await db.collection("walletlogs").insertMany([
      ...events.map(([row, action, before, after]) => ({
        wallet: row.wallet, user, action, success: true, balanceBefore: before, balanceAfter: after,
        transaction: row._id, createdAt: row.createdAt, amount: Math.abs(after - before),
      })),
      { wallet, user, action: "release_checkout", success: true, amount: 40, balanceBefore: 1050,
        balanceAfter: 1090, transaction: events[2][0]._id, createdAt: time(4) },
      { wallet: ambiguousWallet, user, success: true, amount: 10, balanceBefore: 5, balanceAfter: 15 },
    ]);
    const charges = Array.from({ length: 4 }, (_, i) =>
      transaction(20 + i, { type: "charge", status: "pending", amount: 100_000,
        ...(i >= 2 ? { user: secondOwner, wallet: unknownWallet } : {}) }));
    await db.collection("wallettransactions").insertMany([
      ...events.map(([row]) => row), ...charges,
      transaction(30, { wallet: ambiguousWallet, type: "admin_adjust", amount: 10, idempotencyKey: "duplicate-private" }),
      transaction(31, { wallet: ambiguousWallet, type: "charge", amount: 20, idempotencyKey: "duplicate-private" }),
      transaction(32, { wallet: ambiguousWallet, type: "gift", amount: 5, idempotencyKey: "" }),
    ]);
    await db.collection("hybridcheckouts").insertMany([
      { _id: held, user, wallet, status: "awaiting_gateway", expiresAt: expiry, walletAmount: 100, gatewayAmount: 500,
        credits: [{ sourceTx: gift, amount: 80, expiresAt: expiry }] },
      { _id: released, user, wallet, status: "released", walletAmount: 50, gatewayAmount: 100 },
      { _id: order, user, wallet, status: "completed", walletAmount: 80, gatewayAmount: 100, credits: [],
        authority: "private-gateway-authority", gatewayVerifiedAt: time(5) },
    ]);
    await db.collection("orders").insertMany([
      { _id: order, user, status: "cancelled", paymentStatus: "paid", paymentGateway: "mixed", finalPrice: 180,
        totalPrice: 200, couponDiscount: 30, shippingCost: 10,
        walletPaidAmount: 80, gatewayPaidAmount: 100, walletReservationId: order, paymentAuthority: "private-gateway-authority",
        walletRefundedAmount: 155, walletRefundedAt: time(7), cashbackRecoveredAmount: 25 },
      { user, paymentStatus: "paid", paymentGateway: "zarinpal", finalPrice: 550, paymentAuthority: "private-historical" },
      { user, paymentStatus: "unpaid", paymentGateway: "wallet", finalPrice: 77 },
    ]);
    await db.collection("temppayments").insertOne({ userId: user, purpose: "hybrid_checkout", status: "completed",
      authority: "private-gateway-authority", gatewayAmount: 1000 });
    const manifest = { ownerIds: [String(user), String(secondOwner)], charges: charges.map((row) => ({
      transactionId: String(row._id), ownerId: String(row.user), walletId: String(row.wallet), amountToman: row.amount,
      expectedCreatedAt: row.createdAt.toISOString(), expectedUpdatedAt: row.updatedAt.toISOString(),
    })) };
    const commands = [];
    client.on("commandStarted", (event) => commands.push(event));
    const report = await auditFinancialReconciliation(client, db.databaseName, { ownerManifest: manifest, now: time(2880) });
    const reads = commands.filter((event) => event.commandName === "find");
    assert.equal(reads.length, 7);
    assert.ok(reads.every((event) => event.command.readConcern.level === "snapshot"));
    const stamps = reads.slice(1).map((event) => event.command.readConcern.atClusterTime?.toString());
    assert.ok(stamps[0] && stamps.every((value) => value === stamps[0]));
    assert.ok(commands.every((event) => ["find", "getMore", "killCursors", "endSessions"].includes(event.commandName)));
    assert.equal(report.reliablePointInTime, true);
    assert.equal(report.wallets.current.recordedToman, 1609n);
    assert.equal(report.wallets.opening.checkpointToman, 1250n);
    assert.equal(report.wallets.opening.unknownWallets, 2);
    assert.equal(report.wallets.reconciledWallets, 1);
    assert.equal(report.wallets.unexplained.signedDifferenceToman, -10n);
    assert.equal(report.wallets.completed.credits.amountToman, 455n);
    assert.equal(report.wallets.completed.debits.amountToman, 80n);
    assert.equal(report.wallets.completed.directionOrAmountUnknown.count, 1);
    assert.equal(report.orders.recordedTender.gatewayToman, 100n);
    assert.equal(report.orders.gatewayEvidenceMismatch.count, 0);
    assert.equal(report.orders.priceComponentsUnverified.amountToman, 550n);
    assert.equal(report.orders.priceComponentsMismatch.count, 0);
    assert.equal(report.orders.historicalTender.unverified.amountToman, 550n);
    assert.equal(report.orders.refundLedgerMismatch.count, 0);
    assert.equal(report.orders.refundAllocationMismatch.count, 0);
    assert.equal(report.orders.cashbackRecovered.amountToman, 25n);
    assert.equal(report.reservations.expectedHeldToman, 100n);
    assert.equal(report.expiringCredits.missingSource.amountToman, 10n);
    assert.equal(report.expiringCredits.inActiveHolds.amountToman, 80n);
    assert.equal(report.expiringCredits.sourceOverallocated.count, 0);
    assert.equal(report.idempotency.walletLedger.duplicateGroups, 1);
    assert.equal(report.idempotency.walletLedger.missing.count, 1);
    assert.equal(report.ownerTestCharges.manifestMatches.amountToman, 400000n);
    assert.equal(report.ownerTestCharges.merchantSettlementVerified, false);
    const output = serializeFinancialAudit(report);
    for (const secret of [String(user), String(wallet), "private-key", "private-gateway-authority", uri]) {
      assert.equal(output.includes(secret), false);
    }
    assert.equal(JSON.parse(output).ownerTestCharges.manifestMatches.amountToman, "400000");

    const run = (args) => spawnSync(process.execPath, ["scripts/audit-financial-reconciliation.mjs", ...args], {
      encoding: "utf8", env: { ...process.env, MONGODB_URI: uri, MONGODB_LOG_ALL: "debug", MONGODB_LOG_COMMAND: "debug" },
      timeout: 30_000,
    });
    const invoked = run(["--database", db.databaseName]);
    assert.equal(invoked.status, 0, invoked.stderr);
    assert.equal(invoked.stderr, "");
    const candidates = JSON.parse(invoked.stdout).ownerTestCharges;
    assert.equal(candidates.scope, "amount_and_status_candidates_only");
    assert.equal(candidates.agedPendingWithoutGatewayEvidence.amountToman, "400000");
    assert.equal(candidates.manifestMatches.count, 0);
    assert.equal(run(["--database", "nope"]).status, 1);
    assert.equal(run(["--database", db.databaseName, "--apply"]).status, 1);
  } finally {
    await client.close();
    await mongo.stop();
  }
});

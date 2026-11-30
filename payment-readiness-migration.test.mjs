import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MongoClient, ObjectId } from "mongodb";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { readinessIndexes } from "./scripts/payment-readiness-indexes.mjs";
import { loadApplication } from "./scripts/test-load-application.mjs";

test("migration index definitions match schemas and named identity indexes", () => {
  const load = loadApplication({});
  const paths = ["TempPayment", "Order", "Loyalty Club/CouponUsage", "HybridCheckout", "User", "EmailLinkChallenge"];
  const models = new Map(paths.map((path) => {
    const model = load(`model/${path}`).default;
    return [model.collection.name, model];
  }));
  for (const [collection, key, options] of readinessIndexes) {
    const schema = models.get(collection).schema;
    const indexes = schema.indexes().filter(([fields]) => JSON.stringify(fields) === JSON.stringify(key));
    if (collection === "users") {
      assert.equal(schema.path(Object.keys(key)[0]).instance, "String");
      assert.deepEqual(options, {
        name: key.googleSubject ? "unique_google_subject" : "unique_verified_email_key", unique: true,
        partialFilterExpression: { [Object.keys(key)[0]]: { $type: "string" } },
      });
    } else {
      assert.equal(indexes.length, 1, collection);
      const { background, ...schemaOptions } = indexes[0][1];
      assert.deepEqual(options, schemaOptions, collection);
    }
  }
});

test("approved migration on an isolated replica set", {
  skip: process.env.PAYMENT_READINESS_LOCAL_TESTS !== "true", timeout: 120_000,
}, async (t) => {
  const mongo = await MongoMemoryReplSet.create({ replSet: { ip: "127.0.0.1", count: 1 } });
  const path = await mkdtemp(join(tmpdir(), "kerman-readiness-test-"));
  const client = await MongoClient.connect(mongo.getUri("readiness_test"));
  t.after(async () => {
    await client.close();
    await mongo.stop();
    await rm(path, { recursive: true, force: true });
  });
  const invoke = (db, args, uri = mongo.getUri(db.databaseName)) => spawnSync(process.execPath, [
    "scripts/migrate-payment-readiness.mjs", ...args, "--database", db.databaseName,
  ], { encoding: "utf8", env: { ...process.env, MONGODB_URI: uri }, timeout: 30_000 });
  const approval = ["--apply", "--approval", "CHG-TEST"];

  await t.test("dry run, approved create, and replay preserve unrelated indexes", async () => {
    const db = client.db("indexes_ok");
    await db.collection("orders").createIndex({ trackingCode: 1 });
    await db.collection("orders").insertMany([{ other: 1 }, { other: 2 }]);
    await db.collection("users").insertMany([{ email: "same@example.test" }, { email: "same@example.test" }]);
    assert.equal(invoke(db, ["indexes", "--apply"]).status, 1);
    assert.equal(invoke(db, ["indexes"], mongo.getUri("wrong_database")).status, 1);
    const dry = invoke(db, ["indexes"]);
    assert.equal(dry.status, 0, dry.stderr);
    assert.ok(JSON.parse(dry.stdout).indexes.every((index) => index.action === "create"));
    assert.deepEqual((await db.collection("orders").indexes()).map((i) => i.name), ["_id_", "trackingCode_1"]);
    const applied = invoke(db, ["indexes", ...approval]);
    assert.equal(applied.status, 0, applied.stderr);
    assert.equal([...applied.stdout.matchAll(/"result":"ensured"/g)].length, 9);
    const replay = invoke(db, ["indexes", ...approval]);
    assert.equal(replay.status, 0, replay.stderr);
    assert.ok(JSON.parse(replay.stdout).indexes.every((index) => index.action === "present"));
    assert.ok((await db.collection("orders").indexes()).some((i) => i.name === "trackingCode_1"));
    assert.equal((await db.collection("emaillinkchallenges").indexes()).find((i) => i.name === "expiresAt_1").expireAfterSeconds, 0);
  });

  await t.test("wrong options or duplicate keys block every create without exposing values", async () => {
    const db = client.db("indexes_conflict");
    await db.collection("orders").createIndex({ paymentAuthority: 1 });
    await db.collection("emaillinkchallenges").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 3600 });
    await db.collection("users").createIndex({ verifiedEmailKey: 1 }, {
      name: "legacy_identity_name", unique: true, partialFilterExpression: { verifiedEmailKey: { $type: "string" } },
    });
    await db.collection("couponusages").insertMany([{ order: null }, {}]);
    await db.collection("users").insertMany([{ googleSubject: "private-value" }, { googleSubject: "private-value" }]);
    const report = invoke(db, ["indexes", ...approval]);
    assert.equal(report.status, 1);
    assert.doesNotMatch(report.stdout + report.stderr, /private-value/);
    const plan = JSON.parse(report.stdout).indexes;
    assert.equal(plan.find((i) => i.name === "paymentAuthority_1").reason, "incompatible_existing_index");
    assert.equal(plan.find((i) => i.name === "expiresAt_1").reason, "incompatible_existing_index");
    assert.equal(plan.find((i) => i.name === "unique_verified_email_key").reason, "incompatible_existing_index");
    assert.equal(plan.find((i) => i.name === "order_1").duplicateGroups, 1);
    assert.equal(plan.find((i) => i.name === "unique_google_subject").duplicateGroups, 1);
    assert.equal(await db.listCollections({ name: "hybridcheckouts" }).hasNext(), false);
  });

  await t.test("four pinned charges only, with evidence, atomic rejection and safe replay", async () => {
    const db = client.db("charges_ok");
    const owner = new ObjectId();
    const wallet = new ObjectId();
    const balance = 321_000;
    const updatedAt = new Date(Date.now() - 48 * 3600_000);
    await db.collection("wallets").insertOne({ _id: wallet, user: owner, balance });
    const ledger = db.collection("wallettransactions");
    const records = Array.from({ length: 5 }, () => ({
      _id: new ObjectId(), user: owner, wallet, updatedAt, type: "charge", status: "pending", amount: 100_000, meta: { keep: true },
    }));
    await ledger.insertMany(records);
    const manifest = {
      ownerId: String(owner), charges: records.slice(0, 4).map((row, i) => ({
        transactionId: String(row._id), expectedUpdatedAt: updatedAt.toISOString(), checkedAt: new Date().toISOString(),
        evidenceRef: `EVIDENCE-${i}`, gatewayFinding: "no_successful_or_settleable_payment",
      })),
    };
    const manifestFile = join(path, "charges.json");
    const args = ["charges", "--manifest", manifestFile];
    await writeFile(manifestFile, JSON.stringify({ ...manifest, charges: manifest.charges.slice(0, 3) }));
    assert.equal(invoke(db, [...args, ...approval]).status, 1);
    await writeFile(manifestFile, JSON.stringify({ ...manifest, ownerId: String(new ObjectId()) }));
    assert.match(invoke(db, [...args, ...approval]).stderr, /charge_scope_or_gateway_conflict/);
    const unverified = structuredClone(manifest);
    unverified.charges[3].gatewayFinding = "unknown";
    await writeFile(manifestFile, JSON.stringify(unverified));
    assert.match(invoke(db, [...args, ...approval]).stderr, /missing_or_invalid_gateway_evidence/);
    await writeFile(manifestFile, JSON.stringify(manifest));
    const dry = invoke(db, args);
    assert.equal(dry.status, 0, dry.stderr);
    assert.deepEqual(JSON.parse(dry.stdout), {
      mode: "dry-run", operation: "charges", eligible: 4, alreadyReconciled: 0, eligibleToman: 400_000, updated: 0,
    });
    const payments = db.collection("temppayments");
    const linked = await payments.insertOne({ walletTransaction: records[3]._id });
    assert.match(invoke(db, [...args, ...approval]).stderr, /charge_has_payment_record/);
    await payments.deleteOne({ _id: linked.insertedId });
    await ledger.updateOne({ _id: records[3]._id }, { $set: {
      "chargeInitiation.leaseUntil": new Date(Date.now() + 60_000),
    } });
    assert.match(invoke(db, [...args, ...approval]).stderr, /charge_scope_or_gateway_conflict/);
    await ledger.updateOne({ _id: records[3]._id }, { $unset: { chargeInitiation: 1 } });
    await ledger.updateOne({ _id: records[3]._id }, { $set: { "gateway.authority": "private-authority" } });
    const rejected = invoke(db, [...args, ...approval]);
    assert.equal(rejected.status, 1);
    assert.doesNotMatch(rejected.stderr, /private-authority/);
    assert.equal(await ledger.countDocuments({ status: "pending" }), 5);
    await ledger.updateOne({ _id: records[3]._id }, { $unset: { gateway: 1 } });
    const applied = invoke(db, [...args, ...approval]);
    assert.equal(applied.status, 0, applied.stderr);
    assert.equal(JSON.parse(applied.stdout).updated, 4);
    assert.equal(await ledger.countDocuments({}), 5);
    assert.equal(await ledger.countDocuments({ status: "failed", "meta.keep": true,
      "meta.ownerTestChargeReconciliation.reason": "owner_test_no_gateway_payment" }), 4);
    assert.equal((await ledger.findOne({ _id: records[4]._id })).status, "pending");
    assert.equal((await db.collection("wallets").findOne({ _id: wallet })).balance, balance);
    const replay = invoke(db, [...args, ...approval]);
    assert.equal(replay.status, 0, replay.stderr);
    assert.equal(JSON.parse(replay.stdout).alreadyReconciled, 4);
    assert.equal(JSON.parse(replay.stdout).updated, 0);
  });
});

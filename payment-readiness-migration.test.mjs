import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MongoClient, ObjectId } from "mongodb";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import {
  createReadinessIndex, inspectAtlasAdditiveSupport, inspectConversionSupport, planIndexes, readinessIndexes,
} from "./scripts/payment-readiness-indexes.mjs";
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

test("conversion requires a MongoDB 6.0+ primary and readable stable FCV", async () => {
  const primary = { setName: "local", isWritablePrimary: true, maxWireVersion: 17 };
  const admin = (fcv) => ({ command: async () => ({ featureCompatibilityVersion: fcv }) });
  for (const hello of [
    { ...primary, maxWireVersion: 13 }, { ...primary, isWritablePrimary: false },
    { ...primary, msg: "isdbgrid" }, { ...primary, setName: undefined },
  ]) {
    assert.equal((await inspectConversionSupport(admin({ version: "6.0" }), hello)).supported, false);
  }
  for (const fcv of [{ version: "5.0" }, { version: "6.0", targetVersion: "7.0" }, { version: "6.0", previousVersion: "7.0" }, null]) {
    assert.equal((await inspectConversionSupport(admin(fcv), primary)).supported, false);
  }
  const unavailable = { command: async () => { throw Object.assign(new Error("private details"), { code: 13 }); } };
  assert.deepEqual(await inspectConversionSupport(unavailable, primary), {
    supported: false, maxWireVersion: 17, reason: "conversion_fcv_unavailable", code: 13,
  });
  assert.equal((await inspectConversionSupport(admin({ version: "6.0" }), primary)).supported, true);
  assert.equal((await inspectConversionSupport({ command: async () => {
    throw Object.assign(new Error("Atlas command restricted"), { code: 8000 });
  } }, primary)).supported, false);
});

test("Atlas strategy checks the replica primary and wire version without FCV", () => {
  const primary = { setName: "local", isWritablePrimary: true, maxWireVersion: 25 };
  assert.deepEqual(inspectAtlasAdditiveSupport(primary), { supported: true, maxWireVersion: 25 });
  assert.equal(inspectAtlasAdditiveSupport({ ...primary, maxWireVersion: 12 }).supported, false);
  assert.equal(inspectAtlasAdditiveSupport({ ...primary, isWritablePrimary: false }).supported, false);
});

test("production Order and CouponUsage leave index provisioning to the migration", () => {
  const probe = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { loadApplication } from "./scripts/test-load-application.mjs";
    const load = loadApplication({});
    for (const path of ["model/Order", "model/Loyalty Club/CouponUsage"]) {
      assert.equal(load(path).default.schema.options.autoIndex, false);
    }
  `], { encoding: "utf8", env: { ...process.env, NODE_ENV: "production" } });
  assert.equal(probe.status, 0, probe.stderr);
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
  const installLegacyIndexes = async (db) => {
    await db.collection("orders").createIndex({ paymentAuthority: 1 }, { sparse: true });
    await db.collection("couponusages").createIndex({ order: 1 });
  };
  const byName = async (db, collection, name) => (await db.collection(collection).indexes()).find((index) => index.name === name);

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
    assert.equal(plan.find((i) => i.name === "unique_payment_authority").reason, "incompatible_existing_index");
    assert.equal(plan.find((i) => i.name === "expiresAt_1").reason, "incompatible_existing_index");
    assert.equal(plan.find((i) => i.name === "unique_verified_email_key").reason, "incompatible_existing_index");
    assert.equal(plan.find((i) => i.name === "unique_coupon_usage_order").duplicateGroups, 1);
    assert.equal(plan.find((i) => i.name === "unique_google_subject").duplicateGroups, 1);
    assert.equal(await db.listCollections({ name: "hybridcheckouts" }).hasNext(), false);
  });

  await t.test("convert both exact legacy indexes in place, preserving sparse behavior, documents and unrelated indexes", async () => {
    const db = client.db("convert_ok");
    await installLegacyIndexes(db);
    await db.collection("orders").createIndex({ internal: 1 });
    const original = [{ paymentAuthority: "one" }, { note: "no authority" }, { note: "another without authority" }];
    await db.collection("orders").insertMany(original);
    const usage = { order: new ObjectId() };
    await db.collection("couponusages").insertOne(usage);
    const dry = invoke(db, ["indexes"]);
    assert.equal(dry.status, 0, dry.stderr);
    const plan = JSON.parse(dry.stdout);
    assert.equal(plan.conversionSupport.supported, true);
    assert.equal(plan.indexes.filter((index) => index.action === "convert" && !index.prepared).length, 2);
    assert.equal(plan.indexes.filter((index) => index.action === "create").length, 7);
    assert.equal((await byName(db, "orders", "paymentAuthority_1")).prepareUnique, undefined);
    assert.equal((await byName(db, "orders", "paymentAuthority_1")).unique, undefined);
    assert.equal(await db.listCollections({ name: "hybridcheckouts" }).hasNext(), false);
    const applied = invoke(db, ["indexes", ...approval]);
    assert.equal(applied.status, 0, applied.stderr);
    for (const phase of ["prepare", "validate", "finalize"]) {
      assert.equal([...applied.stdout.matchAll(new RegExp(`"conversion":"${phase}"`, "g"))].length, 2);
    }
    const orderIndex = await byName(db, "orders", "paymentAuthority_1");
    assert.equal(orderIndex.unique, true);
    assert.equal(orderIndex.sparse, true);
    const couponIndex = await byName(db, "couponusages", "order_1");
    assert.equal(couponIndex.unique, true);
    assert.ok(!couponIndex.sparse);
    assert.ok(await byName(db, "orders", "internal_1"));
    assert.deepEqual(await db.collection("orders").find().toArray(), original);
    assert.deepEqual(await db.collection("couponusages").findOne(), usage);
    await assert.rejects(db.collection("orders").insertOne({ paymentAuthority: "one" }), { code: 11000 });
    await assert.rejects(db.collection("couponusages").insertOne({ order: usage.order }), { code: 11000 });
    const replay = invoke(db, ["indexes", ...approval]);
    assert.equal(replay.status, 0, replay.stderr);
    const final = JSON.parse(replay.stdout).indexes;
    assert.equal(final.length, 9);
    assert.ok(final.every((index) => index.action === "present"));
  });

  await t.test("duplicate legacy data blocks all work, including an interrupted prepared index", async () => {
    const db = client.db("convert_duplicate");
    await installLegacyIndexes(db);
    await db.collection("orders").insertMany([{ paymentAuthority: "private-duplicate" }, { paymentAuthority: "private-duplicate" }]);
    for (const prepared of [false, true]) {
      if (prepared) await db.command({ collMod: "orders", index: { name: "paymentAuthority_1", prepareUnique: true } });
      const report = invoke(db, ["indexes", ...approval]);
      assert.equal(report.status, 1);
      assert.doesNotMatch(report.stdout + report.stderr, /private-duplicate/);
      const index = JSON.parse(report.stdout).indexes.find((entry) => entry.name === "paymentAuthority_1");
      assert.equal(index.reason, "unique_data_conflict");
      assert.equal(index.duplicateGroups, 1);
      const unchanged = await byName(db, "orders", "paymentAuthority_1");
      assert.equal(Boolean(unchanged.prepareUnique), prepared);
      assert.equal(unchanged.unique, undefined);
      assert.equal((await byName(db, "couponusages", "order_1")).prepareUnique, undefined);
      assert.equal(await db.listCollections({ name: "hybridcheckouts" }).hasNext(), false);
    }
  });

  await t.test("resume after preparation or after one completed conversion", async () => {
    for (const firstFinalized of [false, true]) {
      const db = client.db(`convert_resume_${firstFinalized}`);
      await installLegacyIndexes(db);
      await db.command({ collMod: "orders", index: { name: "paymentAuthority_1", prepareUnique: true } });
      if (firstFinalized) {
        await db.command({ collMod: "orders", index: { name: "paymentAuthority_1", unique: true } });
        await db.command({ collMod: "couponusages", index: { name: "order_1", prepareUnique: true } });
      }
      const dry = invoke(db, ["indexes"]);
      assert.equal(dry.status, 0, dry.stderr);
      assert.equal(JSON.parse(dry.stdout).indexes.filter((index) => index.action === "convert" && index.prepared).length, 1);
      const applied = invoke(db, ["indexes", ...approval]);
      assert.equal(applied.status, 0, applied.stderr);
      assert.equal([...applied.stdout.matchAll(/"conversion":"prepare"/g)].length, firstFinalized ? 0 : 1);
      assert.equal((await byName(db, "orders", "paymentAuthority_1")).unique, true);
      assert.equal((await byName(db, "couponusages", "order_1")).unique, true);
    }
  });

  await t.test("reject wrong legacy names, sparse options, hidden indexes and same-name different keys", async () => {
    for (const [suffix, key, options] of [
      ["wrong_name", { paymentAuthority: 1 }, { name: "other_name", sparse: true }],
      ["hidden", { paymentAuthority: 1 }, { sparse: true, hidden: true }],
      ["wrong_key", { unrelated: 1 }, { name: "paymentAuthority_1", sparse: true }],
    ]) {
      const db = client.db(`convert_bad_${suffix}`);
      await db.collection("orders").createIndex(key, options);
      await db.collection("couponusages").createIndex({ order: 1 }, { sparse: true });
      const rejected = invoke(db, ["indexes", ...approval]);
      assert.equal(rejected.status, 1);
      assert.equal(JSON.parse(rejected.stdout).indexes.filter((entry) => entry.reason === "incompatible_existing_index").length, 2);
      assert.equal(await db.listCollections({ name: "hybridcheckouts" }).hasNext(), false);
    }
  });

  const additive = ["indexes", "--strategy", "atlas-m0"];

  await t.test("Atlas additive dry run and apply keep both legacy indexes and enforce canonical uniqueness", async () => {
    const db = client.db("atlas_additive");
    await installLegacyIndexes(db);
    const orders = db.collection("orders");
    const coupons = db.collection("couponusages");
    await orders.createIndex({ other: 1 });
    await orders.insertMany([{ paymentAuthority: "first" }, { other: 1 }, { other: 2 }]);
    const order = new ObjectId();
    await coupons.insertOne({ order });
    const before = [await orders.indexes(), await coupons.indexes()];
    const dry = invoke(db, additive);
    assert.equal(dry.status, 0, dry.stderr);
    const plan = JSON.parse(dry.stdout);
    assert.equal(plan.additiveSupport.supported, true);
    assert.equal(plan.conversionSupport, undefined);
    assert.equal(plan.indexes.filter((index) => index.action === "create").length, 9);
    assert.deepEqual(plan.indexes.filter((index) => index.alongside).map((index) => [index.name, index.alongside]), [
      ["unique_payment_authority", "paymentAuthority_1"], ["unique_coupon_usage_order", "order_1"],
    ]);
    assert.deepEqual([await orders.indexes(), await coupons.indexes()], before);
    assert.equal(invoke(db, [...additive, "--apply"]).status, 1);
    assert.deepEqual([await orders.indexes(), await coupons.indexes()], before);

    // Simulate interruption after one target was built in an earlier run.
    const first = plan.indexes.find((index) => index.name === "unique_payment_authority");
    await createReadinessIndex(db, first, "atlas-m0");
    const result = invoke(db, [...additive, ...approval]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal([...result.stdout.matchAll(/"result":"ensured"/g)].length, 8);
    assert.doesNotMatch(result.stdout, /"conversion":/);
    for (const [collection, indexes] of [["orders", before[0]], ["couponusages", before[1]]]) {
      for (const index of indexes) assert.deepEqual(await byName(db, collection, index.name), index);
    }
    const canonicalOrder = await byName(db, "orders", "unique_payment_authority");
    assert.equal(canonicalOrder.unique, true);
    assert.equal(canonicalOrder.sparse, true);
    assert.equal((await byName(db, "couponusages", "unique_coupon_usage_order")).unique, true);
    assert.equal(await orders.countDocuments(), 3);
    assert.equal(await coupons.countDocuments(), 1);
    await assert.rejects(coupons.createIndex({ order: 1 }, { name: "order_1", unique: true }),
      (error) => [85, 86].includes(error.code));
    await assert.rejects(orders.insertOne({ paymentAuthority: "first" }), { code: 11000 });
    await assert.rejects(coupons.insertOne({ order }), { code: 11000 });
    await orders.insertOne({});
    const replay = invoke(db, [...additive, ...approval]);
    assert.equal(replay.status, 0, replay.stderr);
    const installed = JSON.parse(replay.stdout).indexes;
    assert.equal(installed.filter((index) => index.action === "present").length, 9);
    assert.equal(installed.filter((index) => index.alongside).length, 2);

    const audit = spawnSync(process.execPath, ["scripts/audit-payment-readiness.mjs"], {
      encoding: "utf8", env: { ...process.env, MONGODB_URI: mongo.getUri(db.databaseName) }, timeout: 30_000,
    });
    assert.equal(audit.status, 0, audit.stderr);
    assert.deepEqual(JSON.parse(audit.stdout).indexes.filter((index) => index.canonicalPresent).map((index) => index.actualName), [
      "unique_payment_authority", "unique_coupon_usage_order",
    ]);
  });

  await t.test("Atlas strategy rejects conflicting names and checks duplicates again immediately before build", async () => {
    const db = client.db("atlas_duplicate");
    await installLegacyIndexes(db);
    const target = (await planIndexes(db, "atlas-m0")).find((index) => index.alongside === "paymentAuthority_1");
    const orders = db.collection("orders");
    await orders.insertMany([{ paymentAuthority: "private-value" }, { paymentAuthority: "private-value" }]);
    await assert.rejects(createReadinessIndex(db, target, "atlas-m0"), /unique_data_conflict_before_build/);
    const failed = invoke(db, [...additive, ...approval]);
    assert.equal(failed.status, 1);
    assert.doesNotMatch(failed.stdout + failed.stderr, /private-value/);
    assert.equal((await byName(db, "orders", "paymentAuthority_1")).unique, undefined);
    assert.equal(await db.listCollections({ name: "hybridcheckouts" }).hasNext(), false);

    const conflict = client.db("atlas_named_conflict");
    await installLegacyIndexes(conflict);
    await conflict.collection("orders").createIndex({ unrelated: 1 }, { name: "unique_payment_authority" });
    const named = invoke(conflict, [...additive, ...approval]);
    assert.equal(named.status, 1);
    assert.match(named.stdout, /incompatible_existing_index/);

    const prepared = client.db("atlas_prepared_conflict");
    await installLegacyIndexes(prepared);
    await prepared.command({ collMod: "orders", index: { name: "paymentAuthority_1", prepareUnique: true } });
    const pending = invoke(prepared, [...additive, ...approval]);
    assert.equal(pending.status, 1);
    assert.match(pending.stdout, /legacy_index_prepared_for_conversion/);
    assert.equal((await byName(prepared, "orders", "paymentAuthority_1")).prepareUnique, true);
  });

  await t.test("Atlas strategy checks index capacity before any builds", async () => {
    const db = client.db("atlas_index_limit");
    await installLegacyIndexes(db);
    await db.collection("orders").createIndexes(Array.from({ length: 62 }, (_, i) => ({ key: { [`extra${i}`]: 1 } })));
    const result = invoke(db, [...additive, ...approval]);
    assert.equal(result.status, 1);
    const target = JSON.parse(result.stdout).indexes.find((entry) => entry.name === "unique_payment_authority");
    assert.equal(target.existingIndexes, 64);
    assert.equal(target.projectedIndexes, 65);
    assert.equal(target.reason, "collection_index_limit");
    assert.equal(await db.listCollections({ name: "hybridcheckouts" }).hasNext(), false);
  });

  await t.test("four pinned charges only, with evidence, atomic rejection and safe replay", async () => {
    const db = client.db("charges_ok");
    const owner = new ObjectId();
    const wallet = new ObjectId();
    const secondOwner = new ObjectId();
    const secondWallet = new ObjectId();
    const balance = 321_000;
    const updatedAt = new Date(Date.now() - 48 * 3600_000);
    await db.collection("wallets").insertMany([
      { _id: wallet, user: owner, balance }, { _id: secondWallet, user: secondOwner, balance },
    ]);
    const ledger = db.collection("wallettransactions");
    const records = Array.from({ length: 5 }, (_, i) => ({
      _id: new ObjectId(), user: i >= 2 ? secondOwner : owner, wallet: i >= 2 ? secondWallet : wallet,
      createdAt: updatedAt, updatedAt, type: "charge", status: "pending", amount: 100_000, meta: { keep: true },
    }));
    await ledger.insertMany(records);
    const manifest = {
      ownerIds: [String(owner), String(secondOwner)], charges: records.slice(0, 4).map((row, i) => ({
        transactionId: String(row._id), ownerId: String(row.user), walletId: String(row.wallet), amountToman: row.amount,
        expectedCreatedAt: row.createdAt.toISOString(), expectedUpdatedAt: row.updatedAt.toISOString(), checkedAt: new Date().toISOString(),
        evidenceRef: `EVIDENCE-${i}`, gatewayFinding: "no_successful_or_settleable_payment",
      })),
    };
    const manifestFile = join(path, "charges.json");
    const args = ["charges", "--manifest", manifestFile];
    await writeFile(manifestFile, JSON.stringify({ ...manifest, charges: manifest.charges.slice(0, 3) }));
    assert.equal(invoke(db, [...args, ...approval]).status, 1);
    const incorrectOwner = new ObjectId().toString();
    await writeFile(manifestFile, JSON.stringify({ ownerIds: [incorrectOwner, String(secondOwner)],
      charges: manifest.charges.map((row) => ({ ...row, ownerId: row.ownerId === String(owner) ? incorrectOwner : row.ownerId })) }));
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
    assert.equal((await db.collection("wallets").findOne({ _id: secondWallet })).balance, balance);
    const replay = invoke(db, [...args, ...approval]);
    assert.equal(replay.status, 0, replay.stderr);
    assert.equal(JSON.parse(replay.stdout).alreadyReconciled, 4);
    assert.equal(JSON.parse(replay.stdout).updated, 0);
  });
});

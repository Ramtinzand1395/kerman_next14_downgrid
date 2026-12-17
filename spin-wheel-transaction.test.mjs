import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { loadApplication } from "./scripts/test-load-application.mjs";

test("wheel awards on an isolated local replica set", {
  skip: process.env.SPIN_WHEEL_LOCAL_TESTS !== "true", timeout: 120_000,
}, async t => {
  const local = await MongoMemoryReplSet.create({
    binary: { version: "7.0.24" }, replSet: { ip: "127.0.0.1", count: 1 },
  });
  const uri = local.getUri("synthetic_spin");
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:/);
  t.after(async () => { await mongoose.disconnect(); await local.stop(); });
  await mongoose.connect(uri);
  const load = loadApplication({
    "@/lib/mongodb": async () => mongoose,
    "@/lib/notifications/service": { notifyUser: async () => {} },
    "next-auth": { getServerSession: async () => null },
  });
  const model = name => load("model/" + name).default;
  const loyalty = name => model("Loyalty Club/" + name);
  const User = model("User");
  const Wallet = loyalty("Wallet");
  const Ledger = loyalty("WalletTransaction");
  const Log = loyalty("WalletLog");
  const SpinHistory = loyalty("SpinHistory");
  const SpinPrize = load("model/Loyalty Club/SpinHistory").SpinPrize;
  const Settings = loyalty("LoyaltySettings");
  const Coupon = loyalty("Coupon");
  const Usage = loyalty("CouponUsage");
  await Promise.all([User, Wallet, Ledger, Log, SpinHistory, SpinPrize, Settings, Coupon, Usage].map(row => row.init()));

  const { spin, getSpinStatus, checkSpinPrize } = load("lib/loyalty/spin.service");
  const { walletAvailable, allocateWalletFunds, walletBuckets } = load("lib/loyalty/wallet-allocation");
  const asId = row => String(row._id);
  let sequence = 0;
  const createUser = () => User.create({ mobile: "09" + String(++sequence).padStart(9, "0"), firstName: "آرمان" });
  const customer = await createUser();
  const user = asId(customer);
  await Wallet.create({ user, balance: 100 });

  const basePrize = {
    title: "اعتبار خرید", type: "wallet_credit", value: 250,
    weight: 100, expiryHours: 24, winText: "{firstName} {prizeTitle} {amount} {expiresAt}",
  };
  const prize = await SpinPrize.create(basePrize);

  await t.test("concurrent replay commits one award and expiry affects spending only once", async () => {
    const requestId = randomUUID();
    const [first, replay] = await Promise.all([spin(user, requestId), spin(user, requestId)]);
    assert.equal(first.ok, true, first.error);
    assert.deepEqual(JSON.parse(JSON.stringify(first)), JSON.parse(JSON.stringify(replay)));
    assert.equal(first.prizeId, asId(prize));
    assert.match(first.prize.message, /آرمان/);
    assert.equal((await spin(user, randomUUID())).status, 409);
    const history = await SpinHistory.findOne({ user });
    assert.equal(history.applied, true);
    assert.equal(await SpinHistory.countDocuments({ user }), 1);
    const ledger = await Ledger.findOne({ user, type: "spin_reward" });
    assert.equal(await Ledger.countDocuments({ user, type: "spin_reward" }), 1);
    assert.equal(String(ledger.ref.item), asId(history));
    const wallet = await Wallet.findOne({ user });
    const [bucket] = walletBuckets(wallet);
    assert.equal(wallet.balance - bucket.amount, 100);
    assert.equal(bucket.amount, 250);
    assert.equal(String(bucket.sourceTx), asId(ledger));
    assert.equal(bucket.expiresAt.toISOString(), first.prize.expiresAt);
    const before = new Date(+bucket.expiresAt - 1);
    assert.equal(walletAvailable(wallet, before), 350);
    assert.equal(allocateWalletFunds(wallet, 280, before).permanent, 30);
    assert.equal(walletAvailable(wallet, bucket.expiresAt), 100);
    assert.equal(allocateWalletFunds(wallet, 101, bucket.expiresAt), null);
  });

  await t.test("failure after wallet write rolls back balance and history and allows retry", async () => {
    const another = asId(await createUser());
    const expiresAt = new Date(Date.now() + 3_600_000);
    await SpinPrize.updateOne({ _id: prize._id }, { $set: { expiresAt } });
    const key = randomUUID();
    const original = SpinHistory.create;
    SpinHistory.create = async () => { throw new Error("synthetic history write failure"); };
    try { await assert.rejects(spin(another, key), /synthetic history write failure/); }
    finally { SpinHistory.create = original; }
    assert.equal(await Wallet.exists({ user: another }), null);
    assert.equal(await SpinHistory.countDocuments({ user: another }), 0);
    assert.equal(await Ledger.countDocuments({ user: another, type: "spin_reward" }), 0);
    const result = await spin(another, key);
    assert.equal(result.ok, true);
    assert.equal(result.prize.expiresAt, expiresAt.toISOString());
    assert.match(await checkSpinPrize({ ...basePrize, isActive: true, expiresAt: new Date(0) }), /انقضا/);
  });

  await t.test("coupon is private until awarded and a full coupon leaves no result", async () => {
    const coupon = await Coupon.create({
      code: "PRIVATE-SYNTHETIC", scope: "private", type: "fixed", value: 100, usageLimit: 1, usedCount: 1,
    });
    await SpinPrize.updateOne({ _id: prize._id }, { $set: { isActive: false } });
    const couponPrize = await SpinPrize.create({ ...basePrize, type: "coupon", coupon: coupon._id });
    const winner = asId(await createUser());
    assert.match(await checkSpinPrize(couponPrize), /ظرفیت/);
    assert.equal(JSON.stringify(await getSpinStatus(winner)).includes(coupon.code), false);
    assert.equal((await spin(winner, randomUUID())).ok, false);
    assert.equal(await SpinHistory.countDocuments({ prize: couponPrize._id }), 0);
    await Coupon.updateOne({ _id: coupon._id }, { $set: { usedCount: 0 } });
    const result = await spin(winner, randomUUID());
    assert.equal(result.prize.discountCode, coupon.code);
    assert.deepEqual((await Coupon.findById(coupon._id)).allowedUsers.map(String), [winner]);
    const other = asId(await createUser());
    assert.equal(JSON.stringify(await getSpinStatus(other)).includes(coupon.code), false);
    assert.equal((await spin(other, randomUUID())).ok, false);
    assert.equal(await SpinHistory.countDocuments({ prize: couponPrize._id }), 1);
  });
});

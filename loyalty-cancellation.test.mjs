import assert from "node:assert/strict";
import test from "node:test";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { loadApplication } from "./scripts/test-load-application.mjs";

test("loyalty reversal on a local MongoDB replica set", {
  skip: process.env.LOYALTY_CANCELLATION_LOCAL_TESTS !== "true", timeout: 120_000,
}, async (t) => {
  const mongo = await MongoMemoryReplSet.create({ replSet: { ip: "127.0.0.1", count: 1 } });
  const originalFetch = globalThis.fetch;
  t.after(async () => { globalThis.fetch = originalFetch; await mongoose.disconnect(); await mongo.stop(); });
  globalThis.fetch = async () => { assert.fail("Unexpected external request"); };
  process.env.NEXTAUTH_URL = "https://shop.example.test";
  process.env.MONGODB_URI = mongo.getUri("loyalty_cancellation_test");
  await mongoose.connect(process.env.MONGODB_URI);
  const admin = String(new mongoose.Types.ObjectId());
  let actor = { user: { id: admin, role: "superadmin" } };
  const load = loadApplication({
    "@/lib/mongodb": async () => mongoose,
    "@/lib/notifications/service": { notifyUser: async () => {} },
    "next-auth": { getServerSession: async () => actor },
  });
  const model = (name) => load("model/" + name).default;
  const loyalty = (name) => model("Loyalty Club/" + name);
  const Order = model("Order");
  const User = model("User");
  const Wallet = loyalty("Wallet");
  const Ledger = loyalty("WalletTransaction");
  const Log = loyalty("WalletLog");
  const Experience = loyalty("Experience");
  const History = loyalty("ExperienceHistory");
  const Levels = loyalty("MembershipLevel");
  const MembershipHistory = loyalty("MembershipHistory");
  const Settings = loyalty("LoyaltySettings");
  const Mission = loyalty("Mission");
  const Progress = loyalty("MissionProgress");
  const Referral = loyalty("Referral");
  const Coupon = loyalty("Coupon");
  const Usage = loyalty("CouponUsage");
  await Promise.all([Order, User, Wallet, Ledger, Log, Experience, History, Levels, MembershipHistory, Settings,
    Mission, Progress, Referral, Coupon, Usage].map((row) => row.init()));
  await Levels.create({ kind: "vip", code: "bronze", titleFa: "VIP", minTotalPurchase: 75, benefits: { xpMultiplier: 1.5 } });
  const { refundCancelledOrder } = load("lib/hybrid-checkout");
  const { credit, debit } = load("lib/loyalty/wallet.service");
  const { grantXp } = load("lib/loyalty/experience.service");
  const { trackEvent, claimMissionReward, getUserMissions } = load("lib/loyalty/mission.service");
  const { referralRewardKeys } = load("lib/loyalty/referral.policy");
  const { rewardReferralOnFirstPurchase, getReferralStats } = load("lib/loyalty/referral.service");
  const { onSuccessfulPurchase } = load("lib/loyalty/purchase.hooks");
  let sequence = 0;
  const id = (row) => String(row._id);
  const user = (extra = {}) => User.create({ mobile: "0912" + String(++sequence).padStart(7, "0"), ...extra });
  const order = async (customer, { price = 100, qualified = true, ...extra } = {}) => {
    const row = await Order.create({ user: customer._id, totalPrice: price, finalPrice: price,
      paymentStatus: "paid", paymentGateway: "zarinpal", loyaltyQualifyingAmount: qualified ? price : undefined, ...extra });
    if (qualified) await User.updateOne({ _id: customer._id }, {
      $inc: { successfulOrders: 1, totalPurchase: price }, $push: { loyaltyProcessedOrders: row._id },
    });
    return row;
  };
  const cancel = (row) => refundCancelledOrder(id(row), admin, { status: "cancelled" });
  const review = async (row) => (await Order.findById(row._id).select("+loyaltyReversal")).loyaltyReversal;
  const balance = async (customer) => (await Wallet.findOne({ user: customer._id })).balance;
  const cashback = (customer, row) => credit({
    userId: id(customer), amount: 25, type: "cashback", idempotencyKey: "cashback:" + id(row),
    ref: { kind: "Order", item: row._id }, notify: null,
  });
  const xp = (customer, row, key = "test-xp:" + id(row)) => grantXp({
    userId: id(customer), amount: 20, reason: "purchase", idempotencyKey: key,
    ref: { kind: "Order", item: id(row) },
  });

  await t.test("full, partial and spent cashback preserve customer deposits and produce one refund", async () => {
    for (const spent of [0, 10, 25]) {
      const customer = await user();
      const row = await order(customer);
      assert.equal((await cashback(customer, row)).ok, true);
      if (spent) assert.equal((await debit({ userId: id(customer), type: "payment",
        amount: spent, idempotencyKey: "unrelated-spend:" + id(row) })).ok, true);
      await credit({ userId: id(customer), type: "charge", amount: 40, idempotencyKey: "deposit:" + id(row), notify: null });
      const [settled, duplicate] = await Promise.all([cancel(row), cancel(row)]);
      const winner = settled ?? duplicate;
      assert.equal([settled, duplicate].filter(Boolean).length, 1);
      assert.equal(winner.cashbackRecoveredAmount, 25 - spent);
      assert.equal(winner.walletRefundedAmount, 75 + spent);
      assert.equal(await balance(customer), 140);
      assert.equal(await Ledger.countDocuments({ idempotencyKey: "refund:" + id(row) }), 1);
      assert.equal((await review(row)).reviewPending, spent > 0);
      if (spent) {
        const [item] = (await review(row)).items;
        assert.deepEqual([item.kind, item.awarded, item.recovered], ["cashback", 25, 25 - spent]);
      }
      assert.equal((await cashback(customer, row)).duplicate, true);
      assert.equal(await cancel(row), null);
    }
  });

  await t.test("exact multiplier and level/totals; insufficient XP is reviewed without debt", async () => {
    const customer = await user({ vipTier: "bronze" });
    const row = await order(customer);
    await User.updateOne({ _id: customer._id }, { $set: { firstSuccessfulOrder: row._id } });
    assert.equal((await xp(customer, row)).totalXp, 30);
    await cancel(row);
    const reversed = await History.findOne({ user: customer._id, reason: "reward_reversal" });
    assert.deepEqual([reversed.amount, reversed.multiplier], [-30, 1.5]);
    const stored = await User.findById(customer._id);
    assert.deepEqual([stored.totalPurchase, stored.successfulOrders, stored.vipTier], [0, 0, undefined]);
    assert.equal(stored.firstSuccessfulOrder, undefined);
    assert.equal((await MembershipHistory.findOne({ user: customer._id, kind: "vip" })).to, null);
    assert.equal((await xp(customer, row, "late-xp")).skipped, true);
    await onSuccessfulPurchase({ orderId: id(row) });
    assert.equal(await History.countDocuments({ user: customer._id }), 2);

    const other = await user();
    const limited = await order(other);
    await xp(other, limited);
    await Experience.updateOne({ user: other._id }, { $set: { totalXp: 7, monthlyXp: 7 } });
    await cancel(limited);
    assert.equal((await Experience.findOne({ user: other._id })).totalXp, 0);
    const [item] = (await review(limited)).items;
    assert.deepEqual([item.kind, item.awarded, item.recovered], ["xp", 20, 7]);
  });

  await t.test("qualifying purchase snapshots are written once and VIP is recomputed from retained purchases", async () => {
    const customer = await user();
    const cancelled = await order(customer, { price: 100, qualified: false });
    const retained = await order(customer, { price: 60, qualified: false });
    await Promise.all([onSuccessfulPurchase({ orderId: id(cancelled) }), onSuccessfulPurchase({ orderId: id(cancelled) })]);
    await onSuccessfulPurchase({ orderId: id(retained) });
    assert.equal((await Order.findById(cancelled._id)).loyaltyQualifyingAmount, 100);
    const before = await User.findById(customer._id);
    assert.deepEqual([before.totalPurchase, before.successfulOrders, before.vipTier], [160, 2, "bronze"]);
    await Promise.all([cancel(cancelled), onSuccessfulPurchase({ orderId: id(cancelled) })]);
    const after = await User.findById(customer._id);
    assert.deepEqual([after.totalPurchase, after.successfulOrders, after.vipTier], [60, 1, undefined]);
    assert.equal(String(after.firstSuccessfulOrder), id(retained));
  });

  await t.test("referral reverses only ledger entries with the original qualifying order and source expiry", async () => {
    const referrer = await user();
    const referee = await user();
    const row = await order(referee);
    const otherOrder = await order(referee);
    const referral = await Referral.create({ referrer: referrer._id, referee: referee._id, code: "KA-LOCAL1",
      firstOrder: row._id, referrerReward: 40, refereeReward: 15, xpReward: 30, status: "rewarded",
      referrerRewardedAt: new Date(), refereeRewardedAt: new Date(), xpRewardedAt: new Date() });
    const keys = referralRewardKeys(id(referral));
    const ref = { kind: "Referral", item: referral._id };
    const expiresAt = new Date(Date.now() - 10_000);
    await credit({ userId: id(referrer), amount: 100, type: "charge", idempotencyKey: "referrer-deposit", notify: null });
    await credit({ userId: id(referrer), amount: 40, type: "referral_reward", idempotencyKey: keys.referrer, ref, notify: null });
    const expired = await credit({ userId: id(referee), amount: 15, type: "gift",
      idempotencyKey: keys.referee, ref, expiresAt, notify: null });
    await grantXp({ userId: id(referrer), amount: 30, reason: "referral", idempotencyKey: keys.xp,
      ref: { kind: "Referral", item: id(referral) }, qualifyingOrderId: id(row) });
    await cancel(otherOrder);
    assert.equal(await balance(referrer), 140);
    assert.equal((await getReferralStats(id(referrer))).successful, 1);
    await cancel(row);
    assert.equal(await balance(referrer), 100);
    assert.equal((await Experience.findOne({ user: referrer._id })).totalXp, 0);
    assert.equal((await Referral.findById(referral._id)).reversedAt instanceof Date, true);
    assert.equal((await getReferralStats(id(referrer))).successful, 0);
    assert.equal(await Ledger.countDocuments({ user: referrer._id, type: "reward_reversal" }), 1);
    const bucket = (await Wallet.findOne({ user: referee._id })).expiringCredits[0];
    assert.equal(String(bucket.sourceTx), id(expired.transaction));
    assert.equal(bucket.expiresAt.getTime(), expiresAt.getTime());
    const [item] = (await review(row)).items;
    assert.deepEqual([item.kind, item.reason, item.awarded, item.recovered], ["referral", "expired", 15, 0]);
    assert.equal((await rewardReferralOnFirstPurchase(id(referee), id(row), 100)).rewarded, false);
  });

  await t.test("mission threshold accounts for later purchases and serializes claims", async () => {
    const mission = await Mission.create({ title: "Test", period: "once", metric: "purchase_count",
      target: 2, reward: { walletCredit: 30, xp: 20 } });
    const customer = await user();
    const [first, second, third] = [await order(customer), await order(customer), await order(customer)];
    const track = (row) => trackEvent({ userId: id(customer), metric: "purchase_count", value: 1,
      qualifyingOrderId: id(row), idempotencyKey: "order:" + id(row) + ":purchase_count" });
    await Promise.all([track(first), track(second), track(second)]);
    await track(third);
    let progress = await Progress.findOne({ user: customer._id, mission: mission._id });
    assert.deepEqual([progress.progress, progress.completed, progress.rewardClaimed], [3, true, true]);
    assert.equal((await claimMissionReward(id(customer), mission, progress.periodKey)).claimed, false);
    await cancel(first);
    progress = await Progress.findById(progress._id);
    assert.equal(progress.completed, true);
    assert.equal(await Ledger.countDocuments({ user: customer._id, type: "reward_reversal" }), 0);
    await cancel(second);
    progress = await Progress.findById(progress._id);
    assert.deepEqual([progress.progress, progress.completed, progress.rewardClaimed], [1, false, true]);
    assert.equal(await Ledger.countDocuments({ user: customer._id, type: "reward_reversal", amount: 30 }), 1);
    assert.equal((await Experience.findOne({ user: customer._id })).totalXp, 0);
    await track(second);
    assert.equal((await Progress.findById(progress._id)).progress, 1);
    assert.equal((await getUserMissions(id(customer))).find((row) => id(row) === id(mission)).rewardReversed, true);
  });

  await t.test("valid coupon is released while expired coupon usage is retained", async () => {
    for (const valid of [true, false]) {
      const customer = await user();
      const row = await order(customer);
      const coupon = await Coupon.create({ code: valid ? "VALID" : "EXPIRED", type: "fixed", value: 5, usedCount: 1,
        expiresAt: new Date(Date.now() + (valid ? 3_600_000 : -3_600_000)) });
      await Usage.create({ user: customer._id, coupon: coupon._id, order: row._id, discountAmount: 5, usageSlot: 1 });
      await cancel(row);
      assert.equal(await Usage.countDocuments({ order: row._id, releasedAt: null }), valid ? 0 : 1);
      assert.equal((await Coupon.findById(coupon._id)).usedCount, valid ? 0 : 1);
    }
  });

  await t.test("wallet refund restores only live promotional tender with its original source and expiration", async () => {
    const customer = await user();
    const row = await order(customer, { paymentGateway: "wallet" });
    const wallet = await Wallet.create({ user: customer._id, balance: 0 });
    const expiresAt = new Date(Date.now() + 3_600_000);
    const live = new mongoose.Types.ObjectId();
    await Ledger.create({ wallet: wallet._id, user: customer._id, amount: 100, status: "completed", type: "payment",
      balanceAfter: 0, idempotencyKey: "legacy-payment", ref: { kind: "Order", item: row._id },
      meta: { creditSources: [{ amount: 30, sourceTx: live, expiresAt },
        { amount: 20, sourceTx: new mongoose.Types.ObjectId(), expiresAt: new Date(Date.now() - 3_600_000) }] } });
    await cancel(row);
    const stored = await Wallet.findById(wallet._id);
    assert.equal(stored.balance, 80);
    assert.equal(stored.expiringCredits.length, 1);
    const [bucket] = stored.expiringCredits;
    assert.deepEqual([bucket.amount, String(bucket.sourceTx), bucket.expiresAt], [30, String(live), expiresAt]);
  });

  await t.test("historical evidence is never inferred and the administrator review is deduplicated and private", async () => {
    const mission = await Mission.create({ title: "Legacy", period: "once", metric: "purchase_count",
      target: 2, reward: { walletCredit: 30 } });
    const customer = await user({ totalPurchase: 100, successfulOrders: 1 });
    const row = await order(customer, { qualified: false, paymentGateway: "wallet" });
    const progress = await Progress.create({ user: customer._id, mission: mission._id, periodKey: "once",
      progress: 2, completed: true, processedEventKeys: ["order:" + id(row) + ":purchase_count"] });
    const legacyXpKey = "xp:purchase:" + id(row);
    await Experience.create({ user: customer._id, totalXp: 12, monthlyXp: 12, appliedXpKeys: [legacyXpKey] });
    assert.equal((await xp(customer, row, legacyXpKey)).ok, false);
    const results = await Promise.all([cancel(row), cancel(row), cancel(row)]);
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal((await Order.findById(row._id)).loyaltyReversal, undefined);
    assert.equal((await User.findById(customer._id)).totalPurchase, 100);
    assert.equal(await Ledger.countDocuments({ user: customer._id }), 0);
    assert.equal((await Experience.findOne({ user: customer._id })).totalXp, 12);
    assert.equal((await Progress.findById(progress._id)).progress, 2);
    assert.equal((await claimMissionReward(id(customer), mission, "once")).claimed, false);
    const api = load("app/api/admin/order/loyalty-reversals/route");
    const { items } = await (await api.GET()).json();
    const matches = items.filter((item) => item._id === id(row));
    assert.equal(matches.length, 1);
    assert.deepEqual(matches[0].loyaltyReversal.items.map((item) => item.kind),
      ["refund_source", "qualifying_totals", "xp", "mission"]);
    const request = () => new Request("https://shop.example.test/api/admin/order/loyalty-reversals", {
      method: "PATCH", headers: { origin: "https://shop.example.test" }, body: JSON.stringify({ id: id(row) }),
    });
    assert.equal((await api.PATCH(request())).status, 200);
    const at = (await review(row)).reviewedAt.getTime();
    assert.equal((await api.PATCH(request())).status, 200);
    assert.equal((await review(row)).reviewedAt.getTime(), at);
    actor = { user: { id: id(customer), role: "user" } };
    assert.equal((await api.GET()).status, 403);
    assert.equal((await api.PATCH(request())).status, 403);
  });

  await t.test("transaction failure rolls back refund, XP, wallet log and order status", async () => {
    const customer = await user();
    const row = await order(customer);
    await xp(customer, row);
    const create = History.create;
    History.create = async () => { throw new Error("synthetic transaction failure"); };
    try { await assert.rejects(cancel(row), /synthetic transaction failure/); }
    finally { History.create = create; }
    assert.equal((await Order.findById(row._id)).status, "pending");
    assert.equal(await Ledger.countDocuments({ user: customer._id }), 0);
    assert.equal(await Log.countDocuments({ user: customer._id }), 0);
    assert.equal((await Experience.findOne({ user: customer._id })).totalXp, 20);
    await cancel(row);
    assert.equal((await Experience.findOne({ user: customer._id })).totalXp, 0);
    assert.equal(await balance(customer), 100);
  });
});

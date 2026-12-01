import type { ClientSession, Types } from "mongoose";
import Experience from "@/model/Loyalty Club/Experience";
import ExperienceHistory from "@/model/Loyalty Club/ExperienceHistory";
import MembershipHistory from "@/model/Loyalty Club/MembershipHistory";
import MissionProgress from "@/model/Loyalty Club/MissionProgress";
import Referral from "@/model/Loyalty Club/Referral";
import Wallet from "@/model/Loyalty Club/Wallet";
import WalletLog from "@/model/Loyalty Club/WalletLog";
import WalletTransaction, { type IWalletTransaction } from "@/model/Loyalty Club/WalletTransaction";
import Order from "@/model/Order";
import User from "@/model/User";
import { getLevels, levelForXp, vipForPurchase } from "./experience.service";
import { referralRewardKeys } from "./referral.policy";

type Kind = "cashback" | "xp" | "referral" | "mission" | "qualifying_totals" | "refund_source";
type Unit = "toman" | "xp";
export type LoyaltyReviewItem = {
  kind: Kind;
  reason: "missing_attribution" | "unrecoverable" | "expired";
  unit?: Unit;
  awarded?: number;
  recovered?: number;
  source?: Types.ObjectId;
};
type CancelledOrder = {
  _id: Types.ObjectId;
  user?: Types.ObjectId | null;
  loyaltyQualifyingAmount?: number;
  cashbackAuthorizedAt?: Date;
};
type XpAward = { _id: Types.ObjectId; user: Types.ObjectId; amount: number; createdAt: Date; multiplier?: number };
type CreditBucket = { amount: number; sourceTx?: Types.ObjectId; expiresAt: Date };
type PurchaseContribution = { order: Types.ObjectId; key: string; amount: number };
const whole = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const same = (left: unknown, right: unknown) => left != null && right != null && String(left) === String(right);

function unrecovered(items: LoyaltyReviewItem[], kind: Kind, unit: Unit, source: Types.ObjectId, awarded: number,
  recovered: number, reason: LoyaltyReviewItem["reason"] = "unrecoverable") {
  if (recovered < awarded) items.push({ kind, unit, source, awarded, recovered, reason });
}

async function remainingWalletAward(award: IWalletTransaction, now: Date, session: ClientSession) {
  const wallet = await Wallet.findOne({ _id: award.wallet, user: award.user }).session(session);
  if (!wallet || !whole(wallet.balance) || !whole(award.amount)) {
    return { wallet, amount: 0, reason: "missing_attribution" as const };
  }
  const buckets: CreditBucket[] = wallet.expiringCredits;
  if (buckets.some((bucket) => !whole(bucket.amount) || !Number.isFinite(bucket.expiresAt?.getTime()))
    || buckets.reduce((total, bucket) => total + bucket.amount, 0) > wallet.balance) {
    return { wallet, amount: 0, reason: "missing_attribution" as const };
  }
  if (award.expiresAt) {
    if (award.expiresAt <= now) return { wallet, amount: 0, reason: "expired" as const };
    const sources = buckets.filter((bucket) => same(bucket.sourceTx, award._id));
    if (sources.some((bucket) => bucket.expiresAt.getTime() !== award.expiresAt!.getTime())) {
      return { wallet, amount: 0, reason: "missing_attribution" as const };
    }
    return { wallet, amount: Math.min(award.amount, sources.reduce((sum, bucket) => sum + bucket.amount, 0)) };
  }

  // Permanent money has no per-credit bucket. A contiguous versioned log
  // proves a lower bound: any later withdrawal could have spent this award.
  // Later deposits never increase the amount attributable to this source.
  const start = await WalletLog.findOne({ wallet: wallet._id, user: award.user, transaction: award._id,
    success: true, action: "credit_" + award.type }).session(session).lean();
  if (!start || !whole(start.walletVersion) || !whole(wallet.version) || start.walletVersion > wallet.version
    || !whole(start.balanceBefore) || !whole(start.balanceAfter) || start.balanceAfter !== award.balanceAfter
    || start.balanceAfter - start.balanceBefore !== award.amount) {
    return { wallet, amount: 0, reason: "missing_attribution" as const };
  }
  const later = await WalletLog.find({ wallet: wallet._id, user: award.user, success: true,
    walletVersion: { $gt: start.walletVersion } }).sort({ walletVersion: 1 }).session(session).lean();
  let version = start.walletVersion;
  let balance = start.balanceAfter;
  let remaining = award.amount;
  for (const log of later) {
    if (log.walletVersion !== ++version || log.balanceBefore !== balance || !whole(log.balanceAfter)) {
      return { wallet, amount: 0, reason: "missing_attribution" as const };
    }
    remaining = Math.max(0, remaining - Math.max(0, balance - log.balanceAfter));
    balance = log.balanceAfter;
  }
  if (version !== wallet.version || balance !== wallet.balance) {
    return { wallet, amount: 0, reason: "missing_attribution" as const };
  }
  const permanent = wallet.balance - buckets.reduce((total, bucket) => total + bucket.amount, 0);
  return { wallet, amount: Math.min(remaining, permanent) };
}

export async function recoverCashbackFromRefund(order: CancelledOrder, offsetCapacity: number, now: Date,
  session: ClientSession, items: LoyaltyReviewItem[]) {
  const key = "cashback:" + order._id;
  const awards = await WalletTransaction.find({ user: order.user, type: "cashback", status: "completed",
    $or: [{ "ref.kind": "Order", "ref.item": order._id }, { idempotencyKey: key }] }).session(session);
  if (!awards.length && !order.cashbackAuthorizedAt) return 0;
  if (awards.length !== 1 || awards[0].idempotencyKey !== key || awards[0].ref?.kind !== "Order"
    || !same(awards[0].ref?.item, order._id) || !whole(awards[0].amount)) {
    items.push({ kind: "cashback", reason: "missing_attribution" });
    return 0;
  }
  const award = awards[0];
  // Keep the existing settlement offset, but never offset expiring credit
  // against the refund. Expiring awards are removed only from their own bucket.
  if (award.expiresAt) {
    await recoverWalletAward(award, "cashback", order, now, session, items);
    return 0;
  }
  const available = await remainingWalletAward(award, now, session);
  const recovered = Math.min(available.amount, Math.max(0, offsetCapacity));
  unrecovered(items, "cashback", "toman", award._id, award.amount, recovered, available.reason);
  return recovered;
}

async function recoverWalletAward(award: IWalletTransaction, kind: Kind, order: CancelledOrder, now: Date,
  session: ClientSession, items: LoyaltyReviewItem[]) {
  const key = "reward-reversal:" + award._id;
  if (await WalletTransaction.exists({ idempotencyKey: key }).session(session)) return;
  if (!whole(award.amount)) { items.push({ kind, source: award._id, reason: "missing_attribution" }); return; }
  const { wallet, amount, reason } = await remainingWalletAward(award, now, session);
  unrecovered(items, kind, "toman", award._id, award.amount, amount, reason);
  if (!wallet || !amount) return;
  const before = wallet.balance;
  if (award.expiresAt) {
    let remaining = amount;
    for (const bucket of wallet.expiringCredits) {
      if (!same(bucket.sourceTx, award._id)) continue;
      const taken = Math.min(remaining, bucket.amount);
      bucket.amount -= taken;
      remaining -= taken;
    }
    wallet.expiringCredits = wallet.expiringCredits.filter((bucket: CreditBucket) => bucket.amount > 0);
  }
  wallet.balance -= amount;
  wallet.version += 1;
  await wallet.save({ session });
  const [entry] = await WalletTransaction.create([{
    wallet: wallet._id, user: award.user, type: "reward_reversal", status: "completed",
    amount, balanceAfter: wallet.balance, idempotencyKey: key,
    ref: { kind: "Order", item: order._id }, meta: { reversalOf: award._id },
    description: "بازپس‌گیری پاداش وابسته به سفارش لغوشده",
  }], { session });
  await WalletLog.create([{
    wallet: wallet._id, user: award.user, action: "debit_reward_reversal", success: true, amount,
    balanceBefore: before, balanceAfter: wallet.balance, walletVersion: wallet.version, transaction: entry._id,
  }], { session });
}

async function reverseXp(award: XpAward, kind: Kind, order: CancelledOrder, session: ClientSession, items: LoyaltyReviewItem[]) {
  const idempotencyKey = "xp:reversal:" + award._id;
  if (await ExperienceHistory.exists({ idempotencyKey }).session(session)) return;
  if (!whole(award.amount) || !award.amount || !Number.isFinite(award.createdAt?.getTime())) {
    items.push({ kind, source: award._id, reason: "missing_attribution" });
    return;
  }
  const experience = await Experience.findOne({ user: award.user }).session(session);
  const laterDebits = await ExperienceHistory.find({
    user: award.user, amount: { $lt: 0 }, createdAt: { $gte: award.createdAt }, reversalOf: null,
  }).select("amount").session(session).lean();
  if (laterDebits.some((row) => !Number.isSafeInteger(row.amount))) {
    items.push({ kind, source: award._id, reason: "missing_attribution" });
    return;
  }
  const remaining = laterDebits.reduce((value, row) => Math.max(0, value + row.amount), award.amount);
  const available = whole(experience?.totalXp) && whole(experience?.monthlyXp)
    ? Math.min(remaining, experience.totalXp, experience.monthlyXp) : 0;
  unrecovered(items, kind, "xp", award._id, award.amount, available);
  if (!experience || !available) return;
  experience.totalXp -= available;
  experience.monthlyXp -= available;
  const before = experience.level;
  experience.level = levelForXp(experience.totalXp, (await getLevels()).level);
  await experience.save({ session });
  if (before !== experience.level) await MembershipHistory.create([{
    user: award.user, kind: "level", from: before, to: experience.level, reason: "xp_threshold",
  }], { session });
  await ExperienceHistory.create([{
    user: award.user, amount: -available, multiplier: award.multiplier, reason: "reward_reversal",
    idempotencyKey, ref: { kind: "Order", item: order._id }, reversalOf: award._id,
    description: "برگشت امتیاز سفارش لغوشده",
  }], { session });
}

async function reverseQualifyingTotals(order: CancelledOrder, session: ClientSession, items: LoyaltyReviewItem[]) {
  const user = await User.findById(order.user).session(session);
  const amount = order.loyaltyQualifyingAmount;
  const processed: Types.ObjectId[] = user?.loyaltyProcessedOrders ?? [];
  if (!user || !whole(amount) || !processed.some((id) => same(id, order._id))
    || !whole(user.successfulOrders) || !user.successfulOrders || !whole(user.totalPurchase) || user.totalPurchase < amount) {
    items.push({ kind: "qualifying_totals", reason: "missing_attribution" });
    return;
  }
  const retained = processed.filter((id) => !same(id, order._id));
  user.loyaltyProcessedOrders = retained;
  user.totalPurchase -= amount;
  user.successfulOrders--;
  if (same(user.firstSuccessfulOrder, order._id)) {
    const remaining = await Order.find({
      _id: { $in: user.loyaltyProcessedOrders }, user: user._id, status: { $ne: "cancelled" }, paymentStatus: "paid",
    }).select("_id").session(session).lean();
    const ids = new Set(remaining.map((row) => String(row._id)));
    user.firstSuccessfulOrder = retained.find((id) => ids.has(String(id)));
  }
  const before = user.vipTier ?? null;
  const next = vipForPurchase(user.totalPurchase, (await getLevels()).vip);
  user.vipTier = next ?? undefined;
  await user.save({ session });
  if (before !== next) await MembershipHistory.create([{
    user: user._id, kind: "vip", from: before, to: next, reason: "purchase_threshold",
  }], { session });
}

async function reverseAttributedRewards(input: {
  kind: "mission" | "referral";
  reference: Types.ObjectId;
  wallet: Array<{ key: string; user: Types.ObjectId; type: string; expected?: number }>;
  xp: { key: string; user: Types.ObjectId; expected?: number };
}, order: CancelledOrder, now: Date, session: ClientSession, items: LoyaltyReviewItem[]) {
  const ref = input.kind === "mission" ? "Mission" : "Referral";
  for (const expected of input.wallet) {
    const award = await WalletTransaction.findOne({ idempotencyKey: expected.key, user: expected.user, type: expected.type,
      status: "completed", "ref.kind": ref, "ref.item": input.reference }).session(session);
    if (award) await recoverWalletAward(award, input.kind, order, now, session, items);
    else if (expected.expected == null || expected.expected > 0) {
      items.push({ kind: input.kind, source: input.reference, reason: "missing_attribution", unit: "toman", awarded: expected.expected });
    }
  }
  const xp = await ExperienceHistory.findOne({ idempotencyKey: input.xp.key, user: input.xp.user, reason: input.kind,
    "ref.kind": ref, "ref.item": input.reference }).session(session);
  if (xp && xp.amount > 0) await reverseXp(xp, input.kind, order, session, items);
  else if (xp || input.xp.expected == null || input.xp.expected > 0) {
    items.push({ kind: input.kind, source: input.reference, reason: "missing_attribution", unit: "xp" });
  }
}

async function reverseReferral(order: CancelledOrder, now: Date, session: ClientSession, items: LoyaltyReviewItem[]) {
  const referral = await Referral.findOneAndUpdate(
    { referee: order.user, firstOrder: order._id, reversedAt: null },
    { $set: { reversedAt: now }, $unset: { processingToken: 1, processingStartedAt: 1, processingExpiresAt: 1 } },
    { session, returnDocument: "before" },
  );
  if (!referral) return;
  const keys = referralRewardKeys(String(referral._id));
  await reverseAttributedRewards({
    kind: "referral", reference: referral._id,
    wallet: [
      { key: keys.referrer, user: referral.referrer, type: "referral_reward",
        expected: referral.referrerRewardedAt || referral.status === "rewarded" ? referral.referrerReward : 0 },
      { key: keys.referee, user: referral.referee, type: "gift",
        expected: referral.refereeRewardedAt || referral.status === "rewarded" ? referral.refereeReward : 0 },
    ],
    xp: { key: keys.xp, user: referral.referrer,
      expected: referral.xpRewardedAt || referral.status === "rewarded" ? referral.xpReward : 0 },
  }, order, now, session, items);
}

async function reverseMissionProgress(order: CancelledOrder, now: Date, session: ClientSession, items: LoyaltyReviewItem[]) {
  const keys = new Set([`order:${order._id}:purchase_count`, `order:${order._id}:purchase_amount`]);
  const progressRows = await MissionProgress.find({
    user: order.user,
    $or: [{ "purchaseContributions.order": order._id }, { processedEventKeys: { $in: [...keys] } }],
  }).session(session);
  for (const progress of progressRows) {
    const contributions: PurchaseContribution[] = progress.purchaseContributions;
    const eventKeys: string[] = progress.processedEventKeys;
    const recorded = contributions.filter((row) => same(row.order, order._id));
    const appliedKeys = eventKeys.filter((key) => keys.has(key));
    const amount = recorded.reduce((total, row) => total + row.amount, 0);
    if (!recorded.length || appliedKeys.some((key) => !recorded.some((row) => row.key === key))
      || recorded.some((row) => !whole(row.amount) || !appliedKeys.includes(row.key))
      || new Set(recorded.map((row) => row.key)).size !== recorded.length
      || !whole(amount) || !whole(progress.progress) || progress.progress < amount || (progress.completed && !whole(progress.qualificationTarget))) {
      items.push({ kind: "mission", source: progress._id, reason: "missing_attribution" });
      progress.rewardReviewRequiredAt = now;
      await progress.save({ session });
      continue;
    }
    progress.progress -= amount;
    progress.purchaseContributions = contributions.filter((row) => !same(row.order, order._id));
    // Keep processedEventKeys as historical evidence and for retry protection.
    const invalidated = progress.completed && progress.progress < progress.qualificationTarget;
    if (invalidated) {
      progress.completed = false;
      progress.completedAt = undefined;
    }
    if (invalidated && progress.rewardClaimed && !progress.rewardReversedAt) {
      progress.rewardReversedAt = now;
      const prefix = `mission:${progress.mission}:${progress.user}:${progress.periodKey}`;
      await reverseAttributedRewards({
        kind: "mission", reference: progress.mission,
        wallet: [{ key: prefix + ":wallet", user: progress.user, type: "mission_reward", expected: progress.rewardWalletAmount }],
        xp: { key: prefix + ":xp", user: progress.user, expected: progress.rewardXpRequested },
      }, order, now, session, items);
    }
    await progress.save({ session });
  }
}

export async function reverseOrderLoyalty(order: CancelledOrder, now: Date, session: ClientSession, items: LoyaltyReviewItem[]) {
  await reverseQualifyingTotals(order, session, items);
  const awards = await ExperienceHistory.find({
    user: order.user, "ref.kind": "Order", "ref.item": order._id, amount: { $gt: 0 },
    reason: { $in: ["first_purchase", "purchase", "consecutive_purchase"] },
  }).sort({ createdAt: 1, _id: 1 }).session(session);
  for (const award of awards) await reverseXp(award, "xp", order, session, items);
  const xpKeys = ["first-purchase", "purchase", "consecutive"].map((kind) => `xp:${kind}:${order._id}`);
  const recordedKeys = new Set(awards.map((award) => award.idempotencyKey));
  if (await Experience.exists({
    user: order.user, appliedXpKeys: { $in: xpKeys.filter((key) => !recordedKeys.has(key)) },
  }).session(session)) {
    items.push({ kind: "xp", reason: "missing_attribution", unit: "xp" });
  }
  await reverseReferral(order, now, session, items);
  await reverseMissionProgress(order, now, session, items);
}

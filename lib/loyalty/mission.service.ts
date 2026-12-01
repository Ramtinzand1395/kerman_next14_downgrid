// lib/loyalty/mission.service.ts
// موتور ماموریت‌ها:
// - رویدادهای سیستم (خرید، نظر، ورود، رفرال) با trackEvent به این سرویس گزارش می‌شوند.
// - پیشرفت و پاداش در یک تراکنش روی MissionProgress و دفترهای مربوط ثبت می‌شوند.
// - رسیدن به هدف → completed؛ پرداخت پاداش با claimMissionReward (idempotent) انجام می‌شود.
import Mission, { IMission } from "@/model/Loyalty Club/Mission";
import MissionProgress from "@/model/Loyalty Club/MissionProgress";
import { notifyUser } from "@/lib/notifications/service";
import { credit } from "./wallet.service";
import { grantXp } from "./experience.service";
import { MissionMetric } from "@/types/loyalty";
import { periodKey } from "./dateKeys";
import mongoose from "mongoose";
import { authorizeOrderAward, type DeferredLoyaltyEffects } from "./order-award-fence";

export interface TrackEventInput {
  userId: string;
  metric: MissionMetric;
  /** مقدار رویداد — مثلاً ۱ برای یک خرید، یا مبلغ سفارش برای purchase_amount */
  value: number;
  /** مبلغ سفارش برای فیلتر minOrderAmount */
  orderAmount?: number;
  /** کلید ثابت رویداد برای جلوگیری از افزایش مجدد در retry */
  idempotencyKey?: string;
  qualifyingOrderId?: string;
}

/** ماموریت‌های فعالِ منطبق با رویداد را پیدا و پیشرفت را به‌روز می‌کند */
export async function trackEvent(input: TrackEventInput): Promise<void> {
  const now = new Date();
  const missions = await Mission.find({
    isActive: true,
    metric: input.metric,
    $and: [
      { $or: [{ startsAt: { $exists: false } }, { startsAt: null }, { startsAt: { $lte: now } }] },
      { $or: [{ endsAt: { $exists: false } }, { endsAt: null }, { endsAt: { $gte: now } }] },
    ],
  }).lean();

  for (const mission of missions) {
    // فیلتر حداقل مبلغ خرید
    if (
      (mission.metric === "purchase_count" || mission.metric === "purchase_amount") &&
      mission.minOrderAmount &&
      (input.orderAmount ?? 0) < mission.minOrderAmount
    ) {
      continue;
    }

    const key = periodKey(mission.period, now);
    const inc = mission.metric === "purchase_amount" ? Math.round(input.value) : input.value;

    if (!Number.isSafeInteger(inc) || inc <= 0) continue;
    await withMissionTransaction(async (session, effects) => {
      if (input.qualifyingOrderId && !await authorizeOrderAward(input.qualifyingOrderId, session, input.userId)) return;
      const owner = { user: input.userId, mission: mission._id };
      if (input.idempotencyKey && await MissionProgress.exists({
        ...owner, processedEventKeys: input.idempotencyKey,
      }).session(session)) return;
      let progress = await MissionProgress.findOne({ ...owner, periodKey: key }).session(session);
      if (!progress) {
        [progress] = await MissionProgress.create([{ ...owner, periodKey: key }], { session });
      }
      if (progress.completed && !input.qualifyingOrderId) return;
      if (!Number.isSafeInteger(progress.progress + inc)) throw new Error("MISSION_PROGRESS_OUT_OF_RANGE");
      progress.progress += inc;
      if (input.idempotencyKey) progress.processedEventKeys.push(input.idempotencyKey);
      if (input.qualifyingOrderId && input.idempotencyKey) {
        progress.purchaseContributions.push({ order: new mongoose.Types.ObjectId(input.qualifyingOrderId), key: input.idempotencyKey, amount: inc });
      }
      const target = progress.qualificationTarget ?? mission.target;
      const completed = !progress.completed && progress.progress >= target;
      if (completed) {
        progress.completed = true;
        progress.completedAt = now;
        progress.qualificationTarget = target;
      }
      await progress.save({ session });
      if (completed && !progress.rewardClaimed) {
        const progressId = progress._id;
        effects.push(() => notifyUser({
          userId: input.userId,
          title: "تکمیل ماموریت",
          message: `ماموریت «${mission.title}» را تکمیل کردید! پاداش شما به‌زودی اعمال می‌شود.`,
          type: "mission_complete",
          category: "loyalty",
          entityType: "Mission",
          entityId: mission._id,
          link: "/my-profile?step=9",
          eventKey: `MISSION_COMPLETE:${progressId}`,
        }).catch(() => {}));
        await claimReward(input.userId, mission, key, session, effects);
      }
    });
  }
}

async function withMissionTransaction<T>(work: (session: mongoose.ClientSession, effects: DeferredLoyaltyEffects) => Promise<T>) {
  const run = () => mongoose.connection.transaction(async (session) => {
    const effects: DeferredLoyaltyEffects = [];
    return { result: await work(session, effects), effects };
  });
  let committed;
  try { committed = await run(); }
  catch (error) {
    // Two initial events can race to insert the unique progress row.
    if ((error as { code?: number })?.code !== 11000) throw error;
    committed = await run();
  }
  for (const effect of committed.effects) await effect();
  return committed.result;
}

type ClaimableMission = Pick<IMission, "_id" | "title" | "reward">;

export async function claimMissionReward(userId: string, mission: ClaimableMission, key: string) {
  return withMissionTransaction((session, effects) => claimReward(userId, mission, key, session, effects));
}

async function claimReward(
  userId: string,
  mission: ClaimableMission,
  key: string,
  session: mongoose.ClientSession,
  effects: DeferredLoyaltyEffects,
): Promise<{ claimed: boolean }> {
  const locked = await MissionProgress.findOneAndUpdate(
    { user: userId, mission: mission._id, periodKey: key, completed: true, rewardClaimed: false,
      rewardReversedAt: null, rewardReviewRequiredAt: null },
    { $set: {
      rewardClaimed: true, rewardClaimedAt: new Date(),
      rewardWalletAmount: mission.reward.walletCredit, rewardXpRequested: mission.reward.xp,
    } },
    { returnDocument: "after", session },
  );
  if (!locked) return { claimed: false };

  if (mission.reward.walletCredit > 0) {
    const result = await credit({
      userId,
      amount: mission.reward.walletCredit,
      type: "mission_reward",
      idempotencyKey: `mission:${mission._id}:${userId}:${key}:wallet`,
      ref: { kind: "Mission", item: mission._id },
      session, afterCommit: effects,
      description: `پاداش ماموریت «${mission.title}»`,
      notify: {
        title: "پاداش ماموریت",
        message: `مبلغ ${mission.reward.walletCredit.toLocaleString("fa-IR")} تومان پاداش ماموریت «${mission.title}» به کیف پول شما اضافه شد.`,
      },
    });
    if (!result.ok) throw new Error("MISSION_WALLET_REWARD_FAILED");
  }

  if (mission.reward.xp > 0) {
    const result = await grantXp({
      userId,
      amount: mission.reward.xp,
      reason: "mission",
      idempotencyKey: `mission:${mission._id}:${userId}:${key}:xp`,
      ref: { kind: "Mission", item: mission._id.toString() },
      session, afterCommit: effects,
      description: `پاداش ماموریت «${mission.title}»`,
    });
    if (!result.ok) throw new Error("MISSION_XP_REWARD_FAILED");
  }

  return { claimed: true };
}

/** لیست ماموریت‌های فعال + پیشرفت کاربر در دوره جاری */
export async function getUserMissions(userId: string) {
  const now = new Date();
  const missions = await Mission.find({
    isActive: true,
    $and: [
      { $or: [{ startsAt: { $exists: false } }, { startsAt: null }, { startsAt: { $lte: now } }] },
      { $or: [{ endsAt: { $exists: false } }, { endsAt: null }, { endsAt: { $gte: now } }] },
    ],
  })
    .sort({ createdAt: -1 })
    .lean();

  const keys = [...new Set(missions.map((m) => periodKey(m.period, now)))];
  const progresses = await MissionProgress.find({
    user: userId,
    periodKey: { $in: keys },
  }).lean();

  const progressMap = new Map(
    progresses.map((p) => [`${p.mission.toString()}:${p.periodKey}`, p]),
  );

  return missions.map((m) => {
    const key = periodKey(m.period, now);
    const p = progressMap.get(`${m._id.toString()}:${key}`);
    return {
      ...m,
      target: p?.qualificationTarget ?? m.target,
      periodKey: key,
      progress: p?.progress ?? 0,
      completed: p?.completed ?? false,
      rewardClaimed: p?.rewardClaimed ?? false,
      rewardReversed: Boolean(p?.rewardReversedAt),
      rewardUnderReview: Boolean(p?.rewardReviewRequiredAt),
    };
  });
}

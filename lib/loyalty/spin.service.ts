import { randomInt } from "node:crypto";
import mongoose, { type ClientSession } from "mongoose";
import SpinHistory, { SpinPrize, type ISpinPrize, type PrizeSnapshot } from "@/model/Loyalty Club/SpinHistory";
import Coupon, { type ICoupon } from "@/model/Loyalty Club/Coupon";
import CouponUsage from "@/model/Loyalty Club/CouponUsage";
import User from "@/model/User";
import { profileRoute } from "@/lib/profileRoutes";
import { formatTehran } from "@/lib/campaigns/tehran";
import { notifyUser } from "@/lib/notifications/service";
import { credit } from "./wallet.service";
import { grantXp, getSettings } from "./experience.service";
import { dayKey } from "./dateKeys";
import { SPIN_SEGMENT_COLORS } from "./ui";
import { couponLimitReached, couponUserLimitReached, couponWindowError } from "./coupon.service";

function walletPrizeExpiry(prize: Pick<ISpinPrize, "expiryHours" | "expiresAt">, now: Date) {
  return prize.expiresAt ?? new Date(now.getTime() + (prize.expiryHours ?? 168) * 3_600_000);
}

export async function checkSpinPrize(prize: Pick<ISpinPrize, "type" | "isActive" | "weight" | "value" | "expiresAt" | "expiryHours"> & { coupon?: string | ISpinPrize["coupon"] }) {
  if (!prize.isActive || prize.weight <= 0) return;
  if (prize.type === "coupon") {
    const coupon = prize.coupon && await Coupon.findById(prize.coupon).lean();
    if (!coupon) return "کد تخفیف موجود را انتخاب کنید";
    return couponWindowError(coupon) ?? (couponLimitReached(coupon) ? "ظرفیت کد تخفیف تکمیل شده است" : undefined);
  }
  if (prize.type === "wallet_credit") {
    const now = new Date();
    if (!Number.isSafeInteger(prize.value) || prize.value <= 0) return "مبلغ اعتبار باید عدد صحیح و مثبت باشد";
    if (walletPrizeExpiry(prize, now) <= now) return "انقضای اعتبار باید در آینده باشد";
  }
}

async function couponHasAwardCapacity(coupon: ICoupon & { _id: mongoose.Types.ObjectId }, session?: ClientSession) {
  if (!coupon.usageLimit) return true;
  const remaining = coupon.usageLimit - coupon.usedCount;
  if (remaining <= 0) return false;
  const query = SpinHistory.aggregate<{ count: number }>([
    { $match: { coupon: coupon._id, applied: true } },
    { $lookup: {
      from: CouponUsage.collection.name,
      localField: "coupon", foreignField: "coupon",
      let: { winner: "$user", wonAt: "$createdAt" },
      pipeline: [
        { $match: { releasedAt: null, $expr: { $and: [
          { $eq: ["$user", "$$winner"] }, { $gte: ["$createdAt", "$$wonAt"] },
        ] } } },
        { $limit: 1 },
      ],
      as: "redemption",
    } },
    { $match: { "redemption.0": { $exists: false } } },
    { $limit: remaining },
    { $count: "count" },
  ]);
  if (session) query.session(session);
  const [outstanding] = await query;
  return (outstanding?.count ?? 0) < remaining;
}

function dailyPrizes(session?: ClientSession) {
  return SpinPrize.find({ isActive: true, weight: { $gt: 0 } })
    .sort({ order: 1, _id: 1 }).session(session ?? null).lean();
}

const segments = (prizes: { _id: unknown; title: string }[]) => prizes.map(({ _id, title }, index) => ({
  id: String(_id), title, color: SPIN_SEGMENT_COLORS[index % SPIN_SEGMENT_COLORS.length],
}));

async function availableCoupon(prize: ISpinPrize, user: string, now: Date, session: ClientSession) {
  if (!prize.coupon) return null;
  const coupon = await Coupon.findById(prize.coupon).session(session).lean();
  if (!coupon || couponWindowError(coupon, now) || couponLimitReached(coupon)) return null;
  if (await couponUserLimitReached(coupon, user, session)) return null;
  if (await SpinHistory.exists({ user, coupon: coupon._id, applied: true }).session(session)) return null;
  return await couponHasAwardCapacity(coupon, session) ? coupon : null;
}

class AwardError extends Error {}

export async function spin(user: string, requestId: string) {
  const settings = await getSettings();
  const afterCommit: (() => Promise<unknown>)[] = [];
  try {
    const result = await mongoose.connection.transaction(async session => {
      afterCommit.length = 0;
      // An actual write serializes all requests for this user, including different keys.
      const account = await User.findOneAndUpdate({ _id: user }, { $inc: { wheelDrawVersion: 1 } }, { session, timestamps: false })
        .select("firstName username").lean();
      if (!account) return { ok: false as const, error: "کاربر یافت نشد", status: 404 };
      const replay = await SpinHistory.findOne({ user, requestId }).session(session).lean();
      if (replay) {
        return { ok: true as const, prizeId: String(replay.prize), prize: replay.prizeSnapshot, segments: replay.segments ?? [] };
      }

      const now = new Date();
      const key = dayKey(now);
      if (!settings.spin.enabled) throw new AwardError("گردونه روزانه غیرفعال است");
      if (await SpinHistory.exists({ user, dayKey: key }).session(session)) {
        return { ok: false as const, status: 409, error: "شانس امروز به پایان رسیده است" };
      }
      const prizes = await dailyPrizes(session);
      const eligible: { prize: (typeof prizes)[number]; coupon: Awaited<ReturnType<typeof availableCoupon>> }[] = [];
      for (const prize of prizes) {
        if (prize.type === "wallet_credit" && (!Number.isSafeInteger(prize.value) || prize.value <= 0 || walletPrizeExpiry(prize, now) <= now)) continue;
        const coupon = prize.type === "coupon" ? await availableCoupon(prize, user, now, session) : null;
        if (prize.type === "coupon" && !coupon) continue;
        eligible.push({ prize, coupon });
      }
      if (!eligible.length) throw new AwardError("در حال حاضر جایزه قابل دریافت نیست");
      const total = eligible.reduce((sum, item) => sum + item.prize.weight, 0);
      let roll = randomInt(2 ** 32) / 2 ** 32 * total;
      const winner = eligible.find(item => (roll -= item.prize.weight) < 0) ?? eligible[eligible.length - 1];
      const { prize, coupon } = winner;
      const historyId = new mongoose.Types.ObjectId();
      const idempotencyKey = `spin:${historyId}`;
      const expiresAt = prize.type === "wallet_credit" ? walletPrizeExpiry(prize, now) : coupon?.expiresAt ?? undefined;
      const description = `جایزه گردونه: ${prize.title}`;

      if (prize.type === "wallet_credit") {
        const reward = await credit({
          userId: user, amount: prize.value, type: "spin_reward", expiresAt, session,
          idempotencyKey: `${idempotencyKey}:wallet`,
          ref: { kind: "SpinHistory", item: historyId }, description,
        });
        if (!reward.ok || reward.skipped) throw new AwardError(reward.error ?? "اعتبار جایزه ثبت نشد");
      } else if (prize.type === "xp" && prize.value > 0) {
        const reward = await grantXp({
          userId: user, amount: prize.value, reason: "spin", session, afterCommit,
          idempotencyKey: `${idempotencyKey}:xp`,
          ref: { kind: "SpinHistory", item: String(historyId) }, description, applyVipMultiplier: false,
        });
        if (!reward.ok || reward.skipped) throw new AwardError(reward.error ?? "امتیاز جایزه ثبت نشد");
      } else if (coupon) {
        // The write conflicts with checkout or edits to this coupon during the draw.
        // Checkout continues to enforce its own order, user and usage restrictions.
        await Coupon.updateOne({ _id: coupon._id }, {
          $inc: { wheelAwardVersion: 1 },
          ...(coupon.scope === "private" ? { $addToSet: { allowedUsers: user } } : {}),
        }, { session, timestamps: false });
      }

      const variables: Record<string, string> = {
        firstName: account.firstName || account.username || "کاربر",
        prizeTitle: prize.title,
        amount: (coupon?.value ?? prize.value).toLocaleString("fa-IR"),
        discountCode: coupon?.code ?? "",
        expiresAt: expiresAt ? formatTehran(expiresAt.toISOString()) : "",
      };
      const snapshot: PrizeSnapshot = {
        title: prize.title, type: prize.type, value: prize.value,
        discountCode: coupon?.code, expiresAt: expiresAt?.toISOString(),
        message: prize.winText?.replace(/\{(firstName|prizeTitle|amount|discountCode|expiresAt)\}/g,
          (_token: string, key: string) => variables[key]),
      };
      const drawnSegments = segments(prizes);
      await SpinHistory.create([{
        _id: historyId, user, dayKey: key, requestId, prize: prize._id, coupon: coupon?._id,
        prizeSnapshot: snapshot, segments: drawnSegments, applied: true,
      }], { session });

      if (prize.type !== "nothing") {
        afterCommit.push(() => notifyUser({
          userId: user, title: "نتیجه گردونه شانس", type: "spin_reward", category: "loyalty",
          message: prize.type === "free_shipping"
            ? "ارسال رایگان در اولین سفارش واجد شرایط به‌صورت خودکار اعمال می‌شود."
            : prize.type === "special_gift" ? `${description}؛ برای دریافت جایزه با پشتیبانی هماهنگ کنید.` : description,
          entityType: "SpinHistory", entityId: String(historyId), link: profileRoute("spin"),
          eventKey: `SPIN_REWARD:${historyId}`,
        }));
      }
      return { ok: true as const, prizeId: String(prize._id), prize: snapshot, segments: drawnSegments };
    });
    await Promise.allSettled(afterCommit.map(effect => effect()));
    return result;
  } catch (error) {
    if (error instanceof AwardError) return { ok: false as const, error: error.message, status: 400 };
    throw error;
  }
}

export async function getSpinStatus(user: string) {
  const [settings, prizes, history, today] = await Promise.all([
    getSettings(),
    dailyPrizes(),
    SpinHistory.find({ user }).sort({ createdAt: -1 }).limit(10).select("prizeSnapshot createdAt applied").lean(),
    SpinHistory.exists({ user, dayKey: dayKey() }),
  ]);
  const enabled = !!settings.spin.enabled;
  return {
    enabled,
    canSpin: enabled && !today && prizes.length > 0,
    segments: enabled ? segments(prizes) : [],
    bannerUrl: settings.spin.banner?.enabled ? settings.spin.banner.url : null,
    history,
  };
}

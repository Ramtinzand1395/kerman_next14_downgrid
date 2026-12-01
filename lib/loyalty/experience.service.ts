// lib/loyalty/experience.service.ts
// سرویس مدیریت XP، ارتقای Level و ارتقای VIP.
//
// جریان: grantXp → به‌روزرسانی اتمیک Experience → بررسی آستانه Level →
//        ثبت MembershipHistory + Notification در صورت ارتقا.
// VIP جداگانه با syncVipTier بر اساس مجموع خرید (User.totalPurchase) به‌روز می‌شود.
import mongoose from "mongoose";
import Experience from "@/model/Loyalty Club/Experience";
import ExperienceHistory from "@/model/Loyalty Club/ExperienceHistory";
import MembershipLevel from "@/model/Loyalty Club/MembershipLevel";
import MembershipHistory from "@/model/Loyalty Club/MembershipHistory";
import { notifyUser } from "@/lib/notifications/service";
import User from "@/model/User";
import { LevelCode, LEVEL_FA, VipTier, VIP_TIER_FA, XpReason } from "@/types/loyalty";
import LoyaltySettings from "@/model/Loyalty Club/LoyaltySettings";
import { authorizeOrderAward, type DeferredLoyaltyEffects } from "./order-award-fence";

// ---------- تنظیمات ----------

let settingsCache: { data: mongoose.HydratedDocument<import("@/model/Loyalty Club/LoyaltySettings").ILoyaltySettings> | null; at: number } | null = null;

/** تنظیمات سراسری — با کش کوتاه‌مدت ۶۰ ثانیه‌ای */
export async function getSettings() {
  if (settingsCache && Date.now() - settingsCache.at < 60_000 && settingsCache.data) {
    return settingsCache.data;
  }
  const data = await LoyaltySettings.findOneAndUpdate(
    { key: "global" },
    { $setOnInsert: { key: "global" } },
    { upsert: true, returnDocument: "after" },
  );
  settingsCache = { data, at: Date.now() };
  return data;
}

export function invalidateSettingsCache() {
  settingsCache = null;
}

// ---------- سطوح ----------

/** همه سطوح فعال، مرتب صعودی — کش ۵ دقیقه‌ای */
let levelsCache: { level: { code: LevelCode; minXp: number; titleFa: string }[]; vip: { code: VipTier; minTotalPurchase: number; titleFa: string; benefits: Record<string, unknown> }[]; at: number } | null = null;

export async function getLevels() {
  if (levelsCache && Date.now() - levelsCache.at < 300_000) return levelsCache;
  const docs = await MembershipLevel.find({ isActive: true }).sort({ order: 1 }).lean();
  const level = docs
    .filter((d) => d.kind === "level")
    .map((d) => ({ code: d.code as LevelCode, minXp: d.minXp, titleFa: d.titleFa }));
  const vip = docs
    .filter((d) => d.kind === "vip")
    .map((d) => ({
      code: d.code as VipTier,
      minTotalPurchase: d.minTotalPurchase,
      titleFa: d.titleFa,
      benefits: d.benefits as unknown as Record<string, unknown>,
    }));
  levelsCache = { level, vip, at: Date.now() };
  return levelsCache;
}

export function invalidateLevelsCache() {
  levelsCache = null;
}

/** سطح متناظر با یک مقدار XP */
export function levelForXp(
  xp: number,
  levels: { code: LevelCode; minXp: number }[],
): LevelCode {
  let current: LevelCode = "rookie";
  for (const l of levels) if (xp >= l.minXp) current = l.code;
  return current;
}

/** VIP متناظر با مجموع خرید — null یعنی هنوز VIP نیست */
export function vipForPurchase(
  totalPurchase: number,
  tiers: { code: VipTier; minTotalPurchase: number }[],
): VipTier | null {
  let current: VipTier | null = null;
  for (const t of tiers) if (totalPurchase >= t.minTotalPurchase) current = t.code;
  return current;
}

// ---------- اعطای XP ----------

export interface GrantXpInput {
  userId: string;
  amount: number;
  reason: XpReason;
  idempotencyKey: string;
  ref?: { kind: "Order" | "Comment" | "Referral" | "Mission" | "Campaign" | "SpinHistory"; item: string };
  description?: string;
  /** ضریب VIP روی مبلغ اعمال شود؟ (پیش‌فرش true برای اعطای مثبت) */
  applyVipMultiplier?: boolean;
  qualifyingOrderId?: string;
  session?: mongoose.ClientSession;
  afterCommit?: DeferredLoyaltyEffects;
}

export async function grantXp(input: GrantXpInput): Promise<{
  ok: boolean;
  duplicate?: boolean;
  totalXp?: number;
  level?: LevelCode;
  levelChanged?: boolean;
  error?: string;
  skipped?: boolean;
}> {
  const { userId, amount, reason, idempotencyKey } = input;
  const orderId = input.qualifyingOrderId ?? (input.ref?.kind === "Order" ? input.ref.item : undefined);
  if (!Number.isFinite(amount) || amount === 0) return { ok: false, error: "مقدار نامعتبر" };

  // Idempotency
  const existing = await ExperienceHistory.findOne({ idempotencyKey }).session(input.session ?? null).lean();
  if (existing) return { ok: true, duplicate: true };

  let finalAmount = Math.round(amount);
  let multiplier = 1;

  // ضریب VIP فقط برای اعطای مثبت
  if (finalAmount > 0 && input.applyVipMultiplier !== false) {
    const user = await User.findById(userId).select("vipTier").session(input.session ?? null).lean();
    if (user?.vipTier) {
      const { vip } = await getLevels();
      const tier = vip.find((v) => v.code === user.vipTier);
      const mult = (tier?.benefits?.xpMultiplier as number) ?? 1;
      finalAmount = Math.round(finalAmount * mult);
      multiplier = mult;
    }
  }

  const topologyType = (mongoose.connection.getClient() as unknown as {
    topology?: { description?: { type?: string } };
  }).topology?.description?.type;
  let levelChanged = false;
  let newLevel: LevelCode = "rookie";
  let totalXp = 0;
  let oldLevel: LevelCode = "rookie";
  let skipped = false;
  let attributionMissing = false;

  const applyXp = async (session?: mongoose.ClientSession) => {
      if (orderId && (!session || !await authorizeOrderAward(orderId, session, input.ref?.kind === "Order" ? userId : undefined))) {
        skipped = true;
        return;
      }
      if (orderId && await Experience.exists({ user: userId, appliedXpKeys: idempotencyKey }).session(session ?? null)) {
        attributionMissing = true;
        return;
      }
      const exp = await Experience.findOneAndUpdate(
        session
          ? { user: userId }
          : { user: userId, appliedXpKeys: { $ne: idempotencyKey } },
        {
          $inc: {
            totalXp: finalAmount,
            monthlyXp: Math.max(0, finalAmount),
          },
          $setOnInsert: { level: "rookie" },
          ...(!session
            ? { $addToSet: { appliedXpKeys: idempotencyKey } }
            : {}),
        },
        { upsert: true, returnDocument: "after", ...(session ? { session } : {}) },
      );

      // جلوگیری از XP منفی
      if (exp.totalXp < 0) {
        await Experience.updateOne(
          { user: userId },
          { $set: { totalXp: 0, monthlyXp: 0 } },
          session ? { session } : undefined,
        );
        exp.totalXp = 0;
      }

      oldLevel = (exp.level as LevelCode) ?? "rookie";
      const { level } = await getLevels();
      newLevel = levelForXp(exp.totalXp, level);
      levelChanged = newLevel !== oldLevel;

      if (levelChanged) {
        await Experience.updateOne(
          { user: userId },
          { $set: { level: newLevel } },
          session ? { session } : undefined,
        );
        await MembershipHistory.create(
          [{ user: userId, kind: "level", from: oldLevel, to: newLevel, reason: "xp_threshold" }],
          session ? { session } : undefined,
        );
      }

      await ExperienceHistory.create(
        [
          {
            user: userId,
            amount: finalAmount,
            multiplier,
            reason,
            idempotencyKey,
            ref: input.ref
              ? { kind: input.ref.kind, item: input.ref.item }
              : undefined,
            description: input.description,
          },
        ],
        session ? { session } : undefined,
      );

      totalXp = exp.totalXp;
  };

  try {
    if (input.session) {
      await applyXp(input.session);
    } else if (topologyType === "Single") {
      // MongoDB standalone transaction ندارد؛ عملیات را بدون session اجرا می‌کنیم.
      await applyXp();
    } else {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(() => applyXp(session));
      } finally {
        await session.endSession();
      }
    }
  } catch (err) {
    if (input.session) throw err;
    if ((err as { code?: number })?.code === 11000) {
      const applied = await Experience.findOne({
        user: userId,
        appliedXpKeys: idempotencyKey,
      }).lean();
      if (applied && !orderId) {
        const history = await ExperienceHistory.findOne({ idempotencyKey })
          .select("_id")
          .lean();
        if (!history) {
          try {
            await ExperienceHistory.create({
              user: userId,
              amount: finalAmount,
              multiplier,
              reason,
              idempotencyKey,
              ref: input.ref
                ? { kind: input.ref.kind, item: input.ref.item }
                : undefined,
              description: input.description,
            });
          } catch (historyError) {
            if ((historyError as { code?: number })?.code !== 11000) {
              throw historyError;
            }
          }
        }
      }
      return { ok: true, duplicate: true };
    }
    throw err;
  }

  if (skipped) return { ok: true, skipped: true };
  if (attributionMissing) return { ok: false, error: "سابقه اعطای امتیاز نیاز به بررسی دارد." };
  const send = async (effect: () => Promise<unknown>) => {
    if (input.session) input.afterCommit?.push(effect);
    else await effect();
  };
  // اعلان‌ها بیرون از تراکنش
  if (finalAmount > 0) {
    await send(() => notifyUser({
      userId,
      title: "دریافت امتیاز",
      message: `${finalAmount.toLocaleString("fa-IR")} امتیاز (XP) دریافت کردید.${input.description ? ` ${input.description}` : ""}`,
      type: "xp_gain",
      category: "loyalty",
      link: "/my-profile?step=9",
      eventKey: `XP_GAIN:${input.idempotencyKey}`,
    }).catch(() => {}));
  }
  if (levelChanged) {
    await send(() => notifyUser({
      userId,
      title: "ارتقای سطح",
      message: `تبریک! سطح شما به «${LEVEL_FA[newLevel]}» ارتقا یافت.`,
      type: "level_up",
      category: "loyalty",
      link: "/my-profile?step=9",
      eventKey: `LEVEL_UP:${userId}:${newLevel}`,
    }).catch(() => {}));
  }

  return { ok: true, totalXp, level: newLevel, levelChanged };
}

// ---------- ارتقای VIP ----------

/**
 * بر اساس مجموع خرید کاربر، سطح VIP را همگام می‌کند.
 * پس از هر پرداخت موفق صدا زده می‌شود.
 */
export async function syncVipTier(userId: string): Promise<{
  changed: boolean;
  tier?: VipTier | null;
}> {
  const user = await User.findById(userId).select("vipTier totalPurchase").lean();
  if (!user) return { changed: false };

  const { vip } = await getLevels();
  const target = vipForPurchase(user.totalPurchase ?? 0, vip);
  const current = (user.vipTier as VipTier | undefined) ?? null;

  if (target === current) return { changed: false, tier: current };

  const updated = await User.updateOne({
    _id: userId,
    totalPurchase: user.totalPurchase == null ? null : user.totalPurchase,
    vipTier: current,
  }, target ? { $set: { vipTier: target } } : { $unset: { vipTier: 1 } });
  if (!updated.matchedCount) return { changed: false };
  await MembershipHistory.create({
    user: userId,
    kind: "vip",
    from: current,
    to: target,
    reason: "purchase_threshold",
  });

  await notifyUser({
    userId,
    title: target ? "ارتقای عضویت VIP" : "تغییر عضویت VIP",
    message: target
      ? `تبریک! عضویت شما به سطح «${VIP_TIER_FA[target]}» ارتقا یافت.`
      : "سطح عضویت VIP شما به‌روزرسانی شد.",
    type: "vip_change",
    category: "loyalty",
    link: "/my-profile?step=9",
    eventKey: `VIP_CHANGE:${userId}:${target || "none"}`,
  }).catch(() => {});

  return { changed: true, tier: target };
}

// ---------- وضعیت کاربر ----------

export async function getUserExperience(userId: string) {
  const exp = await Experience.findOneAndUpdate(
    { user: userId },
    { $setOnInsert: { level: "rookie" } },
    { upsert: true, returnDocument: "after" },
  ).lean();

  const { level } = await getLevels();
  const sorted = [...level].sort((a, b) => a.minXp - b.minXp);
  const idx = sorted.findIndex((l) => l.code === exp.level);
  const next = sorted[idx + 1] ?? null;

  return {
    totalXp: exp.totalXp,
    monthlyXp: exp.monthlyXp,
    level: exp.level as LevelCode,
    levelTitle: LEVEL_FA[exp.level as LevelCode],
    nextLevel: next
      ? { code: next.code, title: LEVEL_FA[next.code], minXp: next.minXp, remaining: Math.max(0, next.minXp - exp.totalXp) }
      : null,
  };
}

export async function getXpHistory(userId: string, opts: { page?: number; limit?: number } = {}) {
  const page = Math.max(1, opts.page ?? 1);
  const limit = Math.min(50, Math.max(1, opts.limit ?? 10));
  const [items, total] = await Promise.all([
    ExperienceHistory.find({ user: userId })
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    ExperienceHistory.countDocuments({ user: userId }),
  ]);
  return { items, total, page, pages: Math.ceil(total / limit) };
}

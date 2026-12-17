// lib/loyalty/coupon.service.ts
// اعتبارسنجی و اعمال کوپن:
// - بررسی همه محدودیت‌ها: فعال بودن، تاریخ، حداقل خرید، محصول/دسته، سقف استفاده کلی و به‌ازای کاربر، کوپن خصوصی.
// - اعمال با افزایش اتمیک usedCount + ثبت CouponUsage.
// - release برای لغو سفارش (برگشت سهم استفاده).
import mongoose from "mongoose";
import Coupon, { ICoupon } from "@/model/Loyalty Club/Coupon";
import CouponUsage from "@/model/Loyalty Club/CouponUsage";
import Category from "@/model/Category";
import { descendantIds } from "@/lib/catalog/category-seo";
import { computeCouponDiscount, eligibleCouponAmount } from "./coupon.policy";

export interface ValidateCouponInput {
  code: string;
  userId: string;
  /** مبلغ کل سبد قبل از تخفیف (تومان) */
  orderAmount: number;
  /** محصولات سبد برای بررسی محدودیت محصول/دسته */
  items?: { productId: string; categoryIds?: string[]; amount: number }[];
}

export interface CouponValidation {
  ok: boolean;
  error?: string;
  coupon?: mongoose.HydratedDocument<ICoupon> | null;
  discountAmount?: number;
}

function computeDiscount(
  coupon: Pick<ICoupon, "type" | "value" | "maxDiscountAmount">,
  orderAmount: number,
): number {
  return computeCouponDiscount({
    type: coupon.type,
    value: coupon.value,
    maxDiscountAmount: coupon.maxDiscountAmount,
    eligibleAmount: orderAmount,
  });
}

export function couponWindowError(coupon: ICoupon, now = new Date()) {
  if (!coupon.isActive) return "کد تخفیف معتبر نیست";
  if (coupon.startsAt && coupon.startsAt > now) return "این کد هنوز فعال نشده است";
  if (coupon.expiresAt && coupon.expiresAt < now) return "این کد منقضی شده است";
}

export function couponLimitReached(coupon: ICoupon) {
  return !!coupon.usageLimit && coupon.usedCount >= coupon.usageLimit;
}

export async function couponUserLimitReached(
  coupon: ICoupon & { _id: mongoose.Types.ObjectId }, user: string, session?: mongoose.ClientSession,
) {
  const uses = await CouponUsage.countDocuments({ user, coupon: coupon._id, releasedAt: null }).session(session ?? null);
  return uses >= coupon.perUserLimit;
}

export async function validateCoupon(
  input: ValidateCouponInput,
  session?: mongoose.ClientSession,
): Promise<CouponValidation> {
  const code = input.code.trim().toUpperCase();
  if (!code) return { ok: false, error: "کد تخفیف را وارد کنید" };

  const couponQuery = Coupon.findOne({ code });
  const coupon = await (session ? couponQuery.session(session) : couponQuery);
  if (!coupon) return { ok: false, error: "کد تخفیف معتبر نیست" };
  const error = couponWindowError(coupon);
  if (error) return { ok: false, error };

  // کوپن خصوصی
  if (coupon.scope === "private") {
    const allowed = coupon.allowedUsers.some(
      (u: mongoose.Types.ObjectId) => u.toString() === input.userId,
    );
    if (!allowed) return { ok: false, error: "این کد برای شما فعال نیست" };
  }

  // حداقل مبلغ خرید
  if (input.orderAmount < coupon.minPurchaseAmount) {
    return {
      ok: false,
      error: `حداقل مبلغ خرید برای این کد ${coupon.minPurchaseAmount.toLocaleString("fa-IR")} تومان است`,
    };
  }

  // سقف استفاده کلی
  if (couponLimitReached(coupon)) {
    return { ok: false, error: "ظرفیت استفاده از این کد تکمیل شده است" };
  }

  // سقف استفاده به‌ازای کاربر
  if (await couponUserLimitReached(coupon, input.userId, session)) {
    return { ok: false, error: "شما قبلاً از این کد استفاده کرده‌اید" };
  }

  // محدودیت محصول/دسته
  let eligibleAmount = input.orderAmount;
  if (coupon.products.length || coupon.categories.length) {
    const items = input.items ?? [];
    const productIds = coupon.products.map((p: mongoose.Types.ObjectId) => p.toString());
    let categoryIds = coupon.categories.map((c: mongoose.Types.ObjectId) => c.toString());
    if (categoryIds.length) {
      const categoryQuery = Category.find().select("_id parent");
      if (session) categoryQuery.session(session);
      const categories = await categoryQuery.lean();
      const rows = categories.map((category) => ({
        _id: String(category._id), parent: category.parent ? String(category.parent) : null,
      }));
      categoryIds = [...new Set(categoryIds.flatMap((id: string) => descendantIds(id, rows)))];
    }
    const eligibility = eligibleCouponAmount(
      input.orderAmount,
      items,
      productIds,
      categoryIds,
    );
    if (!eligibility.matches)
      return {
        ok: false,
        error: "این کد برای محصولات سبد شما قابل استفاده نیست",
      };
    eligibleAmount = eligibility.amount;
  }

  return {
    ok: true,
    coupon,
    discountAmount: computeDiscount(coupon, eligibleAmount),
  };
}

/**
 * اعمال کوپن روی سفارش — با افزایش اتمیک usedCount تحت شرط ظرفیت.
 * باید بعد از موفقیت پرداخت/ثبت قطعی سفارش صدا زده شود.
 */
export async function applyCoupon(input: {
  code: string;
  userId: string;
  orderId: string;
  orderAmount: number;
  items?: { productId: string; categoryIds?: string[]; amount: number }[];
}): Promise<CouponValidation> {
  const validation = await validateCoupon(input);
  if (!validation.ok || !validation.coupon) return validation;

  await CouponUsage.init();
  const existingUsage = await CouponUsage.findOne({ order: input.orderId, releasedAt: null }).lean();
  if (existingUsage) {
    return {
      ok: true,
      coupon: validation.coupon,
      discountAmount: existingUsage.discountAmount,
    };
  }

  let usage: mongoose.HydratedDocument<{
    coupon: mongoose.Types.ObjectId;
    user: mongoose.Types.ObjectId;
    order: mongoose.Types.ObjectId;
    discountAmount: number;
    usageSlot: number;
    releasedAt?: Date | null;
  }> | null = null;
  for (let usageSlot = 1; usageSlot <= validation.coupon.perUserLimit; usageSlot += 1) {
    try {
      usage = await CouponUsage.create({
        coupon: validation.coupon._id,
        user: input.userId,
        order: input.orderId,
        discountAmount: validation.discountAmount!,
        usageSlot,
      });
      break;
    } catch (err) {
      if ((err as { code?: number })?.code !== 11000) throw err;
      const replay = await CouponUsage.findOne({ order: input.orderId, releasedAt: null }).lean();
      if (replay) {
        return { ok: true, coupon: validation.coupon, discountAmount: replay.discountAmount };
      }
    }
  }
  if (!usage) return { ok: false, error: "سقف استفاده شما از این کد تکمیل شده است" };

  // افزایش اتمیک با شرط ظرفیت کلی
  const updated = await Coupon.findOneAndUpdate(
    {
      _id: validation.coupon._id,
      isActive: true,
      ...(validation.coupon.usageLimit
        ? { usedCount: { $lt: validation.coupon.usageLimit } }
        : {}),
    },
    { $inc: { usedCount: 1 } },
    { returnDocument: "after" },
  );
  if (!updated) {
    await CouponUsage.updateOne({ _id: usage._id, releasedAt: null }, { $set: { releasedAt: new Date() } });
    return { ok: false, error: "ظرفیت استفاده از این کد تکمیل شده است" };
  }

  return {
    ok: true,
    coupon: updated,
    discountAmount: validation.discountAmount,
  };
}

/** Holds one coupon use for a checkout. The caller owns the transaction. */
export async function reserveCheckoutCoupon(
  input: ValidateCouponInput & { orderId: string; discount: number },
  session: mongoose.ClientSession,
) {
  const validation = await validateCoupon(input, session);
  if (!validation.ok || !validation.coupon || validation.discountAmount !== input.discount) return false;
  const coupon = validation.coupon;
  const uses = await CouponUsage.find({ coupon: coupon._id, user: input.userId, releasedAt: null })
    .select("usageSlot").session(session).lean();
  const occupied = new Set(uses.map((use) => use.usageSlot));
  let usageSlot = 1;
  while (occupied.has(usageSlot)) usageSlot++;
  if (usageSlot > coupon.perUserLimit) return false;
  const updated = await Coupon.updateOne({ _id: coupon._id }, { $inc: { usedCount: 1 } }, { session });
  if (!updated.matchedCount) return false;
  await CouponUsage.create([{
    coupon: coupon._id, user: input.userId, order: input.orderId,
    discountAmount: input.discount, usageSlot,
  }], { session });
  return true;
}

/** آزادسازی کوپن هنگام لغو سفارش */
export async function releaseCoupon(orderId: string, session?: mongoose.ClientSession, validAt?: Date): Promise<void> {
  if (validAt) {
    const active = await CouponUsage.findOne({ order: orderId, releasedAt: null }).session(session ?? null);
    if (!active) return;
    const coupon = await Coupon.findOne({
      _id: active.coupon, isActive: true,
      $and: [
        { $or: [{ startsAt: null }, { startsAt: { $lte: validAt } }] },
        { $or: [{ expiresAt: null }, { expiresAt: { $gte: validAt } }] },
      ],
    }).session(session ?? null);
    if (!coupon) return;
  }
  const usage = await CouponUsage.findOneAndUpdate(
    { order: orderId, releasedAt: null },
    { $set: { releasedAt: new Date() } },
    { returnDocument: "before", session },
  );
  if (!usage) return;
  await Coupon.updateOne({ _id: usage.coupon, usedCount: { $gt: 0 } }, { $inc: { usedCount: -1 } }, { session });
}

// lib/loyalty/wallet.service.ts
// سرویس کیف پول — قلب مالی سیستم باشگاه مشتریان.
//
// اصول طراحی:
// ۱) هر تغییر موجودی داخل MongoDB Transaction (session) انجام می‌شود → Atomicity کامل.
// ۲) هر تراکنش idempotencyKey یکتا دارد → عملیات تکراری (ری‌ترای وب‌هوک درگاه، دابل‌کلیک) دوباره اعمال نمی‌شود.
// ۳) برداشت با فیلتر اتمیک balance >= amount انجام می‌شود → جلوگیری از دوباره‌خرج (double-spend) حتی در رقابت هم‌زمان.
// ۴) تمام رویدادها (موفق و ناموفق) در WalletLog ثبت می‌شوند → حسابرسی کامل.
// ۵) موجودی منفی غیرممکن است (هم سطح مدل min:0 و هم فیلتر اتمیک).
import mongoose from "mongoose";
import Wallet from "@/model/Loyalty Club/Wallet";
import WalletTransaction, { IWalletTransaction } from "@/model/Loyalty Club/WalletTransaction";
import WalletLog from "@/model/Loyalty Club/WalletLog";
import { notifyUser } from "@/lib/notifications/service";
import { allocateWalletFunds, walletBuckets, type WalletCreditBucket } from "./wallet-allocation";
import { WalletTxType } from "@/types/loyalty";
import { authorizeOrderAward, type DeferredLoyaltyEffects } from "./order-award-fence";

// ---------- انواع ورودی/خروجی ----------

export interface CreditInput {
  userId: string;
  amount: number;
  type: Extract<
    WalletTxType,
    | "charge"
    | "refund"
    | "cashback"
    | "gift"
    | "referral_reward"
    | "spin_reward"
    | "mission_reward"
    | "admin_adjust"
  >;
  idempotencyKey: string;
  requestFingerprint?: string;
  description?: string;
  ref?: IWalletTransaction["ref"];
  gateway?: IWalletTransaction["gateway"];
  /** تاریخ انقضای اعتبار (برای هدیه‌ها) */
  expiresAt?: Date;
  restoredCredits?: WalletCreditBucket[];
  performedBy?: string;
  /** نشان/پیام اعلان — اگر null باشد اعلان ساخته نمی‌شود */
  notify?: { title: string; message: string } | null;
  qualifyingOrderId?: string;
  session?: mongoose.ClientSession;
  afterCommit?: DeferredLoyaltyEffects;
}

export interface DebitInput {
  userId: string;
  amount: number;
  type: Extract<WalletTxType, "payment" | "expire" | "admin_adjust">;
  idempotencyKey: string;
  requestFingerprint?: string;
  description?: string;
  ref?: IWalletTransaction["ref"];
  performedBy?: string;
  /** برای هماهنگ‌کردن برداشت با transaction سفارش */
  session?: mongoose.ClientSession;
}

export interface WalletTxResult {
  ok: boolean;
  /** true یعنی همین تراکنش قبلاً اعمال شده (idempotent replay) */
  duplicate?: boolean;
  conflict?: boolean;
  skipped?: boolean;
  transaction?: mongoose.HydratedDocument<IWalletTransaction>;
  balance?: number;
  error?: string;
}

// ---------- ابزارهای داخلی ----------

async function log(input: {
  wallet?: unknown;
  user?: string;
  action: string;
  success: boolean;
  amount?: number;
  balanceBefore?: number;
  balanceAfter?: number;
  walletVersion?: number;
  transaction?: unknown;
  context?: Record<string, unknown>;
  errorMessage?: string;
  performedBy?: string;
  session?: mongoose.ClientSession;
}) {
  try {
    await WalletLog.create(
      [
        {
          wallet: input.wallet as never,
          user: input.user as never,
          action: input.action,
          success: input.success,
          amount: input.amount,
          balanceBefore: input.balanceBefore,
          balanceAfter: input.balanceAfter,
          walletVersion: input.walletVersion,
          transaction: input.transaction as never,
          context: input.context,
          errorMessage: input.errorMessage,
          performedBy: input.performedBy as never,
        },
      ],
      input.session ? { session: input.session } : undefined,
    );
  } catch (error) {
    if (input.session) throw error;
    // لاگ هرگز نباید فلو اصلی را بشکند
  }
}

/** کیف پول کاربر را می‌گیرد یا می‌سازد (داخل session اگر داده شده باشد) */
export async function getOrCreateWallet(
  userId: string,
  session?: mongoose.ClientSession,
) {
  const q = Wallet.findOne({ user: userId });
  if (session) q.session(session);
  let wallet = await q;
  if (!wallet) {
    try {
      const created = await Wallet.create(
        [{ user: userId, balance: 0 }],
        session ? { session } : undefined,
      );
      wallet = created[0];
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
      const retry = Wallet.findOne({ user: userId });
      if (session) retry.session(session);
      wallet = await retry;
      if (!wallet) throw error;
    }
  }
  return wallet;
}

export async function getBalance(userId: string): Promise<number> {
  const wallet = await Wallet.findOne({ user: userId }).select("balance").lean();
  return wallet?.balance ?? 0;
}

// ---------- واریز (Credit) ----------

function replayWalletMutation(input: CreditInput | DebitInput, previous: Pick<IWalletTransaction, "user" | "type" | "status" | "balanceAfter" | "requestFingerprint">): WalletTxResult {
  if (String(previous.user) !== input.userId || previous.type !== input.type
    || (input.requestFingerprint && previous.requestFingerprint !== input.requestFingerprint)) {
    return { ok: false, conflict: true, error: "شناسه درخواست برای عملیات دیگری استفاده شده است." };
  }
  return {
    ok: previous.status === "completed", duplicate: true, balance: previous.balanceAfter,
    error: previous.status === "completed" ? undefined : "تراکنش قبلی ناموفق بوده است",
  };
}

export async function credit(input: CreditInput): Promise<WalletTxResult> {
  const { userId, amount, type, idempotencyKey } = input;
  if (!Number.isSafeInteger(amount) || amount <= 0) return { ok: false, error: "مبلغ نامعتبر است" };
  const transactionId = new mongoose.Types.ObjectId();
  const buckets = input.restoredCredits?.length
    ? input.restoredCredits
    : input.expiresAt ? [{ amount, expiresAt: input.expiresAt, sourceTx: transactionId }] : [];

  const apply = async (session: mongoose.ClientSession): Promise<WalletTxResult> => {
      const previous = await WalletTransaction.findOne({ idempotencyKey }).session(session).lean<IWalletTransaction>();
      if (previous) return replayWalletMutation(input, previous);
      // A legacy standalone write can precede its ledger record. Fail closed
      // and leave it for reconciliation instead of applying the credit again.
      if (await Wallet.exists({ user: userId, appliedCreditKeys: idempotencyKey }).session(session)) {
        return { ok: false, error: "تراکنش قبلی نیازمند تطبیق است." };
      }

      if (type === "cashback" && input.ref?.kind !== "Order") throw new Error("CASHBACK_ORDER_REQUIRED");
      const orderId = type === "cashback" ? String(input.ref!.item) : input.qualifyingOrderId;
      if (orderId && !await authorizeOrderAward(orderId, session, type === "cashback" ? userId : undefined)) {
        return { ok: true, skipped: true };
      }

      const wallet = await getOrCreateWallet(userId, session);
      if (!wallet.isActive) return { ok: false, error: "کیف پول غیرفعال است" };
      const balanceBefore = wallet.balance;
      const balanceAfter = balanceBefore + amount;
      if (!Number.isSafeInteger(balanceBefore) || balanceBefore < 0 || !Number.isSafeInteger(balanceAfter)) {
        throw new Error("WALLET_BALANCE_OUT_OF_RANGE");
      }
      wallet.balance = balanceAfter;
      wallet.version += 1;
      wallet.expiringCredits.push(...buckets);
      await wallet.save({ session });

      const [transaction] = await WalletTransaction.create([{
        _id: transactionId, wallet: wallet._id, user: userId, type, status: "completed",
        amount, balanceAfter, idempotencyKey, requestFingerprint: input.requestFingerprint,
        ref: input.ref, gateway: input.gateway, expiresAt: input.expiresAt,
        description: input.description, performedBy: input.performedBy,
      }], { session });
      await log({
        wallet: wallet._id, user: userId, action: "credit_" + type, success: true,
        amount, balanceBefore, balanceAfter, walletVersion: wallet.version,
        transaction: transaction._id, performedBy: input.performedBy, session,
      });
      return { ok: true, transaction, balance: balanceAfter };
  };

  try {
    const result = input.session ? await apply(input.session) : await mongoose.connection.transaction(apply);
    if (result.transaction && input.notify) {
      const transaction = result.transaction;
      const notification = input.notify;
      const notificationType = type === "cashback" ? "cashback" : type === "gift" ? "gift"
        : type === "refund" ? "WALLET_REFUNDED" : type === "charge" ? "WALLET_CHARGED" : "wallet_credit";
      const effect = () => notifyUser({
        userId, title: notification.title, message: notification.message, type: notificationType,
        category: "wallet", entityType: "WalletTransaction", entityId: transaction._id,
        link: "/my-profile?step=8", eventKey: "WALLET_CREDIT:" + transaction._id,
      }).catch(() => undefined);
      if (input.session) input.afterCommit?.push(effect);
      else await effect();
    }
    return result;
  } catch (error) {
    if (input.session) throw error;
    if ((error as { code?: number })?.code === 11000) {
      const previous = await WalletTransaction.findOne({ idempotencyKey }).lean<IWalletTransaction>();
      if (previous) return replayWalletMutation(input, previous);
    }
    await log({ user: userId, action: "credit_" + type, success: false, amount,
      errorMessage: error instanceof Error ? error.name : "unknown" });
    return { ok: false, error: "خطا در عملیات کیف پول" };
  }
}

// ---------- برداشت (Debit) ----------

export async function debit(input: DebitInput): Promise<WalletTxResult> {
  const { userId, amount, type, idempotencyKey } = input;

  if (!Number.isSafeInteger(amount) || amount <= 0) {
    return { ok: false, error: "مبلغ نامعتبر است" };
  }

  const existingQuery = WalletTransaction.findOne({ idempotencyKey });
  if (input.session) existingQuery.session(input.session);
  const existing = await existingQuery.lean<IWalletTransaction>();
  if (existing) return replayWalletMutation(input, existing);
  const ownsSession = !input.session;
  const session = input.session ?? await mongoose.startSession();
  try {
    let result: WalletTxResult = { ok: false, error: "خطای ناشناخته" };

    const applyDebit = async (activeSession?: mongoose.ClientSession) => {
      const wallet = await getOrCreateWallet(userId, activeSession);
      const balanceBefore = wallet.balance;

      const allocation = allocateWalletFunds(wallet, amount, new Date());
      const updated = allocation && await Wallet.findOneAndUpdate(
        {
          _id: wallet._id,
          isActive: true,
          balance: { $gte: amount },
          version: wallet.version === 0 ? { $in: [0, null] } : wallet.version,
        },
        { $inc: { balance: -amount, version: 1 }, $set: { expiringCredits: allocation.buckets } },
        { returnDocument: "after", session: activeSession },
      );

      if (!updated) {
        await log({
          wallet: wallet._id,
          user: userId,
          action: `debit_${type}`,
          success: false,
          amount,
          balanceBefore,
          errorMessage: "موجودی ناکافی یا کیف پول غیرفعال",
          performedBy: input.performedBy,
          session: activeSession,
        });
        result = { ok: false, error: "موجودی کیف پول کافی نیست", balance: balanceBefore };
        return; // خروج بدون throw → تراکنش commit می‌شود ولی چیزی تغییر نکرده
      }

      const [tx] = await WalletTransaction.create(
        [
          {
            wallet: wallet._id,
            user: userId,
            type,
            status: "completed",
            amount,
            balanceAfter: updated.balance,
            idempotencyKey,
            requestFingerprint: input.requestFingerprint,
            ref: input.ref,
            description: input.description,
            ...(allocation.credits.length ? { meta: { creditSources: allocation.credits } } : {}),
            performedBy: input.performedBy,
          },
        ],
        activeSession ? { session: activeSession } : undefined,
      );

      await log({
        wallet: wallet._id,
        user: userId,
        action: `debit_${type}`,
        success: true,
        amount,
        balanceBefore,
        balanceAfter: updated.balance,
        walletVersion: updated.version,
        transaction: tx._id,
        performedBy: input.performedBy,
        session: activeSession,
      });

      result = { ok: true, transaction: tx, balance: updated.balance };
    };
    if (input.session) await applyDebit(input.session);
    else await session.withTransaction(() => applyDebit(session));

    return result;
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) {
      const prev = await WalletTransaction.findOne({ idempotencyKey }).lean<IWalletTransaction>();
      if (prev) return replayWalletMutation(input, prev);
    }
    await log({
      user: userId,
      action: `debit_${type}`,
      success: false,
      amount,
      errorMessage: (err as Error)?.message,
    });
    return { ok: false, error: "خطا در عملیات کیف پول" };
  } finally {
    if (ownsSession && session) await session.endSession();
  }
}

// ---------- انقضای اعتبار ----------

/**
 * اعتبارهای منقضی‌شده را از کیف پول کم می‌کند.
 * برای cron روزانه — idempotent بر اساس sourceTx.
 */
export async function expireCredits(now = new Date()): Promise<{ expiredCount: number; totalAmount: number }> {
  const wallets = await Wallet.find({
    expiringCredits: { $elemMatch: { expiresAt: { $lte: now }, amount: { $gt: 0 } } },
  }).select("_id").lean();
  let expiredCount = 0;
  let totalAmount = 0;
  for (const { _id } of wallets) {
    const result = await mongoose.connection.transaction(async (session) => {
      const wallet = await Wallet.findById(_id).session(session);
      if (!wallet) return null;
      const buckets = walletBuckets(wallet);
      const expired = buckets.filter((bucket) => bucket.expiresAt <= now);
      if (!expired.length) return null;
      let amount = 0;
      for (const bucket of expired) {
        const legacyKey = "expire:" + wallet._id + ":" + (bucket.sourceTx ?? bucket.expiresAt.getTime());
        if (!await WalletTransaction.exists({ idempotencyKey: legacyKey, status: "completed" }).session(session)) {
          amount += bucket.amount;
        }
      }
      const balanceBefore = wallet.balance;
      wallet.balance -= amount;
      wallet.version += 1;
      wallet.expiringCredits = buckets.filter((bucket) => bucket.expiresAt > now);
      await wallet.save({ session });
      if (!amount) return null;
      const key = "expire:v2:" + wallet._id + ":" + wallet.version;
      const [transaction] = await WalletTransaction.create([{
        wallet: wallet._id, user: wallet.user, type: "expire", status: "completed",
        amount, balanceAfter: wallet.balance, idempotencyKey: key, description: "انقضای اعتبار کیف پول",
      }], { session });
      await log({ wallet: wallet._id, user: String(wallet.user), action: "debit_expire", success: true,
        amount, balanceBefore, balanceAfter: wallet.balance, walletVersion: wallet.version,
        transaction: transaction._id, session });
      return { userId: wallet.user, amount, key, count: expired.length };
    });
    if (!result) continue;
    expiredCount += result.count;
    totalAmount += result.amount;
    await notifyUser({
      userId: result.userId, title: "انقضای اعتبار",
      message: "مبلغ " + result.amount.toLocaleString("fa-IR") + " تومان از اعتبار کیف پول شما منقضی شد.",
      type: "credit_expiry", category: "wallet", link: "/my-profile?step=8",
      eventKey: "CREDIT_EXPIRY:" + result.key,
    }).catch(() => undefined);
  }
  return { expiredCount, totalAmount };
}

// ---------- تاریخچه ----------

export async function getTransactions(
  userId: string,
  opts: { page?: number; limit?: number; type?: WalletTxType } = {},
) {
  const page = Math.max(1, opts.page ?? 1);
  const limit = Math.min(50, Math.max(1, opts.limit ?? 10));
  const filter: Record<string, unknown> = { user: userId };
  if (opts.type) filter.type = opts.type;

  const [items, total] = await Promise.all([
    WalletTransaction.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    WalletTransaction.countDocuments(filter),
  ]);

  return { items, total, page, pages: Math.ceil(total / limit) };
}

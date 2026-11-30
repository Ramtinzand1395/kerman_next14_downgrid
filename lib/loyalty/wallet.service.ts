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
  description?: string;
  ref?: IWalletTransaction["ref"];
  gateway?: IWalletTransaction["gateway"];
  /** تاریخ انقضای اعتبار (برای هدیه‌ها) */
  expiresAt?: Date;
  restoredCredits?: WalletCreditBucket[];
  performedBy?: string;
  /** نشان/پیام اعلان — اگر null باشد اعلان ساخته نمی‌شود */
  notify?: { title: string; message: string } | null;
}

export interface DebitInput {
  userId: string;
  amount: number;
  type: Extract<WalletTxType, "payment" | "expire" | "admin_adjust">;
  idempotencyKey: string;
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
          transaction: input.transaction as never,
          context: input.context,
          errorMessage: input.errorMessage,
          performedBy: input.performedBy as never,
        },
      ],
      input.session ? { session: input.session } : undefined,
    );
  } catch {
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

export async function credit(input: CreditInput): Promise<WalletTxResult> {
  const { userId, amount, type, idempotencyKey } = input;
  const buckets = input.restoredCredits?.length
    ? input.restoredCredits
    : input.expiresAt ? [{ amount, expiresAt: input.expiresAt }] : [];

  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: "مبلغ نامعتبر است" };
  }

  // Idempotency: اگر این کلید قبلاً ثبت شده، همان نتیجه قبلی برمی‌گردد
  const existing = await WalletTransaction.findOne({ idempotencyKey }).lean();
  if (existing) {
    return {
      ok: existing.status === "completed",
      duplicate: true,
      balance: existing.balanceAfter,
      error: existing.status === "completed" ? undefined : "تراکنش قبلی ناموفق بوده است",
    };
  }

  // بازیابی قطع عملیات standalone: ممکن است موجودی اعمال شده باشد ولی ساخت
  // WalletTransaction پیش از پایان پردازش قطع شده باشد.
  const appliedWallet = await Wallet.findOne({
    user: userId,
    appliedCreditKeys: idempotencyKey,
  });
  if (appliedWallet) {
    let recovered;
    try {
      recovered = await WalletTransaction.create({
        wallet: appliedWallet._id,
        user: userId,
        type,
        status: "completed",
        amount,
        balanceAfter: appliedWallet.balance,
        idempotencyKey,
        ref: input.ref,
        gateway: input.gateway,
        expiresAt: input.expiresAt,
        description: input.description,
        performedBy: input.performedBy,
      });
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
      recovered = await WalletTransaction.findOne({ idempotencyKey });
    }
    return {
      ok: true,
      duplicate: true,
      transaction: recovered ?? undefined,
      balance: appliedWallet.balance,
    };
  }

  const topologyType = (mongoose.connection.getClient() as unknown as {
    topology?: { description?: { type?: string } };
  }).topology?.description?.type;
  if (topologyType === "Single") {
    try {
      const wallet = await getOrCreateWallet(userId);
      if (!wallet.isActive) return { ok: false, error: "کیف پول غیرفعال است" };

      const updated = await Wallet.findOneAndUpdate(
        {
          _id: wallet._id,
          isActive: true,
          appliedCreditKeys: { $ne: idempotencyKey },
        },
        {
          $inc: { balance: amount, version: 1 },
          $addToSet: { appliedCreditKeys: idempotencyKey },
          ...(buckets.length
            ? {
                $push: {
                  expiringCredits: { $each: buckets },
                },
              }
            : {}),
        },
        { returnDocument: "after" },
      );

      const appliedWallet =
        updated ??
        (await Wallet.findOne({
          _id: wallet._id,
          appliedCreditKeys: idempotencyKey,
        }));
      if (!appliedWallet) {
        return { ok: false, error: "کیف پول غیرفعال است" };
      }

      let transaction = await WalletTransaction.findOne({ idempotencyKey });
      if (!transaction) {
        try {
          transaction = await WalletTransaction.create({
            wallet: wallet._id,
            user: userId,
            type,
            status: "completed",
            amount,
            balanceAfter: appliedWallet.balance,
            idempotencyKey,
            ref: input.ref,
            gateway: input.gateway,
            expiresAt: input.expiresAt,
            description: input.description,
            performedBy: input.performedBy,
          });
        } catch (error) {
          if ((error as { code?: number })?.code !== 11000) throw error;
          transaction = await WalletTransaction.findOne({ idempotencyKey });
        }
      }

      if (updated) {
        await log({
          wallet: wallet._id,
          user: userId,
          action: `credit_${type}`,
          success: true,
          amount,
          balanceBefore: updated.balance - amount,
          balanceAfter: updated.balance,
          transaction: transaction?._id,
          performedBy: input.performedBy,
        });
      }

      if (updated && input.notify) {
        await notifyUser({
          userId,
          title: input.notify.title,
          message: input.notify.message,
          type:
            type === "cashback"
              ? "cashback"
              : type === "gift"
                ? "gift"
                : type === "refund"
                  ? "WALLET_REFUNDED"
                  : type === "charge"
                    ? "WALLET_CHARGED"
                    : "wallet_credit",
          category: "wallet",
          entityType: transaction ? "WalletTransaction" : undefined,
          entityId: transaction?._id,
          link: "/my-profile?step=8",
          eventKey: transaction
            ? `WALLET_CREDIT:${transaction._id}`
            : idempotencyKey,
        }).catch(() => {});
      }

      return {
        ok: true,
        duplicate: !updated,
        transaction: transaction ?? undefined,
        balance: appliedWallet.balance,
      };
    } catch (error) {
      await log({
        user: userId,
        action: `credit_${type}`,
        success: false,
        amount,
        errorMessage: (error as Error)?.message,
      });
      return { ok: false, error: "خطا در عملیات کیف پول" };
    }
  }
  const session = topologyType === "Single" ? undefined : await mongoose.startSession();
  try {
    let result: WalletTxResult = { ok: false, error: "خطای ناشناخته" };

    const applyCredit = async (activeSession?: mongoose.ClientSession) => {
      const wallet = await getOrCreateWallet(userId, activeSession);
      if (!wallet.isActive) {
        result = { ok: false, error: "کیف پول غیرفعال است" };
        return;
      }

      const balanceBefore = wallet.balance;
      const balanceAfter = balanceBefore + amount;

      // به‌روزرسانی اتمیک موجودی + افزودن اعتبار منقضی‌شونده
      const update: mongoose.UpdateQuery<typeof wallet> = {
        $inc: { balance: amount, version: 1 },
      };
      if (buckets.length) {
        update.$push = {
          expiringCredits: { $each: buckets },
        };
      }

      const updated = await Wallet.findOneAndUpdate(
        { _id: wallet._id, version: wallet.version, isActive: true },
        update,
        {
          returnDocument: "after",
          ...(activeSession ? { session: activeSession } : {}),
        },
      );
      if (!updated) {
        // نسخه عوض شده → تداخل هم‌زمان؛ تراکنش abort می‌شود و Mongo دوباره تلاش می‌کند
        throw new Error("VERSION_CONFLICT");
      }

      const [tx] = await WalletTransaction.create(
        [
          {
            wallet: wallet._id,
            user: userId,
            type,
            status: "completed",
            amount,
            balanceAfter,
            idempotencyKey,
            ref: input.ref,
            gateway: input.gateway,
            expiresAt: input.expiresAt,
            description: input.description,
            performedBy: input.performedBy,
          },
        ],
        activeSession ? { session: activeSession } : undefined,
      );

      await log({
        wallet: wallet._id,
        user: userId,
        action: `credit_${type}`,
        success: true,
        amount,
        balanceBefore,
        balanceAfter,
        transaction: tx._id,
        performedBy: input.performedBy,
      });

      result = { ok: true, transaction: tx, balance: balanceAfter };
    };
    if (session) await session.withTransaction(() => applyCredit(session));
    else await applyCredit();

    // اعلان بیرون از تراکنش (غیرحساس به rollback)
    if (result.ok && input.notify) {
      await notifyUser({
        userId,
        title: input.notify.title,
        message: input.notify.message,
        type:
          type === "cashback"
            ? "cashback"
            : type === "gift"
              ? "gift"
              : type === "refund"
                ? "WALLET_REFUNDED"
                : type === "charge"
                  ? "WALLET_CHARGED"
                  : "wallet_credit",
        category: "wallet",
        entityType: result.transaction ? "WalletTransaction" : undefined,
        entityId: result.transaction?._id,
        link: "/my-profile?step=8",
        eventKey: result.transaction ? `WALLET_CREDIT:${result.transaction._id}` : input.idempotencyKey,
      }).catch(() => {});
    }

    return result;
  } catch (err) {
    // کلید یکتا در حالت رقابتی تکرار شده — ری‌پلی امن
    if ((err as { code?: number })?.code === 11000) {
      const prev = await WalletTransaction.findOne({ idempotencyKey }).lean();
      return { ok: prev?.status === "completed", duplicate: true, balance: prev?.balanceAfter };
    }
    const message =
      (err as Error)?.message === "VERSION_CONFLICT"
        ? "تداخل هم‌زمان — دوباره تلاش کنید"
        : "خطا در عملیات کیف پول";
    await log({
      user: userId,
      action: `credit_${type}`,
      success: false,
      amount,
      errorMessage: (err as Error)?.message,
    });
    return { ok: false, error: message };
  } finally {
    if (session) await session.endSession();
  }
}

/** Refunds a legacy order while retaining any recorded promotional credit sources. */
export async function refundLegacyOrderWallet(input: CreditInput): Promise<WalletTxResult> {
  if (input.type !== "refund" || input.ref?.kind !== "Order") return credit(input);
  const debit = await WalletTransaction.findOne({
    user: input.userId, "ref.kind": "Order", "ref.item": input.ref.item, type: "payment", status: "completed",
  }).select("meta").lean();
  const sources = debit?.meta?.creditSources as WalletCreditBucket[] | undefined;
  if (!sources?.length) return credit(input);
  const now = new Date();
  const valid = sources.filter((bucket) => bucket.expiresAt > now);
  const expired = sources.reduce((sum, bucket) => bucket.expiresAt <= now ? sum + bucket.amount : sum, 0);
  const amount = input.amount - expired;
  if (amount <= 0) return { ok: true };
  const notify = input.notify ? {
    title: input.notify.title,
    message: "مبلغ " + amount.toLocaleString("fa-IR") + " تومان بابت سفارش به کیف پول شما برگشت.",
  } : undefined;
  return credit({ ...input, amount, restoredCredits: valid, notify });
}

// ---------- برداشت (Debit) ----------

export async function debit(input: DebitInput): Promise<WalletTxResult> {
  const { userId, amount, type, idempotencyKey } = input;

  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: "مبلغ نامعتبر است" };
  }

  const existingQuery = WalletTransaction.findOne({ idempotencyKey });
  if (input.session) existingQuery.session(input.session);
  const existing = await existingQuery.lean();
  if (existing) {
    return {
      ok: existing.status === "completed",
      duplicate: true,
      balance: existing.balanceAfter,
      error: existing.status === "completed" ? undefined : "تراکنش قبلی ناموفق بوده است",
    };
  }

  const topologyType = (mongoose.connection.getClient() as unknown as {
    topology?: { description?: { type?: string } };
  }).topology?.description?.type;
  const ownsSession = !input.session && topologyType !== "Single";
  const session =
    input.session ?? (ownsSession ? await mongoose.startSession() : undefined);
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
        transaction: tx._id,
        performedBy: input.performedBy,
        session: activeSession,
      });

      result = { ok: true, transaction: tx, balance: updated.balance };
    };
    if (input.session) await applyDebit(input.session);
    else if (session) await session.withTransaction(() => applyDebit(session));
    else await applyDebit();

    return result;
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) {
      const prev = await WalletTransaction.findOne({ idempotencyKey }).lean();
      return { ok: prev?.status === "completed", duplicate: true, balance: prev?.balanceAfter };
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
        amount, balanceBefore, balanceAfter: wallet.balance, transaction: transaction._id, session });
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

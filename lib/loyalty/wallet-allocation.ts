import type { Types } from "mongoose";

export type WalletCreditBucket = { amount: number; expiresAt: Date; sourceTx?: Types.ObjectId };
type SpendableWallet = { balance: number; isActive?: boolean; expiringCredits?: WalletCreditBucket[] };

export function walletBuckets(wallet: SpendableWallet) {
  let remaining = Math.max(0, Math.floor(wallet.balance));
  // Older debit records did not update their source buckets. Cap those
  // historical bucket claims at the recorded balance, earliest expiry first.
  return [...(wallet.expiringCredits ?? [])]
    .sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime())
    .flatMap((bucket) => {
      const amount = Math.min(remaining, Math.max(0, Math.floor(bucket.amount)));
      remaining -= amount;
      return amount > 0 ? [{ amount, expiresAt: bucket.expiresAt, sourceTx: bucket.sourceTx }] : [];
    });
}

export function walletAvailable(wallet: SpendableWallet | null, now = new Date()) {
  if (!wallet || wallet.isActive === false || !Number.isSafeInteger(wallet.balance) || wallet.balance < 0) return 0;
  const expired = walletBuckets(wallet).reduce((sum, bucket) => bucket.expiresAt <= now ? sum + bucket.amount : sum, 0);
  return Math.max(0, Math.floor(wallet.balance) - expired);
}

export function allocateWalletFunds(wallet: SpendableWallet, amount: number, now: Date) {
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > walletAvailable(wallet, now)) return null;
  let remaining = amount;
  const credits: WalletCreditBucket[] = [];
  const buckets = walletBuckets(wallet).flatMap((bucket) => {
    if (!remaining || bucket.expiresAt <= now) return [bucket];
    const take = Math.min(remaining, bucket.amount);
    remaining -= take;
    credits.push({ ...bucket, amount: take });
    return bucket.amount > take ? [{ ...bucket, amount: bucket.amount - take }] : [];
  });
  return { buckets, credits, permanent: remaining };
}

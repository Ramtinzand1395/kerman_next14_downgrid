import mongoose from "mongoose";
import TempPayment from "@/model/TempPayment";
import Wallet from "@/model/Loyalty Club/Wallet";
import WalletLog from "@/model/Loyalty Club/WalletLog";
import WalletTransaction from "@/model/Loyalty Club/WalletTransaction";
import { notifyUser } from "@/lib/notifications/service";
import { profileRoute } from "@/lib/profileRoutes";
import { callWalletGateway, walletMerchant, walletTomanToRial } from "./wallet-zarinpal";

export async function verifyWalletCharge(authority: string, status: string) {
  const reference = { authority, purpose: "wallet_charge" };
  const payment = await TempPayment.findOne(reference).lean();
  if (!payment) return null;
  const scope = { _id: payment.walletTransaction, user: payment.userId, type: "charge", "gateway.authority": authority };
  const ledger = await WalletTransaction.findOne(scope).lean();
  if (!ledger || !Number.isSafeInteger(ledger.amount) || walletTomanToRial(ledger.amount) !== payment.gatewayAmount
    || ledger.amount !== payment.finalPrice || ledger.amount <= 0) return "pending";
  if (ledger.status === "completed") return "success";
  if (status !== "OK") {
    if (status === "NOK") await WalletTransaction.updateOne({ ...scope, status: "pending" }, { $set: { status: "cancelled" } });
    return status === "NOK" ? "cancelled" : "pending";
  }

  const merchant = walletMerchant();
  if (!merchant || (ledger.chargeInitiation?.merchantFingerprint
    && ledger.chargeInitiation.merchantFingerprint !== merchant.fingerprint)) return "pending";

  const result = await callWalletGateway("verify", {
    merchant_id: merchant.id, amount: payment.gatewayAmount, authority,
  }).catch(() => null);
  const code = result?.data?.code;
  if (!result?.ok || result.code !== code || (code !== 100 && code !== 101)) {
    if (result?.code !== -51) return "pending";
    const failed = await WalletTransaction.updateOne(
      { ...scope, status: { $in: ["pending", "cancelled"] } }, { $set: { status: "failed" } },
    );
    if (!failed.matchedCount && await WalletTransaction.exists({ ...scope, status: "completed" })) return "success";
    return "failed";
  }

  // Claim and credit inside the same transaction. If the process or database
  // fails, code 101 on a later callback is sufficient to retry settlement.
  const charged = await mongoose.connection.transaction(async (session) => {
    const transaction = await WalletTransaction.findOneAndUpdate({
      ...scope, status: { $in: ["pending", "cancelled", "failed"] },
    }, {
      $set: { status: "completed", "gateway.refId": result.data?.ref_id ?? null },
    }, { session, returnDocument: "after" });
    if (!transaction) {
      if (await WalletTransaction.exists({ ...scope, status: "completed" }).session(session)) return null;
      throw new Error("WALLET_CHARGE_STATE_CONFLICT");
    }

    // A payment may be confirmed after the wallet was disabled. Keep the
    // received funds on that wallet, where normal spend rules still apply.
    const wallet = await Wallet.findOneAndUpdate(
      { _id: transaction.wallet, user: payment.userId, balance: { $gte: 0, $lte: Number.MAX_SAFE_INTEGER - transaction.amount } },
      { $inc: { balance: transaction.amount, version: 1 } },
      { session, returnDocument: "after" },
    );
    if (!wallet) throw new Error("WALLET_CHARGE_WALLET_MISSING");
    await WalletTransaction.updateOne(
      { _id: transaction._id }, { $set: { balanceAfter: wallet.balance } }, { session },
    );
    await WalletLog.create([{
      wallet: wallet._id, user: payment.userId, action: "credit_charge", success: true,
      amount: transaction.amount, balanceBefore: wallet.balance - transaction.amount,
      balanceAfter: wallet.balance, walletVersion: wallet.version, transaction: transaction._id,
    }], { session });
    await TempPayment.updateOne({ ...reference, _id: payment._id }, {
      $set: { status: "completed", failedAt: null, expiresAt: null },
    }, { session });
    return transaction;
  }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } }).catch((error: unknown) => {
    console.error("[wallet-charge] settlement failed", error instanceof Error ? error.name : "unknown");
    return undefined;
  });
  if (charged === undefined) return "pending";

  if (charged) {
    await notifyUser({
      userId: payment.userId,
      title: "شارژ کیف پول",
      message: "کیف پول شما مبلغ " + Number(charged.amount).toLocaleString("fa-IR") + " تومان شارژ شد.",
      type: "WALLET_CHARGED",
      category: "wallet",
      entityType: "WalletTransaction",
      entityId: charged._id,
      link: profileRoute("wallet"),
      eventKey: "WALLET_CHARGED:" + charged._id,
    }).catch(() => undefined);
  }
  return "success";
}

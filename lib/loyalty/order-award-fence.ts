import type { ClientSession } from "mongoose";
import Order from "@/model/Order";

// Cancellation changes this same document inside its financial transaction.
// Each order-dependent grant must acquire the fence in its own transaction.
export async function authorizeOrderAward(orderId: string, session: ClientSession, buyerId?: string) {
  const result = await Order.updateOne({
    _id: orderId, paymentStatus: "paid", status: { $ne: "cancelled" },
    ...(buyerId ? { user: buyerId } : {}),
  }, { $inc: { loyaltyAwardVersion: 1 } }, { session });
  return result.matchedCount === 1;
}

export type DeferredLoyaltyEffects = Array<() => Promise<unknown>>;

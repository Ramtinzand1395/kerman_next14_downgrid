import { createHash } from "node:crypto";
import StoreActivity from "@/model/StoreActivity";

export const day = 86_400_000;
export const retention = 90 * day;
export const digest = (value: string) => createHash("sha256").update(value).digest("hex");

type PurchasedItem = { product: unknown; variantId?: unknown; quantity: number };

export function basketSignature(products: PurchasedItem[], appointment?: unknown) {
  const keys = products.map(item => [String(item.product), String(item.variantId ?? ""), item.quantity].join(":"));
  return digest(JSON.stringify([keys.sort(), String(appointment ?? "")]));
}

// Called only after settlement. Never infer payment from browser redirects or a cleared cart.
export async function recordConversion(user: unknown, checkout: unknown, products: PurchasedItem[], appointment?: unknown) {
  const now = new Date();
  await StoreActivity.findOneAndUpdate({
    user: String(user), signature: basketSignature(products, appointment),
    state: "open", at: { $gte: new Date(now.getTime() - retention) },
  }, {
    $set: { state: "converted", checkout: String(checkout), convertedAt: now, at: now,
      expires: new Date(now.getTime() + retention) },
  }, { sort: { at: -1 }, maxTimeMS: 1000 }).select("_id").lean();
}

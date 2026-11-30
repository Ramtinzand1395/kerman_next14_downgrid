import { createHash } from "node:crypto";

const GATEWAY = "https://payment.zarinpal.com";
const MERCHANT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const WALLET_AUTHORITY = /^[AS][A-Za-z0-9]{35}$/;
export const WALLET_GATEWAY_TIMEOUT_MS = 10_000;

export function walletMerchant() {
  const id = process.env.ZARINPAL_MERCHANT_ID?.trim();
  if (!id || !MERCHANT_ID.test(id)) return null;
  return { id, fingerprint: createHash("sha256").update(id).digest("hex") };
}

export function walletCallbackUrl() {
  const configured = process.env.SITE_URL?.trim() || process.env.NEXT_PUBLIC_BASE_URL?.trim();
  if (!configured) return null;
  try {
    const site = new URL(configured);
    const local = process.env.NODE_ENV !== "production" && site.protocol === "http:"
      && ["localhost", "127.0.0.1", "[::1]"].includes(site.hostname);
    if ((!local && site.protocol !== "https:") || site.username || site.password) return null;
    return new URL("/api/payment-zarinpal/verify", site).href;
  } catch {
    return null;
  }
}

export function checkoutGatewayMinimum() {
  const configured = Number(process.env.ZARINPAL_CHECKOUT_MIN_TOMAN || 100);
  if (!Number.isSafeInteger(configured) || configured < 100) throw new Error("INVALID_GATEWAY_MINIMUM");
  return configured;
}

export function walletTomanToRial(amount: number) {
  return amount * 10;
}

export function walletStartPay(authority: string) {
  return GATEWAY + "/pg/StartPay/" + authority;
}

type GatewayResult = {
  data?: { code?: number; authority?: string; ref_id?: number | string; amount?: number };
  errors?: { code?: number };
};

export async function callWalletGateway(action: "request" | "verify", body: Record<string, unknown>) {
  const response = await fetch(GATEWAY + "/pg/v4/payment/" + action + ".json", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(WALLET_GATEWAY_TIMEOUT_MS),
  });
  const result = await response.json() as GatewayResult | null;
  return { ok: response.ok, status: response.status, data: result?.data, code: result?.errors?.code ?? result?.data?.code };
}

import { normalizeCatalogIdentity } from "./catalog-identities.ts";

export const BARCODE_MAX_SEQUENCE = 99_999_999;
export const BARCODE_COUNTER_ID = "KAT";

export function barcodeSequence(value: unknown): number | null {
  const match = /^kat([0-9]{8})$/.exec(normalizeCatalogIdentity(value) ?? "");
  return match && Number(match[1]) > 0 ? Number(match[1]) : null;
}

export function formatInternalBarcode(sequence: number) {
  return `KAT${String(sequence).padStart(8, "0")}`;
}

export function isBarcodeEligible(product: { isDigital?: unknown; isOnlineGame?: unknown }) {
  return product.isDigital !== true && product.isOnlineGame !== true;
}

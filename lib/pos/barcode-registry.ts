import type { ClientSession, Types } from "mongoose";
import BarcodeCounter from "../../model/BarcodeCounter.ts";
import BarcodeIdentity from "../../model/BarcodeIdentity.ts";
import {
  BARCODE_COUNTER_ID,
  BARCODE_MAX_SEQUENCE,
  barcodeSequence,
  formatInternalBarcode,
  isBarcodeEligible,
} from "./barcode-format.ts";
import { normalizeCatalogIdentity } from "./catalog-identities.ts";

type BarcodeSlot = { barcode?: string | null };
type BarcodeVariant = BarcodeSlot & { _id: Types.ObjectId; isActive?: boolean };
export type BarcodeProduct = BarcodeSlot & {
  _id: Types.ObjectId;
  status?: string;
  deletedAt?: Date | null;
  isDigital?: boolean;
  isOnlineGame?: boolean;
  productType?: string;
  variants?: BarcodeVariant[];
};

export class BarcodeError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status = 409) {
    super(code);
    this.name = "BarcodeError";
    this.code = code;
    this.status = status;
  }
}

export function barcodeType(barcode: string) {
  return barcodeSequence(barcode) === null ? "factory" as const : "internal" as const;
}

export function readBarcode(value: string | null | undefined) {
  return value?.trim() || null;
}

type Owner = { productId: Types.ObjectId; variantId: Types.ObjectId | null };

async function requireRegistry(session: ClientSession) {
  if (!await BarcodeCounter.exists({ _id: BARCODE_COUNTER_ID }).session(session)) {
    throw new BarcodeError("POS_BARCODE_REGISTRY_NOT_INITIALIZED", 503);
  }
}

async function reserveBarcode(barcode: string, owner: Owner, session: ClientSession) {
  const normalizedBarcode = normalizeCatalogIdentity(barcode)!;
  const registryOwner = await BarcodeIdentity.findOne({ normalizedBarcode }).session(session);
  if (registryOwner) {
    if (
      String(registryOwner.productId) === String(owner.productId) &&
      String(registryOwner.variantId) === String(owner.variantId)
    ) return;
    throw new BarcodeError("POS_BARCODE_ALREADY_RESERVED");
  }

  try {
    await BarcodeIdentity.create([{
      ...owner, barcode, normalizedBarcode, barcodeType: barcodeType(barcode),
    }], { session });
  } catch (error) {
    if ((error as { code?: number }).code === 11000) {
      throw new BarcodeError("POS_BARCODE_ALREADY_RESERVED");
    }
    throw error;
  }
}

export async function allocateBarcode(owner: Owner, session: ClientSession) {
  const existing = await BarcodeIdentity.findOne({ ...owner, barcodeType: "internal" })
    .session(session);
  if (existing) return existing.barcode;

  const counter = await BarcodeCounter.findOneAndUpdate(
    { _id: BARCODE_COUNTER_ID, value: { $lt: BARCODE_MAX_SEQUENCE } },
    { $inc: { value: 1 } },
    { session, returnDocument: "after" },
  );
  if (!counter) {
    await requireRegistry(session);
    throw new BarcodeError("POS_BARCODE_CAPACITY_EXHAUSTED");
  }

  const barcode = formatInternalBarcode(counter.value);
  await reserveBarcode(barcode, owner, session);
  return barcode;
}

export async function prepareProductBarcodes(
  product: BarcodeProduct,
  previous: BarcodeProduct | null,
  session: ClientSession,
) {
  const physical = isBarcodeEligible(product);
  const eligible = product.status === "published" && !product.deletedAt && physical;
  const startedSelling = eligible &&
    (previous?.status !== "published" || Boolean(previous.deletedAt) || !isBarcodeEligible(previous));
  const previousVariants = new Map((previous?.variants ?? []).map((variant) => [String(variant._id), variant]));

  async function prepareSlot(
    slot: BarcodeSlot,
    previousSlot: BarcodeSlot | undefined,
    variantId: Types.ObjectId | null,
    autoAllocate: boolean,
  ) {
    const owner = { productId: product._id, variantId };
    const previousBarcode = readBarcode(previousSlot?.barcode);
    const requestedBarcode = readBarcode(slot.barcode);

    if (previousBarcode && !requestedBarcode) slot.barcode = previousBarcode;
    const barcode = readBarcode(slot.barcode);
    if (barcode && barcode !== previousBarcode) {
      if (!physical) throw new BarcodeError("POS_BARCODE_PRODUCT_INELIGIBLE");
      if (barcodeType(barcode) === "internal" || (previousBarcode && barcodeType(previousBarcode) === "internal")) {
        throw new BarcodeError("POS_BARCODE_INTERNAL_IMMUTABLE");
      }
      await requireRegistry(session);
      await reserveBarcode(barcode, owner, session);
    } else if (!barcode && autoAllocate) {
      slot.barcode = await allocateBarcode(owner, session);
    }
  }

  await prepareSlot(product, previous ?? undefined, null, eligible && product.productType !== "multi" &&
    (startedSelling || previous?.productType === "multi"));

  for (const variant of product.variants ?? []) {
    const previousVariant = previousVariants.get(String(variant._id));
    const autoAllocate = eligible && product.productType === "multi" && variant.isActive !== false &&
      (startedSelling || !previousVariant || previousVariant.isActive === false || previous?.productType !== "multi");
    await prepareSlot(variant, previousVariant, variant._id, autoAllocate);
  }
}

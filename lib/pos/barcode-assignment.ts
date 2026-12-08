import { createHash } from "node:crypto";
import Product from "../../model/Product.ts";
import { isBarcodeEligible } from "./barcode-format.ts";
import { allocateBarcode, BarcodeError, barcodeType, readBarcode } from "./barcode-registry.ts";
import { appendCatalogChange, runCatalogTransaction } from "./catalog-outbox.ts";

export type BarcodeAssignment = {
  productId: string;
  variantId?: string;
  idempotencyKey: string;
  deviceId: string;
};

export function assignPosBarcode(input: BarcodeAssignment) {
  return runCatalogTransaction(async (session) => {
    const product = await Product.findOne({
      _id: input.productId, status: "published", deletedAt: null,
    }).session(session);
    if (!product) throw new BarcodeError("POS_BARCODE_PRODUCT_NOT_FOUND", 404);
    if (!isBarcodeEligible(product)) throw new BarcodeError("POS_BARCODE_PRODUCT_INELIGIBLE");

    const multi = product.productType === "multi";
    if (multi && !input.variantId) throw new BarcodeError("POS_BARCODE_VARIANT_REQUIRED", 400);
    if (!multi && input.variantId) throw new BarcodeError("POS_BARCODE_VARIANT_UNEXPECTED", 400);
    const variant = input.variantId ? product.variants.id(input.variantId) : null;
    if (input.variantId && !variant) throw new BarcodeError("POS_BARCODE_VARIANT_NOT_FOUND", 404);
    if (variant?.isActive === false) throw new BarcodeError("POS_BARCODE_VARIANT_INACTIVE");

    const productId = String(product._id);
    const variantId = variant ? String(variant._id) : null;
    const existing = readBarcode(variant ? variant.barcode : product.barcode);
    if (existing) return { barcode: existing, barcodeType: barcodeType(existing), productId, variantId, created: false };

    const barcode = await allocateBarcode({ productId: product._id, variantId: variant?._id ?? null }, session);
    const updated = await Product.findOneAndUpdate(
      { _id: product._id, ...(variant ? { "variants._id": variant._id } : {}) },
      {
        $set: {
          [variant ? "variants.$.barcode" : "barcode"]: barcode,
          catalogRevision: (product.catalogRevision ?? 0) + 1,
        },
      },
      { session, returnDocument: "after" },
    );

    const requestHash = createHash("sha256")
      .update(JSON.stringify([input.deviceId, productId, variantId, input.idempotencyKey]))
      .digest("hex");
    await appendCatalogChange({
      product: updated,
      eventType: "updated",
      changes: variant ? ["variants"] : ["catalog"],
      source: "pos",
      idempotencyKey: `barcode:${requestHash}`,
    }, session);
    return { barcode, barcodeType: "internal" as const, productId, variantId, created: true };
  });
}

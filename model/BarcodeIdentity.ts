import mongoose, { Schema, model, type Types } from "mongoose";

export type BarcodeIdentityRecord = {
  barcode: string;
  normalizedBarcode: string;
  barcodeType: "factory" | "internal";
  productId: Types.ObjectId;
  variantId: Types.ObjectId | null;
};

const barcodeIdentitySchema = new Schema<BarcodeIdentityRecord>(
  {
    barcode: { type: String, required: true },
    normalizedBarcode: { type: String, required: true, unique: true },
    barcodeType: { type: String, required: true, enum: ["factory", "internal"] },
    productId: { type: Schema.Types.ObjectId, required: true },
    variantId: { type: Schema.Types.ObjectId, default: null },
  },
  { autoCreate: false, autoIndex: false, timestamps: true },
);

barcodeIdentitySchema.index(
  { productId: 1, variantId: 1 },
  { unique: true, partialFilterExpression: { barcodeType: "internal" } },
);

export default (mongoose.models.BarcodeIdentity as mongoose.Model<BarcodeIdentityRecord>) ||
  model("BarcodeIdentity", barcodeIdentitySchema);

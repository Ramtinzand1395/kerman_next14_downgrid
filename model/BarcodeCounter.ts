import mongoose, { Schema, model } from "mongoose";

const barcodeCounterSchema = new Schema<{ _id: string; value: number }>(
  {
    _id: { type: String, required: true },
    value: { type: Number, required: true },
  },
  { autoCreate: false, autoIndex: false, versionKey: false },
);

export default (mongoose.models.BarcodeCounter as mongoose.Model<{ _id: string; value: number }>) ||
  model("BarcodeCounter", barcodeCounterSchema);

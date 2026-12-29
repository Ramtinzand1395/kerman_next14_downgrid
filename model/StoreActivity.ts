import { Schema, model, models, type Model } from "mongoose";

export type BasketLine = {
  kind: "product" | "service";
  id: string;
  variant: string;
  title: string;
  quantity: number;
  price: number;
};

export interface StoreActivity {
  _id: string;
  kind: "visit" | "basket";
  user: string | null;
  browser: string;
  at: Date;
  expires: Date;
  state?: "open" | "empty" | "converted";
  revision?: number;
  lines: BasketLine[];
  added: string[];
  signature?: string;
  checkout?: string;
  convertedAt?: Date;
}

// Anonymous IDs are digests. Account names and phone numbers are never copied here.
const schema = new Schema<StoreActivity>({
  _id: String,
  kind: { type: String, enum: ["visit", "basket"], required: true },
  user: { type: String, default: null },
  browser: String,
  at: Date,
  expires: { type: Date, expires: 0 },
  state: { type: String, enum: ["open", "empty", "converted"] },
  revision: Number,
  lines: { type: [new Schema({
    kind: String, id: String, variant: String, title: String, quantity: Number, price: Number,
  }, { _id: false })], default: undefined },
  added: { type: [String], default: undefined },
  signature: String,
  checkout: String,
  convertedAt: Date,
}, { versionKey: false });

schema.index({ kind: 1, at: -1 });
schema.index({ user: 1, signature: 1, at: -1 });
schema.index({ checkout: 1 }, { unique: true, sparse: true });

export default (models.StoreActivity as Model<StoreActivity> | undefined)
  ?? model<StoreActivity>("StoreActivity", schema);

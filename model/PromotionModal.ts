import mongoose, { Schema, model, type Model, type Types } from "mongoose";

export interface IPromotionModal {
  name: string;
  title: string;
  body: string;
  ctaLabel: string;
  ctaHref: string;
  dismissLabel: string;
  coupon: Types.ObjectId | null;
  pages?: string[];
  format?: "popup" | "bar" | "float";
  strip?: { background: string; foreground: string; accent?: string; radius?: number; side?: "left" | "right"; panelWidth?: number; panelHeight?: number; height: number; fontSize: number; motion: "scroll" | "fade" | "still"; seconds: number };
  kind?: "ad" | "info" | "warning" | "discount" | "special";
  audience?: string;
  targets?: string[];
  startsAt?: Date | null;
  endsAt?: Date | null;
  banner?: string;
  maxViews?: number;
  repeatMinutes?: number;
  dismissible?: boolean;
  isActive: boolean;
  priority: number;
  deletedAt: Date | null;
}

const schema = new Schema<IPromotionModal>({
  name: { type: String, required: true, trim: true },
  title: { type: String, required: true, trim: true },
  body: { type: String, required: true, trim: true },
  ctaLabel: { type: String, required: true, trim: true },
  ctaHref: { type: String, required: true },
  dismissLabel: { type: String, default: "فعلاً نه" },
  coupon: { type: Schema.Types.ObjectId, ref: "Coupon", default: null, index: true },
  isActive: { type: Boolean, default: false },
  priority: { type: Number, default: 0 },
  pages: { type: [String], default: undefined },
  strip: { type: new Schema({
    background: String, foreground: String, accent: String, radius: Number, side: String, panelWidth: Number, panelHeight: Number, height: Number, fontSize: Number, motion: String, seconds: Number,
  }, { _id: false }), default: undefined },
  format: String, kind: String, audience: String, targets: [String],
  startsAt: Date, endsAt: Date, banner: String,
  maxViews: Number, repeatMinutes: Number, dismissible: Boolean,
  deletedAt: { type: Date, default: null },
}, { timestamps: true });
schema.index({ isActive: 1, deletedAt: 1, priority: -1 });

export default (mongoose.models.PromotionModal as Model<IPromotionModal> | undefined)
  || model<IPromotionModal>("PromotionModal", schema);

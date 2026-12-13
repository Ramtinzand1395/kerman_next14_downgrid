import mongoose, { Schema } from "mongoose";
import { reviewStatuses, type DeliveryRatings, type DeliveryKind, type DeliverySource, type ReviewStatus } from "../lib/review-status.ts";

type DeliveryReviewRecord = {
  user: mongoose.Types.ObjectId;
  target: mongoose.Types.ObjectId;
  source: DeliverySource;
  kind: DeliveryKind;
  orderNumber: string;
  customerName?: string;
  courierName?: string;
  rating: number;
  criteria: DeliveryRatings;
  text: string;
  status: ReviewStatus;
  reviewedBy?: mongoose.Types.ObjectId;
  reviewedAt?: Date;
  rejectionReason?: string;
  createdAt: Date;
  updatedAt: Date;
};

const score = { type: Number, min: 1, max: 5, validate: Number.isInteger };
const criteriaSchema = new Schema<DeliveryRatings>({ speed: score, behavior: score, condition: score, punctuality: score }, { _id: false });
const schema = new Schema<DeliveryReviewRecord>({
  user: { type: Schema.Types.ObjectId, ref: "User", required: true },
  target: { type: Schema.Types.ObjectId, required: true },
  source: { type: String, enum: ["order", "appointment"], required: true },
  kind: { type: String, enum: ["product", "game_install", "repair", "other"], required: true },
  orderNumber: { type: String, required: true },
  customerName: String,
  courierName: String,
  rating: { ...score, required: true },
  criteria: { type: criteriaSchema, default: () => ({}) },
  text: { type: String, maxlength: 2000, default: "" },
  status: { type: String, enum: reviewStatuses, default: "pending", required: true },
  reviewedBy: { type: Schema.Types.ObjectId, ref: "User" },
  reviewedAt: Date,
  rejectionReason: { type: String, maxlength: 500 },
}, { timestamps: true });

schema.index({ user: 1, source: 1, target: 1 }, { unique: true });
schema.index({ status: 1, createdAt: -1 });

export default (mongoose.models.DeliveryReview as mongoose.Model<DeliveryReviewRecord> | undefined)
  ?? mongoose.model<DeliveryReviewRecord>("DeliveryReview", schema);

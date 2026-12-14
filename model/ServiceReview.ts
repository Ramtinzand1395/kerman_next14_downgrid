import mongoose, { Schema } from "mongoose";
import { reviewStatuses, type ReviewStatus } from "../lib/review-status.ts";

type ServiceReviewRecord = {
  user: mongoose.Types.ObjectId;
  appointment: mongoose.Types.ObjectId;
  kind: "game_install" | "repair" | "other";
  rating: number;
  quality: number;
  courierRating?: number;
  text: string;
  status: ReviewStatus;
  reviewedBy?: mongoose.Types.ObjectId;
  reviewedAt?: Date;
  rejectionReason?: string;
  createdAt: Date;
  updatedAt: Date;
};

const score = { type: Number, min: 1, max: 5, validate: Number.isInteger, required: true };
const schema = new Schema<ServiceReviewRecord>({
  user: { type: Schema.Types.ObjectId, ref: "User", required: true },
  appointment: { type: Schema.Types.ObjectId, ref: "Appointment", required: true, unique: true },
  kind: { type: String, enum: ["game_install", "repair", "other"], required: true },
  rating: score,
  quality: score,
  courierRating: { ...score, required: false },
  text: { type: String, required: true, trim: true, maxlength: 2000 },
  status: { type: String, enum: reviewStatuses, required: true, default: "pending" },
  reviewedBy: { type: Schema.Types.ObjectId, ref: "User" },
  reviewedAt: Date,
  rejectionReason: { type: String, maxlength: 500 },
}, { timestamps: true });

schema.index({ status: 1, createdAt: -1 });
schema.index({ user: 1, appointment: 1 });

export default (mongoose.models.ServiceReview as mongoose.Model<ServiceReviewRecord> | undefined)
  ?? mongoose.model<ServiceReviewRecord>("ServiceReview", schema);

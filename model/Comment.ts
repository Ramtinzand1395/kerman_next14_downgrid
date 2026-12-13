import mongoose from "mongoose";
import { reviewStatuses } from "../lib/review-status.ts";

const commentSchema = new mongoose.Schema(
  {
    text: {
      type: String,
      required: true,
    },

    rating: {
      type: Number,
      default: null,
    },
    verified: {
      type: Boolean,
      default: false,
    },
    order: { type: mongoose.Schema.Types.ObjectId, ref: "Order" },
    status: { type: String, enum: reviewStatuses },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", select: false },
    reviewedAt: { type: Date, select: false },
    rejectionReason: { type: String, maxlength: 500, select: false },
    firstApprovedAt: { type: Date, select: false },

    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
      product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      default: null,
    },
  },
  { timestamps: true }
);
commentSchema.index({ status: 1, createdAt: -1 });

export default mongoose.models.Comment ||
  mongoose.model("Comment", commentSchema);

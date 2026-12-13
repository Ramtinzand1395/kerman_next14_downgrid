import mongoose, { Schema, Types } from "mongoose";
import type { priceCheckout } from "@/lib/checkout-pricing";
import type { parseAnalyticsSession } from "@/lib/analytics/ecommerce";
import type { WalletCreditBucket } from "@/lib/loyalty/wallet-allocation";

interface HybridCheckoutRecord {
  user: Types.ObjectId;
  wallet?: Types.ObjectId;
  status: "reserved" | "awaiting_gateway" | "completed" | "released" | "refund_required" | "refunded";
  confirmation: string;
  walletOnlyRequest?: string;
  appointment?: Types.ObjectId;
  appointmentAmount?: number;
  serviceCartSignature?: string;
  serviceRequestId?: string;
  snapshot: Awaited<ReturnType<typeof priceCheckout>>;
  analyticsSession?: ReturnType<typeof parseAnalyticsSession>;
  walletAmount: number;
  gatewayAmount: number;
  gatewayRial: number;
  credits: WalletCreditBucket[];
  expiresAt: Date;
  authority?: string;
  paymentRefId?: number;
  merchantFingerprint?: string;
  gatewayVerifiedAt?: Date;
  leaseId?: string;
  leaseUntil?: Date;
  releaseReason?: string;
  effectsCompletedAt?: Date;
  nextEffectsAt?: Date;
  refundReference?: string;
  refundRecordedAt?: Date;
  refundRecordedBy?: Types.ObjectId;
}

const schema = new Schema<HybridCheckoutRecord>({
  user: { type: Schema.Types.ObjectId, required: true, ref: "User" },
  wallet: { type: Schema.Types.ObjectId, ref: "Wallet" },
  status: { type: String, required: true, enum: [
    "reserved", "awaiting_gateway", "completed", "released", "refund_required", "refunded",
  ] },
  confirmation: { type: String, required: true },
  walletOnlyRequest: { type: String, immutable: true },
  appointment: { type: Schema.Types.ObjectId, ref: "Appointment", immutable: true },
  appointmentAmount: { type: Number, min: 0, immutable: true },
  serviceCartSignature: { type: String, immutable: true },
  serviceRequestId: { type: String, immutable: true },
  snapshot: { type: Schema.Types.Mixed, required: true, immutable: true },
  analyticsSession: Schema.Types.Mixed,
  walletAmount: { type: Number, required: true, min: 0, immutable: true },
  gatewayAmount: { type: Number, required: true, min: 0, immutable: true },
  gatewayRial: { type: Number, required: true, min: 0, immutable: true },
  credits: [{ _id: false, amount: Number, expiresAt: Date, sourceTx: Schema.Types.ObjectId }],
  expiresAt: { type: Date, required: true },
  authority: String,
  paymentRefId: Number,
  merchantFingerprint: String,
  gatewayVerifiedAt: Date,
  leaseId: String,
  leaseUntil: Date,
  releaseReason: String,
  effectsCompletedAt: Date,
  nextEffectsAt: Date,
  refundReference: String,
  refundRecordedAt: Date,
  refundRecordedBy: Schema.Types.ObjectId,
}, { timestamps: true });

schema.index({ status: 1, expiresAt: 1 });
schema.index({ status: 1, nextEffectsAt: 1 });
schema.index({ user: 1, createdAt: -1 });
schema.index({ refundReference: 1 }, { unique: true, partialFilterExpression: { refundReference: { $type: "string" } } });

export default (mongoose.models.HybridCheckout as mongoose.Model<HybridCheckoutRecord> | undefined)
  ?? mongoose.model<HybridCheckoutRecord>("HybridCheckout", schema);

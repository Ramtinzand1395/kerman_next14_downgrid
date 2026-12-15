import mongoose, { Schema } from "mongoose";

const audit = new Schema({
  actor: { type: String, required: true },
  action: { type: String, required: true },
  at: { type: Date, required: true },
}, { _id: false });

const schema = new Schema({
  slug: { type: String, required: true },
  state: { type: String, enum: ["draft", "published", "paused"], required: true },
  startsAt: { type: Date, default: null },
  endsAt: { type: Date, default: null },
  advertAt: { type: Date, default: null },
  priority: { type: Number, required: true },
  content: { type: Schema.Types.Mixed, required: true },
  revision: { type: Number, required: true, default: 0 },
  deletedAt: { type: Date, default: null },
  audit: { type: [audit], default: [] },
}, { timestamps: true, bufferCommands: false });

schema.index({ slug: 1 }, { unique: true, partialFilterExpression: { deletedAt: null } });
schema.index({ state: 1, deletedAt: 1, endsAt: 1, advertAt: 1 });
schema.index({ state: 1, deletedAt: 1, startsAt: 1 });

export default mongoose.models.StorefrontCampaign ||
  mongoose.model("StorefrontCampaign", schema);

import mongoose, { Schema } from "mongoose";

const schema = new Schema({
  promotion: { type: Schema.Types.ObjectId, required: true },
  viewer: { type: String, required: true },
  last: Date,
  nonce: String,
  clicked: Boolean,
  closed: Boolean,
  views: Number,
  clicks: Number,
  closes: Number,
  mobile: Number,
  mobileClicks: Number,
  mobileCloses: Number,
  pages: { type: Map, of: Number },
});
schema.index({ promotion: 1, viewer: 1 }, { unique: true });

export default mongoose.models.PromotionView || mongoose.model("PromotionView", schema);

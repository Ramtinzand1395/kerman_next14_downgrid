import mongoose, { Schema } from "mongoose";

const schema = new Schema({
  campaignId: { type: Schema.Types.ObjectId, required: true, index: true },
  device: { type: String, enum: ["desktop", "mobile"], required: true },
  publicId: { type: String, required: true, unique: true },
  url: { type: String, required: true },
  width: { type: Number, required: true },
  height: { type: Number, required: true },
  actor: { type: String, required: true },
}, { timestamps: true, bufferCommands: false });

export default mongoose.models.CampaignAsset || mongoose.model("CampaignAsset", schema);

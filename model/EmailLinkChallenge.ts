import mongoose from "mongoose";

const EmailLinkChallengeSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, required: true },
  sessionId: { type: String, required: true },
  kind: { type: String, enum: ["google", "email"], required: true },
  email: String,
  googleSubject: String,
  expiresAt: { type: Date, required: true, expires: 0 },
}, { autoCreate: process.env.NODE_ENV !== "production", autoIndex: process.env.NODE_ENV !== "production" });

export default mongoose.models.EmailLinkChallenge
  || mongoose.model("EmailLinkChallenge", EmailLinkChallengeSchema);

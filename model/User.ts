import mongoose, { Schema, model, Document } from "mongoose";
import { VIP_TIERS, VipTier } from "@/types/loyalty";

// تعریف interface TypeScript
interface IUser extends Document {
  username?: string;
  firstName?: string;
  wheelDrawVersion?: number;
  lastName?: string;
  storeOrderPendingSignup?: boolean;
  legacyCustomerId?: mongoose.Types.ObjectId;
  barcodes?: string[];
  storeProfile?: StoreProfile;
  email?: string;
  verifiedEmailKey?: string;
  emailVerifiedAt?: Date;
  emailVerificationProvider?: "google" | "email";
  googleSubject?: string;
  newsletterSubscribedAt?: Date;
  mobile: string;
  role: string;
  newsletter: boolean;
  gender?: string;
  birthday?: Date;
  favorites: mongoose.Types.ObjectId[];
  addresses: mongoose.Types.ObjectId[];
  orders: mongoose.Types.ObjectId[];
  comments: mongoose.Types.ObjectId[];
  tempPayments: mongoose.Types.ObjectId[];
  // ---- باشگاه مشتریان ----
  /** کد دعوت اختصاصی کاربر (یکتا) */
  referralCode: string;
  /** سطح VIP فعلی */
  vipTier?: VipTier;
  /** مجموع خرید موفق (تومان) — مبنای ارتقای VIP */
  totalPurchase: number;
  /** تعداد سفارش‌های موفق */
  successfulOrders: number;
  /** زمان تکمیل احراز شماره و ثبت نام */
  phoneVerifiedAt?: Date;
  registrationCompletedAt?: Date;
  yaldaSmsVipJoinedAt?: Date;
  /** کد دعوت ثبت شده در جریان OTP؛ فقط سرور می تواند آن را مصرف کند */
  pendingReferralCode?: string;
  /** شناسه امن جریان ثبت نام برای retry مزایای باشگاه */
  signupIntentId?: string;
  /** زمان تکمیل تمام مزایای ثبت نام (کد دعوت شخصی، اتصال معرف و XP) */
  loyaltySignupCompletedAt?: Date;
  /** سفارش هایی که شمارنده های خریدشان اتمیک اعمال شده است */
  loyaltyProcessedOrders: mongoose.Types.ObjectId[];
  /** اولین سفارش موفق قطعی؛ برای حفظ سیاست «اولین خرید» */
  firstSuccessfulOrder?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

interface StoreProfile {
  name?: string;
  lastName?: string;
  sex?: string;
  birthday?: string;
  description?: string;
}

const StoreProfileSchema = new Schema<StoreProfile>(
  { name: String, lastName: String, sex: String, birthday: String, description: String },
  { _id: false },
);

// تعریف Schema
const UserSchema = new Schema<IUser>(
  {
    username: { type: String, default: "کاربر", required: true },
    wheelDrawVersion: { type: Number, select: false },
    firstName: { type: String, trim: true, maxlength: 80 },
    lastName: { type: String, trim: true, maxlength: 80 },
    storeOrderPendingSignup: Boolean,
    legacyCustomerId: { type: Schema.Types.ObjectId, select: false, immutable: true },
    barcodes: { type: [String], default: undefined, select: false },
    storeProfile: { type: StoreProfileSchema, select: false },
    email: { type: String, sparse: true },
    verifiedEmailKey: { type: String, select: false },
    emailVerifiedAt: Date,
    emailVerificationProvider: { type: String, enum: ["google", "email"] },
    googleSubject: { type: String, select: false },
    newsletterSubscribedAt: Date,
    mobile: { type: String, unique: true, required: true },
    role: {
      type: String,
      enum: ["user", "admin", "superadmin"],
      default: "user",
    },
    newsletter: { type: Boolean, default: false },
    gender: { type: String },
    birthday: { type: Date },
    favorites: [{ type: mongoose.Schema.Types.ObjectId, ref: "Favorite" }],
    addresses: [{ type: mongoose.Schema.Types.ObjectId, ref: "Address" }],
    orders: [{ type: mongoose.Schema.Types.ObjectId, ref: "Order" }],
    comments: [{ type: mongoose.Schema.Types.ObjectId, ref: "Comment" }],
    tempPayments: [
      { type: mongoose.Schema.Types.ObjectId, ref: "TempPayment" },
    ],
    // ---- باشگاه مشتریان ----
    referralCode: { type: String, unique: true, sparse: true, index: true },
    vipTier: { type: String, enum: VIP_TIERS },
    totalPurchase: { type: Number, default: 0, min: 0 },
    successfulOrders: { type: Number, default: 0, min: 0 },
    phoneVerifiedAt: Date,
    registrationCompletedAt: Date,
    yaldaSmsVipJoinedAt: { type: Date, index: true, sparse: true, select: false },
    pendingReferralCode: { type: String, maxlength: 32 },
    signupIntentId: { type: String, maxlength: 64, index: true, sparse: true },
    loyaltySignupCompletedAt: Date,
    loyaltyProcessedOrders: [
      { type: mongoose.Schema.Types.ObjectId, ref: "Order" },
    ],
    firstSuccessfulOrder: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Order",
    },
  },
  {
    timestamps: true, // ایجاد خودکار createdAt و updatedAt
  }
);

UserSchema.index({ createdAt: 1 });
UserSchema.index({ legacyCustomerId: 1 }, { unique: true, sparse: true });
UserSchema.index({ barcodes: 1 }, { unique: true, partialFilterExpression: { "barcodes.0": { $exists: true } } });

// Reload an older development model so new accounts keep both name fields.
if (mongoose.models.User && process.env.NODE_ENV === "development" &&
    (!mongoose.models.User.schema.path("firstName") ||
     !mongoose.models.User.schema.path("verifiedEmailKey") ||
     !mongoose.models.User.schema.path("storeProfile") ||
     !mongoose.models.User.schema.path("yaldaSmsVipJoinedAt"))) {
  mongoose.deleteModel("User");
}

const User = mongoose.models.User || model<IUser>("User", UserSchema);
export default User;

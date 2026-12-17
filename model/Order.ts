import mongoose from "mongoose";
import { AnalyticsSessionSchema } from "./AnalyticsSessionSchema";

const PurchaseAnalyticsSchema = new mongoose.Schema({
  session: { type: AnalyticsSessionSchema, default: undefined },
  nextAttemptAt: Date,
  claimToken: String,
  attempts: { type: Number, default: 0 },
  sentAt: Date,
  failedAt: Date,
}, { _id: false });

const OrderStatusEnum = [
  "pending",
  "processing",
  "shipped",
  "delivered",
  "cancelled",
];

const PaymentStatusEnum = ["unpaid", "paid", "failed", "pending_refund"];

// Sparse unique indexes ignore a missing field, but still index explicit nulls.
// Optional unique identifiers must therefore be stored as `undefined` when empty.
const normalizeOptionalUniqueString = (value: unknown) => {
  if (typeof value !== "string") return undefined;

  const normalized = value.trim();
  return normalized || undefined;
};

const AddressSnapshotSchema = new mongoose.Schema(
  {
    province: { type: String, required: true },
    city: { type: String, required: true },
    address: { type: String, required: true },
    plaque: { type: String, default: "" },
    unit: { type: String, default: "" },
    postalCode: { type: String, default: "" },
    recipientName: { type: String, default: "" },
    recipientMobile: { type: String, default: "" },
  },
  { _id: false },
);

const VariantAttributeSchema = new mongoose.Schema(
  {
    groupId: { type: String, required: true },
    key: { type: String, required: true },
    label: { type: String, required: true },
    optionId: { type: String, required: true },
    optionLabel: { type: String, required: true },
  },
  { _id: false },
);

const ShippingSnapshotSchema = new mongoose.Schema(
  {
    method: { type: String, enum: ["kerman_local", "national_collect", "tipax", "post_pishtaz"], required: true },
    title: { type: String, required: true },
    freeReason: { type: String, enum: ["loyalty_minimum", "spin_reward"], default: undefined },
    dispatchTime: String,
    feeToman: { type: Number, default: null, min: 0 },
    paymentTiming: { type: String, enum: ["online", "on_delivery"], required: true },
    feeStatus: { type: String, enum: ["fixed", "pending_carrier"], required: true },
    destinationCity: { type: String, required: true },
    addressSnapshot: { type: AddressSnapshotSchema, required: true },
    trackingCode: { type: String, trim: true, maxlength: 64, default: null },
  },
  { _id: false },
);

const OrderSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },

    address: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Address",
      default: null,
    },

    // Historical copy: remains available if the profile address is edited/deleted.
    addressSnapshot: {
      type: AddressSnapshotSchema,
      default: null,
    },

    items: [
      {
        product: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Product",
          required: true,
        },
        isOnlineGame: Boolean,
        productTitle: {
          type: String,
          default: null,
        },
        productImage: { type: String, default: null },
        productSku: { type: String, default: null },
        variantId: {
          type: mongoose.Schema.Types.ObjectId,
          default: null,
        },
        variantTitle: {
          type: String,
          default: null,
        },
        variantSku: {
          type: String,
          default: null,
        },
        variantAttributes: { type: [VariantAttributeSchema], default: [] },
        price: { type: Number, required: true },
        discountPrice: Number,
        quantity: { type: Number, required: true },
        total: { type: Number, required: true },
      },
    ],

    // Same order as items, written only when the payment and inventory commit.
    salePurchasePrices: { type: [Number], select: false, default: undefined },

    buyerSnapshot: {
      name: { type: String, default: "" },
      mobile: { type: String, default: "" },
    },
    sellerSnapshot: {
      name: { type: String, default: "" },
      phone: { type: String, default: "" },
      email: { type: String, default: "" },
      address: { type: String, default: "" },
    },

    totalPrice: {
      type: Number,
      required: true,
    },

    shippingCost: {
      type: Number,
      default: null,
    },

    shippingPaymentType: {
      type: String,
      enum: ["PREPAID", "COLLECT"],
      required: false,
    },

    shipping: {
      type: ShippingSnapshotSchema,
      default: null,
    },

    finalPrice: {
      type: Number,
      required: true,
    },

    status: {
      type: String,
      enum: OrderStatusEnum,
      default: "pending",
    },

    paymentStatus: {
      type: String,
      enum: PaymentStatusEnum,
      default: "unpaid",
    },
    paymentGateway: {
      type: String,
      enum: ["zarinpal", "wallet", "mixed"],
      default: null,
    },
    walletPaidAmount: { type: Number, min: 0 },
    gatewayPaidAmount: { type: Number, min: 0 },
    walletRefundedAmount: { type: Number, min: 0 },
    walletRefundedAt: Date,
    inventoryDebitedPhysicalProducts: { type: [mongoose.Schema.Types.ObjectId], default: undefined },
    cashbackAuthorizedAt: Date,
    cashbackRecoveredAmount: { type: Number, min: 0 },
    loyaltyAwardVersion: Number,
    loyaltyQualifyingAmount: Number,
    loyaltyReversal: { type: new mongoose.Schema({
      reversedAt: Date,
      reviewPending: Boolean,
      reviewedAt: Date,
      reviewedBy: mongoose.Schema.Types.ObjectId,
      items: [{
        _id: false,
        kind: String,
        reason: String,
        unit: String,
        awarded: Number,
        recovered: Number,
        source: mongoose.Schema.Types.ObjectId,
      }],
    }, { _id: false }), select: false },
    walletReservationId: { type: mongoose.Schema.Types.ObjectId, ref: "HybridCheckout" },
    paymentAuthority: {
      type: String,
      set: normalizeOptionalUniqueString,
    },
    paymentRefId: {
      type: Number,
      index: true,
      sparse: true,
      default: null,
    },
    paymentCardPan: {
      type: String,
      default: null,
    },
    paymentFeeType: {
      type: String,
      default: null,
    },

    paymentFee: {
      type: Number,

      default: null,
    },

    paymentVerifiedAt: {
      type: Date,

      default: null,
    },

    purchaseAnalytics: { type: PurchaseAnalyticsSchema, default: undefined, select: false },

    // Atomic claim used by the loyalty purchase hook. Setting this before any
    // loyalty side effect makes concurrent/replayed payment callbacks no-ops.
    loyaltyProcessedAt: {
      type: Date,
      default: null,
    },
    loyaltyProcessingToken: {
      type: String,
      default: null,
    },
    loyaltyProcessingStartedAt: {
      type: Date,
      default: null,
    },
    loyaltyProcessingExpiresAt: {
      type: Date,
      default: null,
    },

    // کوپن اعمال‌شده روی سفارش
    couponCode: {
      type: String,
      default: null,
    },
    couponDiscount: {
      type: Number,
      default: 0,
    },

    // کلید idempotency سمت کلاینت — جلوگیری از ثبت سفارش تکراری (پرداخت کیف پول)
    clientRequestKey: {
      type: String,
      unique: true,
      sparse: true,
      set: normalizeOptionalUniqueString,
    },

    trackingCode: {
      type: String,
      unique: true,
      sparse: true,
    },
    invoiceNumber: {
      type: String,
      unique: true,
      sparse: true,
    },

    description: String,
  },
  {
    timestamps: true,
    autoIndex: process.env.NODE_ENV === "production" ? false : undefined,
    toJSON: {
      transform(_doc, value) {
        delete value.salePurchasePrices;
        delete value.purchaseAnalytics;
      },
    },
  },
);

OrderSchema.index({ paymentAuthority: 1 }, { name: "unique_payment_authority", unique: true, sparse: true });
OrderSchema.index({ paymentStatus: 1, paymentVerifiedAt: 1, createdAt: 1 });
OrderSchema.index({ createdAt: 1, status: 1, paymentStatus: 1 });
OrderSchema.index(
  { "purchaseAnalytics.nextAttemptAt": 1 },
  { partialFilterExpression: { "purchaseAnalytics.nextAttemptAt": { $type: "date" } } },
);

OrderSchema.pre("validate", function () {
  const wallet = this.get("walletPaidAmount");
  const gateway = this.get("gatewayPaidAmount");
  if (wallet === undefined && gateway === undefined && this.get("paymentGateway") !== "mixed") return;
  if (typeof wallet !== "number" || typeof gateway !== "number"
    || !Number.isSafeInteger(wallet) || !Number.isSafeInteger(gateway)
    || wallet < 0 || gateway < 0 || wallet + gateway !== this.get("finalPrice")) {
    this.invalidate("walletPaidAmount", "Recorded wallet and gateway amounts must cover the order exactly");
  }
});

export default mongoose.models.Order || mongoose.model("Order", OrderSchema);

export const reviewKinds = ["product", "delivery", "service"] as const;
export type ReviewKind = (typeof reviewKinds)[number];

export const reviewStatuses = ["pending", "approved", "rejected"] as const;
export type ReviewStatus = (typeof reviewStatuses)[number];
export type ReviewState = { status?: ReviewStatus | null; verified?: boolean; rejectionReason?: string | null };

export function reviewStatus(review: ReviewState): ReviewStatus {
  return review.status ?? (review.verified ? "approved" : "pending");
}

export const reviewStatusLabels: Record<ReviewStatus, string> = {
  pending: "در انتظار بررسی",
  approved: "تأیید شده",
  rejected: "رد شده",
};

export const approvedProductReviews = { verified: true, status: { $in: ["approved", null] } };
export const pendingProductReviews = {
  $or: [{ status: "pending" }, { status: null, verified: { $ne: true } }],
};

export const deliveryCriteria = {
  speed: "سرعت دریافت و تحویل",
  behavior: "برخورد و رفتار پیک",
  condition: "سلامت کالا یا کنسول",
  punctuality: "رعایت زمان هماهنگ‌شده",
} as const;
export type DeliveryCriterion = keyof typeof deliveryCriteria;
export type DeliveryRatings = Partial<Record<DeliveryCriterion, number>>;
export type DeliverySource = "order" | "appointment";
export type DeliveryKind = "product" | "game_install" | "repair" | "other";
export const deliveryKinds: Record<DeliveryKind, string> = {
  product: "خرید محصول", game_install: "نصب بازی", repair: "تعمیرات", other: "سایر خدمات",
};

export type CustomerDeliveryReview = ReviewState & { rating: number; criteria: DeliveryRatings; text: string };
export type DeliveryReviewSlot = { review: CustomerDeliveryReview | null };

export type CustomerServiceReview = { status: ReviewStatus; rating: number; quality: number; courierRating?: number; text: string; rejectionReason?: string };

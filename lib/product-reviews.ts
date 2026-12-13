import { reviewStatus, type ReviewState } from "./review-status.ts";

export const reviewableOrderStatuses = ["delivered", "completed"];

export function isReviewableOrder(paymentStatus: string, status: string) {
  return paymentStatus === "paid" && reviewableOrderStatuses.includes(status);
}

export function publishedReviewRating(reviews: readonly (ReviewState & { rating: number })[] = []) {
  const ratings = reviews.filter((review) => reviewStatus(review) === "approved" &&
    Number.isInteger(review.rating) && review.rating >= 1 && review.rating <= 5);
  return ratings.length ? {
    ratingValue: ratings.reduce((sum, review) => sum + review.rating, 0) / ratings.length,
    reviewCount: ratings.length,
  } : null;
}

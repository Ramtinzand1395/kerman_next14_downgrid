export const reviewableOrderStatuses = ["delivered", "completed"];

export function isReviewableOrder(paymentStatus: string, status: string) {
  return paymentStatus === "paid" && reviewableOrderStatuses.includes(status);
}

export function publishedReviewRating(reviews: readonly { rating: number; verified?: boolean }[] = []) {
  const ratings = reviews.filter(({ rating, verified }) => verified && Number.isInteger(rating) && rating >= 1 && rating <= 5);
  return ratings.length ? {
    ratingValue: ratings.reduce((sum, review) => sum + review.rating, 0) / ratings.length,
    reviewCount: ratings.length,
  } : null;
}

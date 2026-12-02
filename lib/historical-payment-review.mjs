const idPattern = /^[0-9a-f]{24}$/;

export function parseHistoricalPaymentReview(value) {
  if (!value) return null;
  let review;
  try { review = JSON.parse(value); } catch { throw new Error("Invalid historical payment review scope"); }
  const validIds = (ids) => Array.isArray(ids) && ids.length <= 1000 && new Set(ids).size === ids.length
    && ids.every((id) => typeof id === "string" && idPattern.test(id));
  if (!review || Object.keys(review).length !== 2 || !validIds(review.tempPaymentIds)
    || !validIds(review.walletChargeIds) || review.tempPaymentIds.length + review.walletChargeIds.length === 0) {
    throw new Error("Invalid historical payment review scope");
  }
  return review;
}

export function historicalPaymentReview() {
  return parseHistoricalPaymentReview(process.env.HISTORICAL_PAYMENT_REVIEW);
}

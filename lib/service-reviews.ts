import dbConnect from "@/lib/mongodb";
import ServiceReview from "@/model/ServiceReview";

export function customerServiceReviews(user: string, appointmentIds: string[]) {
  return ServiceReview.find({ user, appointment: { $in: appointmentIds } })
    .select("appointment rating quality courierRating text status rejectionReason -_id").lean();
}

export async function publishedServiceReviews() {
  await dbConnect();
  return ServiceReview.find({ status: "approved" })
    .select("kind rating quality text").sort({ createdAt: -1 }).limit(12).lean();
}

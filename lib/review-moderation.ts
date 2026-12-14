import { revalidatePath } from "next/cache";
import ServiceReview from "@/model/ServiceReview";
import Comment from "@/model/Comment";
import DeliveryReview from "@/model/DeliveryReview";
import Notification from "@/model/Notification";
import Product from "@/model/Product";
import { notifyUser } from "@/lib/notifications/service";
import { reviewStatus, type ReviewKind, type ReviewState, type ReviewStatus } from "@/lib/review-status";

type Revision = ReviewState & { updatedAt?: Date; firstApprovedAt?: Date };

export async function moderateReview(kind: ReviewKind, id: string, admin: string, status: ReviewStatus, reason?: string, revision?: string) {
  const current: Revision | null = kind === "product"
    ? await Comment.findById(id).select("updatedAt status verified +firstApprovedAt").lean()
    : kind === "delivery"
      ? await DeliveryReview.findById(id).select("updatedAt status").lean()
      : await ServiceReview.findById(id).select("updatedAt status").lean();
  if (!current) return "missing";
  if (revision && current.updatedAt?.toISOString() !== revision) return "conflict";
  const previous = reviewStatus(current);
  if (previous === status) return "unchanged";

  const now = new Date(Math.max(Date.now(), (current.updatedAt?.getTime() ?? 0) + 1));
  const filter = { _id: id, updatedAt: current.updatedAt ?? null, status: current.status ?? null };
  const update = {
    $set: { status, reviewedBy: admin, reviewedAt: now, updatedAt: now,
      ...(status === "rejected" && reason ? { rejectionReason: reason } : {}) },
    ...(status !== "rejected" || !reason ? { $unset: { rejectionReason: "" } } : {}),
  };
  if (kind === "delivery") {
    const result = await DeliveryReview.updateOne(filter, update, { runValidators: true, timestamps: false });
    return result.matchedCount ? "updated" : "conflict";
  }

  if (kind === "service") {
    const result = await ServiceReview.updateOne(filter, update, { runValidators: true, timestamps: false });
    if (!result.matchedCount) return "conflict";
    revalidatePath("/services");
    return "updated";
  }

  const firstApproval = status === "approved" && !current.firstApprovedAt && previous !== "approved";
  const result = await Comment.findOneAndUpdate(filter, {
    ...update, $set: { ...update.$set, verified: status === "approved",
      ...(firstApproval || (previous === "approved" && !current.firstApprovedAt)
        ? { firstApprovedAt: previous === "approved" ? current.updatedAt ?? now : now } : {}) },
  }, { returnDocument: "after", runValidators: true, timestamps: false }).lean();
  if (!result) return "conflict";

  const product = result.product ? await Product.findById(result.product).select("slug").lean() : null;
  if (product?.slug) {
    revalidatePath(`/product/${product.slug}`);
    revalidatePath(`/api/products/${product.slug}`);
  }
  revalidatePath("/");
  revalidatePath("/products");
  await Promise.allSettled([
    status !== "pending" && Notification.updateMany({
      $or: [{ entityType: "Comment", entityId: result._id }, { "target.kind": "Comment", "target.item": result._id }],
    }, { $set: { handlingStatus: "handled", handledAt: now, handledBy: admin } }),
    firstApproval && result.user && import("@/lib/loyalty/purchase.hooks").then(({ onApprovedReview }) =>
      onApprovedReview(String(result.user), String(result._id))),
    status === "approved" && result.user && notifyUser({
      userId: result.user, title: "نظر شما تأیید شد", message: "نظر شما بررسی و در صفحه محصول منتشر شد.",
      type: "COMMENT_APPROVED", category: "support", entityType: "Comment", entityId: result._id,
      link: product?.slug ? `/product/${product.slug}` : "/my-profile", senderType: "admin", senderId: admin,
      eventKey: `COMMENT_APPROVED:${result._id}:${now.toISOString()}`,
    }),
  ]);
  return "updated";
}

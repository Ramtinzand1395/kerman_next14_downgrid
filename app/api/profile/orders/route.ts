import { newestOrderActivityFirst, orderActivitySort } from "@/lib/order-activity";
import { deliveryReviewSlots } from "@/lib/delivery-reviews";
import type { ReviewState } from "@/lib/review-status";
import dbConnect from "@/lib/mongodb";
import Order from "@/model/Order";
import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { authOptions } from "../../auth/[...nextauth]/options";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const runtime = "nodejs";
export const fetchCache = "force-no-store";
import TempPayment from "@/model/TempPayment";
import "@/model/Address";
import "@/model/Product";
import { ensurePaidOrderIdentifiers } from "@/lib/orderIdentifiers";
import { toOrderDto } from "@/lib/orderDto";
import { isReviewableOrder } from "@/lib/product-reviews";
import Product from "@/model/Product";
import Comment from "@/model/Comment";

export async function GET() {
  await dbConnect();
  const session = await getServerSession(authOptions);

  if (!session?.user) {
    return NextResponse.json(
      { error: "کاربر وارد نشده" },
      {
        status: 401,
        headers: {
          "Cache-Control": "private, no-store, max-age=0",
          Vary: "Cookie",
        },
      },
    );
  }

  const orders = await Order.find({ user: session.user.id })
    .populate({ path: "items.product", select: "title mainImage sku" })
    .populate({
      path: "address",
      select: "province city address plaque unit postalCode",
    })
    .sort(orderActivitySort)
    .lean();

  await Promise.all(
    orders
      .filter(
        (order: any) =>
          order.paymentStatus === "paid" &&
          (!order.invoiceNumber || !order.trackingCode),
      )
      .map((order: any) => ensurePaidOrderIdentifiers(order._id)),
  );

  const refreshedOrders = orders.some(
    (order: any) =>
      order.paymentStatus === "paid" &&
      (!order.invoiceNumber || !order.trackingCode),
  )
    ? await Order.find({ user: session.user.id })
        .populate({ path: "items.product", select: "title mainImage sku" })
        .populate({
          path: "address",
          select: "province city address plaque unit postalCode",
        })
        .sort(orderActivitySort)
        .lean()
    : orders;

  // return NextResponse.json(orders);
  const unpaidTempOrders = await TempPayment.find({
    userId: session.user.id,
    appointment: null,
    status: { $in: ["initiated", "paid_pending", "refund_required"] },
  })
    .populate({ path: "items.product", select: "title mainImage sku" })
    .populate({
      path: "address",
      select: "province city address plaque unit postalCode",
    })
    .lean()
    .sort(orderActivitySort);
  const mappedTempOrders = unpaidTempOrders.map((payment: any) =>
    toOrderDto(payment, "payment_attempt"),
  );

  const mappedOrders = refreshedOrders.map((order: any) =>
    toOrderDto(order, "order"),
  );

  const eligible = mappedOrders.filter((order) => isReviewableOrder(order.payment.status, order.status));
  const productIds = [...new Set(eligible.flatMap((order) => order.items.map((item) => item.productId))
    .filter((id) => /^[a-f0-9]{24}$/i.test(id)))];
  const [products, comments] = productIds.length ? await Promise.all([
    Product.find({ _id: { $in: productIds }, status: "published", deletedAt: null }).select("_id").lean(),
    Comment.find({ user: session.user.id, product: { $in: productIds } })
      .select("product text rating verified status +rejectionReason").sort({ verified: -1, createdAt: -1 }).lean(),
  ]) : [[], []];
  const published = new Set(products.map((product) => String(product._id)));
  const reviews = new Map<string, ReviewState & { _id: string; text: string; rating: number }>();
  for (const comment of comments) {
    const id = String(comment.product);
    if (!reviews.has(id)) reviews.set(id, {
      _id: String(comment._id), text: comment.text, rating: comment.rating, verified: comment.verified,
      status: comment.status, rejectionReason: comment.rejectionReason,
    });
  }
  const deliverySlots = await deliveryReviewSlots("order", session.user.id,
    mappedOrders.filter(({ status, shipping }) => status === "delivered" && shipping.method === "kerman_local").map(({ id }) => id));
  const mergedOrders = [...mappedOrders.map((order) => ({
    ...order,
    deliveryReview: deliverySlots.get(order.id),
    reviewProducts: isReviewableOrder(order.payment.status, order.status)
      ? [...new Set(order.items.map((item) => item.productId))].filter((id) => published.has(id))
        .map((id) => ({ id, review: reviews.get(id) ?? null }))
      : [],
  })), ...mappedTempOrders].sort(newestOrderActivityFirst);

  return NextResponse.json(mergedOrders, {
    headers: {
      "Cache-Control": "private, no-store, max-age=0",
      Vary: "Cookie",
    },
  });
}

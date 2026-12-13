import { approvedProductReviews } from "@/lib/review-status";
import { NextResponse } from "next/server";
import dbConnect from "@/lib/mongodb";
import { toPublicInventory } from "@/lib/product-inventory";
import Product from "@/model/Product";
import Order from "@/model/Order";
import { reviewableOrderStatuses } from "@/lib/product-reviews";
import "@/model/Category";
import "@/model/Tag";
import "@/model/Comment";
import "@/model/User";

export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  context: { params: { slug: string } }
) {
  const { slug } = context.params;
  if (!slug) {
    return NextResponse.json({ error: "Slug موجود نیست" }, { status: 400 });
  }

  try {
    await dbConnect(); // اتصال به MongoDB
    const product = await Product.findOne({
      slug,
      status: "published",
      deletedAt: null,
    })
      .populate("category")
      .populate("tags")
      .populate({
        path: "comments",
        match: approvedProductReviews,
        model: "Comment",
        populate: { path: "user", model: "User", select: "username" },
      })
      .select("-purchasePrices -purchasePricesUpdatedAt")
      .lean();
    if (!product) {
      return NextResponse.json({ error: "محصول پیدا نشد" }, { status: 404 });
    }

    const reviewers = product.comments.flatMap((comment: { user?: { _id?: unknown } }) =>
      comment.user?._id ? [String(comment.user._id)] : []);
    const buyers = new Set(reviewers.length ? (await Order.distinct("user", {
      user: { $in: reviewers }, "items.product": product._id,
      paymentStatus: "paid", status: { $in: reviewableOrderStatuses },
    })).map(String) : []);
    return NextResponse.json(toPublicInventory({
      ...product,
      comments: product.comments.map((comment: { user?: { _id?: unknown } }) => ({
        ...comment, verifiedBuyer: buyers.has(String(comment.user?._id)),
      })),
    }));
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: "خطای داخلی" }, { status: 500 });
  }
}

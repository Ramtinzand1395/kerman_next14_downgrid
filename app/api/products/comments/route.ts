import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions } from "../../auth/[...nextauth]/options";
import { accountMutationIsSameOrigin } from "@/lib/account-email";
import dbConnect from "@/lib/mongodb";
import { notifyAdmins } from "@/lib/notifications/service";
import { reviewableOrderStatuses } from "@/lib/product-reviews";
import Comment from "@/model/Comment";
import Order from "@/model/Order";
import Product from "@/model/Product";
import User from "@/model/User";

const objectId = z.string().regex(/^[a-f0-9]{24}$/i).transform((id) => id.toLowerCase());
const reviewInput = z.object({
  productId: objectId,
  orderId: objectId.optional(),
  text: z.string().trim().min(1).max(4000),
  rating: z.number().int().min(1).max(5),
}).strict();

export async function POST(req: Request) {
  if (!accountMutationIsSameOrigin(req)) {
    return NextResponse.json({ error: "درخواست نامعتبر است." }, { status: 403 });
  }
  try {
    const session = await getServerSession(authOptions);
    const user = session?.user?.id;
    if (!user) return NextResponse.json({ error: "ابتدا وارد حساب شوید." }, { status: 401 });

    const input = reviewInput.safeParse(await req.json().catch(() => null));
    if (!input.success) {
      return NextResponse.json({ error: "متن دیدگاه و امتیاز ۱ تا ۵ را وارد کنید." }, { status: 400 });
    }
    const { productId, orderId, text, rating } = input.data;
    await dbConnect();
    const [product, purchase] = await Promise.all([
      Product.exists({ _id: productId, status: "published", deletedAt: null }),
      Order.exists({
        ...(orderId ? { _id: orderId } : {}),
        user, paymentStatus: "paid", status: { $in: reviewableOrderStatuses }, "items.product": productId,
      }),
    ]);
    if (!purchase) {
      return NextResponse.json({ error: "این محصول در سفارش تحویل‌شدهٔ شما یافت نشد." }, { status: 403 });
    }
    if (!product) {
      return NextResponse.json({ error: "محصول موردنظر وجود ندارد." }, { status: 404 });
    }

    const existing = await Comment.findOne({ user, product: productId }).sort({ verified: -1, createdAt: -1 });
    const submissionId = createHash("sha256").update(`product-review:${user}:${productId}`).digest("hex").slice(0, 24);
    const id = existing?._id ?? submissionId;
    let inserted = false;
    if (!existing) {
      try {
        const now = new Date();
        const result = await Comment.updateOne({ _id: id }, {
          $setOnInsert: { text, rating, user, product: productId, order: purchase._id, verified: false, createdAt: now, updatedAt: now },
        }, { upsert: true, timestamps: false, setDefaultsOnInsert: true });
        inserted = result.upsertedCount === 1;
      } catch (error) {
        if ((error as { code?: number }).code !== 11000) throw error;
      }
    }
    await Promise.all([
      Product.updateOne({ _id: productId }, { $addToSet: { comments: id } }),
      User.updateOne({ _id: user }, { $addToSet: { comments: id } }),
    ]);
    const comment = await Comment.findById(id).select("text rating verified").lean();
    if (String(id) === submissionId) {
      await notifyAdmins({
        title: "کامنت جدید", message: "یک نظر جدید ثبت شد", type: "COMMENT_CREATED",
        category: "support", entityType: "Comment", entityId: id,
        link: "/dashboard/notifications", eventKey: `COMMENT_CREATED:${id}`,
      }).catch((error) => console.error("[notifications] comment event failed:", error));
    }
    if (!inserted) {
      return NextResponse.json({ error: "دیدگاه شما برای این محصول قبلاً ثبت شده است.", comment }, { status: 409 });
    }
    return NextResponse.json({ message: "دیدگاه شما ثبت شد و پس از بررسی نمایش داده می‌شود.", comment }, { status: 201 });
  } catch (error) {
    console.error("[product-review]", error instanceof Error ? error.name : "unknown");
    return NextResponse.json({ error: "دیدگاه ثبت نشد؛ دوباره تلاش کنید." }, { status: 500 });
  }
}

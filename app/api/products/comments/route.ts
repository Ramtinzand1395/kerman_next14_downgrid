import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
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
          $setOnInsert: { text, rating, user, product: productId, order: purchase._id, status: "pending", verified: false, createdAt: now, updatedAt: now },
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
    const comment = await Comment.findById(id).select("text rating status verified +rejectionReason").lean();
    if (String(id) === submissionId) {
      await notifyAdmins({
        title: "کامنت جدید", message: "یک نظر جدید ثبت شد", type: "COMMENT_CREATED",
        category: "support", entityType: "Comment", entityId: id,
        link: "/dashboard/reviews", eventKey: `COMMENT_CREATED:${id}`,
      }).catch((error) => console.error("[notifications] comment event failed:", error));
    }
    if (!inserted) {
      return NextResponse.json({ error: "دیدگاه شما برای این محصول قبلاً ثبت شده است.", comment }, { status: 409 });
    }
    return NextResponse.json({ message: "نظر شما ثبت شد و پس از تأیید مدیریت منتشر خواهد شد.", comment }, { status: 201 });
  } catch (error) {
    console.error("[product-review]", error instanceof Error ? error.name : "unknown");
    return NextResponse.json({ error: "دیدگاه ثبت نشد؛ دوباره تلاش کنید." }, { status: 500 });
  }
}

const editInput = reviewInput.pick({ rating: true, text: true }).extend({ id: objectId });

export async function PATCH(req: Request) {
  if (!accountMutationIsSameOrigin(req)) return NextResponse.json({ error: "درخواست نامعتبر است." }, { status: 403 });
  const user = (await getServerSession(authOptions))?.user?.id;
  if (!user) return NextResponse.json({ error: "ابتدا وارد حساب شوید." }, { status: 401 });
  const parsed = editInput.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "متن دیدگاه و امتیاز ۱ تا ۵ را وارد کنید." }, { status: 400 });
  await dbConnect();
  const { id, rating, text } = parsed.data;
  const existing = await Comment.findOne({ _id: id, user }).select("status verified product +firstApprovedAt updatedAt").lean();
  if (!existing) return NextResponse.json({ error: "نظر پیدا نشد." }, { status: 404 });
  const now = new Date(Math.max(Date.now(), (existing.updatedAt?.getTime() ?? 0) + 1));
  const comment = await Comment.findOneAndUpdate({ _id: id, user, updatedAt: existing.updatedAt ?? null, status: existing.status ?? null, verified: existing.verified ?? null }, {
    $set: { rating, text, status: "pending", verified: false, updatedAt: now,
      ...(existing.verified && !existing.firstApprovedAt ? { firstApprovedAt: existing.updatedAt ?? now } : {}) },
    $unset: { rejectionReason: "", reviewedBy: "", reviewedAt: "" },
  }, { returnDocument: "after", timestamps: false }).select("text rating status verified").lean();
  if (!comment) return NextResponse.json({ error: "نظر تغییر کرده است. صفحه را تازه‌سازی کنید." }, { status: 409 });
  if (existing.verified && existing.product) {
    const product = await Product.findById(existing.product).select("slug").lean();
    if (product?.slug) {
      revalidatePath(`/product/${product.slug}`);
      revalidatePath(`/api/products/${product.slug}`);
    }
    revalidatePath("/");
    revalidatePath("/products");
  }
  await notifyAdmins({
    title: "ویرایش نظر محصول", message: "نظر ویرایش‌شده در انتظار بررسی است.", type: "COMMENT_CREATED",
    category: "support", entityType: "Comment", entityId: id,
    link: "/dashboard/reviews", eventKey: `COMMENT_EDITED:${id}:${now.toISOString()}`,
  }).catch((error) => console.error("[notifications] comment edit event failed:", error));
  return NextResponse.json({ message: "نظر شما ثبت شد و پس از تأیید مدیریت منتشر خواهد شد.", comment });
}

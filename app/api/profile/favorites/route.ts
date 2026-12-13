import { approvedProductReviews } from "@/lib/review-status";
import { toPublicInventory } from "@/lib/product-inventory";
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "../../auth/[...nextauth]/options";
import dbConnect from "@/lib/mongodb";
import Favorite from "@/model/Favorite";
import User from "@/model/User";
import mongoose from "mongoose";
import Product from "@/model/Product";
import "@/model/Comment";

export async function GET(_req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user) {
      return NextResponse.json({ error: "کاربر وارد نشده" }, { status: 401 });
    }
    await dbConnect();

    const favorites = await Favorite.find({ userId: session.user.id })
      .populate({
        path: "productId",
        select:
          "title slug price discountPrice mainImage mainImageAlt shortDesc sku brand stock isDigital isOnlineGame productType variants comments",
        populate: {
          path: "comments",
          match: approvedProductReviews,
          // اسم فیلدها رو مطابق Comment schema خودت تنظیم کن
          select: "text rating user createdAt",
        },
      })
      .sort({ createdAt: -1 })
      .lean();
    return NextResponse.json(favorites.map(({ productId, ...favorite }: any) => ({
      ...favorite,
      productId: productId ? toPublicInventory(productId) : null,
    })));
  } catch (err) {
    console.error("GET /api/favorites error:", err);
    return NextResponse.json(
      { error: "علاقه‌مندی‌ها دریافت نشدند؛ دوباره تلاش کنید." },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "کاربر وارد نشده" }, { status: 401 });
    }

    const { productId } = await req.json();
    if (!productId) {
      return NextResponse.json(
        { error: "productId الزامی است" },
        { status: 400 },
      );
    }
    if (!mongoose.Types.ObjectId.isValid(String(productId))) {
      return NextResponse.json(
        { error: "productId نامعتبر است" },
        { status: 400 },
      );
    }

    await dbConnect();

    if (!(await Product.exists({ _id: productId, status: "published" }))) {
      return NextResponse.json(
        { error: "محصول موردنظر وجود ندارد" },
        { status: 404 },
      );
    }

    const favorite = await Favorite.create({
      userId: session.user.id,
      productId,
    });
    await User.findByIdAndUpdate(session.user.id, {
      $addToSet: { favorites: favorite._id },
    });
    return NextResponse.json(favorite, { status: 201 });
  } catch (err: any) {
    // جلوگیری از ثبت تکراری
    if (err.code === 11000) {
      return NextResponse.json(
        { error: "این محصول قبلاً به علاقه‌مندی‌ها اضافه شده" },
        { status: 409 },
      );
    }

    console.error("POST /api/favorites error:", err);
    return NextResponse.json(
      { error: "محصول به علاقه‌مندی‌ها اضافه نشد؛ دوباره تلاش کنید." },
      { status: 500 },
    );
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "کاربر وارد نشده" }, { status: 401 });
    }

    const body = await req.json();
    const productId = body.productId;

    if (!productId) {
      return NextResponse.json(
        { error: "productId الزامی است" },
        { status: 400 },
      );
    }
    if (!mongoose.Types.ObjectId.isValid(String(productId))) {
      return NextResponse.json(
        { error: "productId نامعتبر است" },

        { status: 400 },
      );
    }

    await dbConnect();

    // const fav = await Favorite.deleteOne({
    const deletedFavorite = await Favorite.findOneAndDelete({
      userId: session.user.id,
      productId,
    });

    if (!deletedFavorite) {
      return NextResponse.json({ error: "یافت نشد" }, { status: 404 });
    }

    await User.findByIdAndUpdate(session.user.id, {
      // $pull: { favorites: fav },
      $pull: { favorites: deletedFavorite._id },
    });

    return NextResponse.json({ message: "محصول از علاقه‌مندی‌ها حذف شد." });
  } catch (err) {
    console.error("DELETE /api/favorites error:", err);
    return NextResponse.json(
      { error: "محصول از علاقه‌مندی‌ها حذف نشد؛ دوباره تلاش کنید." },
      { status: 500 },
    );
  }
}

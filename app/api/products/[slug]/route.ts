import { NextRequest, NextResponse } from "next/server";
import dbConnect from "@/lib/mongodb";
import { toPublicInventory } from "@/lib/product-inventory";
import Product from "@/model/Product";
import "@/model/Category";
import "@/model/Tag";
import "@/model/Comment";
import "@/model/User";

export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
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
        match: { verified: true },
        model: "Comment",
        populate: { path: "user", model: "User" },
      })
      .select("-purchasePrices -purchasePricesUpdatedAt")
      .lean();
    if (!product) {
      return NextResponse.json({ error: "محصول پیدا نشد" }, { status: 404 });
    }

    return NextResponse.json(toPublicInventory(product));
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: "خطای داخلی" }, { status: 500 });
  }
}

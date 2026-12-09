import dbConnect from "@/lib/mongodb";
import Product from "@/model/Product";
import { NextResponse } from "next/server";
import { getOnlineStock, getProductOnlineStock, type Stock } from "@/lib/product-inventory";

type Variant = Stock & { _id: unknown; isActive?: boolean };

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const ids = body?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every(id => typeof id === "string" && /^[a-f0-9]{24}$/i.test(id))) {
    return NextResponse.json({ digitalOnly: false }, { status: 400 });
  }
  await dbConnect();
  const products = await Product.find({ _id: { $in: ids }, status: "published", deletedAt: null })
    .select("stock onlineStock isDigital isOnlineGame productType variants._id variants.stock variants.onlineStock variants.isActive")
    .lean();
  return NextResponse.json({
    digitalOnly: products.length === new Set(ids).size && products.every(product => product.isDigital),
    availability: products.map(product => ({
      productId: String(product._id),
      stock: getProductOnlineStock(product),
      variants: product.productType === "multi"
        ? (product.variants as Variant[]).filter(variant => variant.isActive !== false).map(variant => ({
            variantId: String(variant._id), stock: getOnlineStock(product, variant),
          }))
        : null,
    })),
  });
}

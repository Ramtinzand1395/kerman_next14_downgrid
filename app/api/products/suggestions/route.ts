import { NextResponse } from "next/server";
import dbConnect from "@/lib/mongodb";
import { descendantIds, publicCategoryRows } from "@/lib/catalog/category-seo";
import { buildSearchPattern } from "@/lib/catalog/product-search";
import Category from "@/model/Category";
import Product from "@/model/Product";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const query = (searchParams.get("q") || "").replace(/[\0\u200c]/g, " ").trim().slice(0, 80).trimEnd();
  if (query.length < 2) return NextResponse.json([]);

  const search = buildSearchPattern(query);
  const filter: Record<string, unknown> = {
    status: "published",
    deletedAt: null,
    title: { $type: "string" },
    $or: [{ title: search }, { brand: search }],
  };

  try {
    await dbConnect();
    const category = searchParams.get("category");
    if (category) {
      const categories = await Category.find().select("slug name parent").lean();
      const tree = publicCategoryRows(categories.map(item => ({
        _id: String(item._id),
        slug: item.slug,
        name: item.name,
        parent: item.parent ? String(item.parent) : null,
      })));
      const root = tree.find(item => item.slug === category);
      if (!root) return NextResponse.json([]);
      filter.category = { $in: descendantIds(String(root._id), tree) };
    }

    const products = await Product.find(filter)
      .select("title -_id")
      .sort({ title: 1, _id: 1 })
      .limit(12)
      .maxTimeMS(1500)
      .lean();
    return NextResponse.json([...new Set(products.map(product => product.title))].slice(0, 6), {
      headers: { "Cache-Control": "public, max-age=60" },
    });
  } catch {
    return NextResponse.json([], { status: 503 });
  }
}

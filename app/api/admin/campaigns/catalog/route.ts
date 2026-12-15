import { z } from "zod";
import { fail, ok } from "@/lib/loyalty/api";
import { withCampaignAdmin } from "@/lib/campaigns/admin";
import Product from "@/model/Product";
import { getCategoryCatalog } from "@/lib/catalog/category-data";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return withCampaignAdmin(null, async () => {
    const query = z.string().trim().max(100).safeParse(new URL(request.url).searchParams.get("q") ?? "");
    if (!query.success) return fail("عبارت جست‌وجو طولانی است", 400);
    const escaped = query.data.replace(/[.*+?^\$\{\}()|[\]\\]/g, "\\$&");
    const [items, rows] = await Promise.all([
      Product.find(escaped ? { status: "published", deletedAt: null, title: { $regex: escaped, $options: "i" } } : { status: "published", deletedAt: null })
        .select("title slug").sort({ updatedAt: -1 }).limit(24).lean(),
      getCategoryCatalog(),
    ]);
    return ok({
      products: items.map((item) => ({ id: String(item._id), title: item.title })),
      categories: rows.map(({ slug, name }) => ({ slug, title: name })),
    });
  });
}

import { approvedProductReviews } from "@/lib/review-status";
import { onlineStockExpression, toPublicInventory } from "@/lib/product-inventory";
import { cache } from "react";
import mongoose from "mongoose";
import dbConnect from "@/lib/mongodb";
import { isConsoleGeneration } from "@/lib/used-console";
import Category from "@/model/Category";
import Product from "@/model/Product";
import Tag from "@/model/Tag";
import "@/model/Comment";
import {
  buildCategoryEntries,
  publicCategoryRows,
  descendantIds,
  type CategoryRow,
  type CatalogQuery,
} from "./category-seo";
import type { Product as ProductType, ProductTagFacet } from "@/types";

export const getCategoryCatalog = cache(async () => {
  await dbConnect();
  const [raw, counts] = await Promise.all([
    Category.find().sort({ name: 1 }).lean().exec(),
    Product.aggregate([
      { $match: { status: "published", deletedAt: null } },
      { $group: { _id: "$category", count: { $sum: 1 } } },
    ]),
  ]);
  const rows: CategoryRow[] = raw.map((row) => ({
    ...JSON.parse(JSON.stringify(row)),
    _id: String(row._id),
    parent: row.parent ? String(row.parent) : null,
  }));
  return buildCategoryEntries(publicCategoryRows(rows), counts);
});

export const PAGE_SIZE = 12;
const escapeRegex = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Derived from active variants, matching the product cards; the parent price/stock
// does not represent the selectable prices or inventory of a multi-product.
export function listingStages() {
  return [
    {
      $set: {
        _activeVariants: {
          $filter: {
            input: { $ifNull: ["$variants", []] },
            as: "variant",
            cond: { $ne: ["$$variant.isActive", false] },
          },
        },
      },
    },
    {
      $set: {
        _listingPrice: {
          $cond: [
            { $eq: ["$productType", "multi"] },
            {
              $min: {
                $map: {
                  input: "$_activeVariants",
                  as: "variant",
                  in: {
                    $ifNull: ["$$variant.discountPrice", "$$variant.price"],
                  },
                },
              },
            },
            { $ifNull: ["$discountPrice", "$price"] },
          ],
        },
        _listingStock: {
          $cond: [
            { $eq: ["$productType", "multi"] },
            { $sum: { $map: { input: "$_activeVariants", as: "variant", in: onlineStockExpression("$$variant.") } } },
            onlineStockExpression(),
          ],
        },
      },
    },
  ];
}

function categoryProductsFilter(
  categoryId: string | string[],
  rows: CategoryRow[],
  used?: boolean,
  exactCategories?: boolean,
) {
  const filter: Record<string, unknown> = {
    status: "published",
    deletedAt: null,
    category: {
      // Support multiple category trees for the PS2–PS5 used-console hub,
      // even when the categories are not children of a "consoles" parent.
      $in: [...new Set(
        (Array.isArray(categoryId) ? categoryId : [categoryId])
          .flatMap((id) => exactCategories ? [id] : descendantIds(id, rows)),
      )].map((id) => new mongoose.Types.ObjectId(id)),
    },
  };
  if (used) filter.condition = "used";
  if (used && exactCategories) {
    filter.productType = "single";
    filter.isDigital = { $ne: true };
    filter.isOnlineGame = { $ne: true };
  }
  return filter;
}

export function getUsedConsoleGenerations<T extends CategoryRow>(rows: T[]) {
  return rows.filter((row) => isConsoleGeneration(row.slug));
}

export async function hasUsedConsoleProducts(rows: CategoryRow[]) {
  const categoryIds = getUsedConsoleGenerations(rows).map((row) => row._id);
  if (!categoryIds.length) return false;
  return Boolean(await Product.exists(categoryProductsFilter(categoryIds, rows, true, true)));
}

export async function getCategoryProducts(
  categoryId: string | string[],
  rows: CategoryRow[],
  query: CatalogQuery,
  priceRange: { min?: number; max?: number } = {},
  options: { exactCategories?: boolean } = {},
) {
  await dbConnect();
  const filter = categoryProductsFilter(categoryId, rows, query.used, options.exactCategories);
  if (query.q)
    filter.$or = ["title", "brand"].map((key) => ({
      [key]: { $regex: escapeRegex(query.q), $options: "i" },
    }));
  const [tags, selectedTag] = await Promise.all([
    Product.aggregate([
      { $match: filter },
      { $unwind: "$tags" },
      { $group: { _id: "$tags", count: { $sum: 1 } } },
      {
        $lookup: {
          from: Tag.collection.name,
          localField: "_id",
          foreignField: "_id",
          as: "tag",
        },
      },
      { $unwind: "$tag" },
      {
        $project: {
          _id: "$tag._id",
          name: "$tag.name",
          slug: "$tag.slug",
          count: 1,
        },
      },
      { $sort: { count: -1, name: 1 } },
    ]),
    query.tag
      ? Tag.findOne({ slug: query.tag }).select("_id").lean()
      : Promise.resolve(null),
  ]);
  if (query.tag && !selectedTag)
    return {
      products: [] as ProductType[],
      tags: JSON.parse(JSON.stringify(tags)) as ProductTagFacet[],
      total: 0,
    };
  if (selectedTag) filter.tags = selectedTag._id;
  const sort: Record<string, 1 | -1> =
    query.sort === "lowPrice"
      ? { _listingPrice: 1, _id: -1 }
      : query.sort === "highPrice"
        ? { _listingPrice: -1, _id: -1 }
        : { createdAt: -1, _id: -1 };
  const [result] = await Product.aggregate([
    { $match: filter },
    ...listingStages(),
    ...(priceRange.min !== undefined || priceRange.max !== undefined ? [{ $match: { _listingPrice: {
      ...(priceRange.min !== undefined ? { $gte: priceRange.min } : {}),
      ...(priceRange.max !== undefined ? { $lte: priceRange.max } : {}),
    } } }] : []),
    ...(query.inStock ? [{ $match: { _listingStock: { $gt: 0 } } }] : []),
    {
      $facet: {
        count: [{ $count: "total" }],
        products: [
          { $sort: query.used ? { _listingStock: -1 as const, ...sort } : sort },
          { $skip: (query.page - 1) * PAGE_SIZE },
          { $limit: PAGE_SIZE },
          { $unset: ["_activeVariants", "_listingPrice", "_listingStock", "purchasePrices", "purchasePricesUpdatedAt"] },
        ],
      },
    },
  ]);
  await Product.populate(result.products, [
    { path: "comments", match: approvedProductReviews },
    { path: "category" },
    { path: "tags" },
  ]);
  return JSON.parse(
    JSON.stringify({
      products: result.products.map(toPublicInventory),
      tags,
      total: result.count[0]?.total || 0,
    }),
  ) as { products: ProductType[]; tags: ProductTagFacet[]; total: number };
}

import { parseArgs } from "node:util";
import { MongoClient } from "mongodb";
import { bagCategories } from "../lib/catalog/bag-categories.ts";

const { values } = parseArgs({ options: { db: { type: "string" }, apply: { type: "boolean" } } });
if (!values.db || !process.env.CATEGORY_MIGRATION_URI) throw new Error("Provide --db and CATEGORY_MIGRATION_URI.");
const client = new MongoClient(process.env.CATEGORY_MIGRATION_URI);
try {
  const categories = client.db(values.db).collection("categories");
  const existing = await categories.find({ $or: [
    { slug: { $in: bagCategories.map(row => row.slug) } },
    { name: { $in: bagCategories.map(row => row.name) } },
  ] }).toArray();
  const bySlug = new Map(existing.map(row => [row.slug, row]));
  for (const { name, slug, parent } of bagCategories) {
    const row = bySlug.get(slug);
    if (existing.some(item => item.name === name && item.slug !== slug)
      || (row && (row.name !== name || (parent && !bySlug.has(parent))
        || String(row.parent ?? "") !== String(bySlug.get(parent)?._id ?? "")))) {
      throw new Error("Existing category conflicts with " + slug);
    }
  }
  if (values.apply) await categories.createIndex({ slug: 1 }, { unique: true });
  for (const { name, slug, parent } of bagCategories) {
    if (values.apply) {
      const row = await categories.findOneAndUpdate({ slug }, { $setOnInsert: {
        name, slug, parent: bySlug.get(parent)?._id ?? null,
        createdAt: new Date(), updatedAt: new Date(),
      } }, { upsert: true, returnDocument: "after" });
      bySlug.set(slug, row);
    }
    console.log(values.apply ? "Ready" : bySlug.has(slug) ? "Exists" : "Would insert", slug);
  }
} finally {
  await client.close();
}

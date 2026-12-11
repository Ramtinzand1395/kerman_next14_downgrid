import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { MongoClient } from "mongodb";
import { isRetiredGamingCategory } from "../lib/catalog/category-seo.ts";

const marker = "retire-gaming-accessories-v1";
const sameId = (left, right) => String(left ?? "") === String(right ?? "");
const retired = (category) => isRetiredGamingCategory(category.slug) || isRetiredGamingCategory(category.name);

function descendants(roots, categories) {
  const ids = new Set(roots.map((category) => String(category._id)));
  for (let changed = true; changed;) {
    changed = false;
    for (const category of categories) {
      if (ids.has(String(category.parent)) && !ids.has(String(category._id))) {
        ids.add(String(category._id));
        changed = true;
      }
    }
  }
  return ids;
}

async function makePlan(db, mapping, session) {
  const options = { session };
  const categories = await db.collection("categories").find({}, options).toArray();
  const roots = categories.filter(retired);
  const oldIds = roots.map((category) => category._id);
  const oldKeys = new Set(oldIds.map(String));
  const affected = descendants(roots, categories);
  const treeIds = categories.filter((category) => affected.has(String(category._id))).map((category) => category._id);
  const children = categories.filter((category) => oldKeys.has(String(category.parent)) && !retired(category));
  const accessories = categories.find((category) => category.slug === "accessories" && !category.parent && !retired(category));
  const categoryMoves = children.map((document) => ({ document, target: accessories }));
  if (!oldIds.length) return { roots, categoryMoves, productMoves: [], descendantProducts: [], blockers: [], coupons: [], cashback: [], campaigns: [] };
  const products = await db.collection("products").find({ category: { $in: oldIds } }, options).toArray();
  const descendantIds = treeIds.filter((id) => !oldKeys.has(String(id)));
  const descendantProducts = await db.collection("products")
    .find({ category: { $in: descendantIds } }, { ...options, projection: { slug: 1, title: 1, category: 1 } }).toArray();
  const productMoves = products.map((document) => ({
    document,
    target: categories.find((category) => category.slug === mapping[String(document._id)] && !retired(category)),
  }));
  const scopeIds = [...oldIds, ...(accessories ? [accessories._id] : []),
    ...productMoves.flatMap(({ target }) => target ? [target._id] : [])];
  const coupons = await db.collection("coupons").find({ categories: { $in: scopeIds } },
    { ...options, projection: { _id: 1 } }).toArray();
  const cashback = await db.collection("cashbackrules").find({ categories: { $in: scopeIds } },
    { ...options, projection: { _id: 1 } }).toArray();
  const campaigns = await db.collection("notificationcampaigns").find({
    "audience.categoryId": { $in: [...treeIds, ...scopeIds] },
    status: { $in: ["draft", "scheduled", "queued", "processing"] },
  }, { ...options, projection: { _id: 1, status: 1 } }).toArray();
  const blockers = [];
  if (roots.length && !accessories) blockers.push("The existing top-level accessories category was not found.");
  if (productMoves.some(({ target }) => !target)) blockers.push("Add a verified category slug for each unmapped product ID.");
  if (coupons.length || cashback.length || campaigns.length) blockers.push("Review coupon, cashback and campaign scope before changing the hierarchy.");
  return { roots, categoryMoves, productMoves, descendantProducts, blockers, coupons, cashback, campaigns };
}

function summarize(plan) {
  return {
    removedCategories: plan.roots.map(({ _id, slug, name }) => ({ id: String(_id), slug, name })),
    reparented: plan.categoryMoves.map(({ document, target }) => ({ slug: document.slug, parent: target?.slug ?? null })),
    products: plan.productMoves.map(({ document, target }) => ({
      id: String(document._id), slug: document.slug, title: document.title, target: target?.slug ?? null,
    })),
    productsInMovedCategories: plan.descendantProducts.map(({ _id, slug, title, category }) => ({
      id: String(_id), slug, title, categoryId: String(category),
    })),
    dependencies: { coupons: plan.coupons.map(({ _id }) => String(_id)), cashbackRules: plan.cashback.map(({ _id }) => String(_id)), campaigns: plan.campaigns },
    blockers: plan.blockers,
  };
}

function requireMatch(result) {
  if (result.matchedCount !== 1) throw new Error("An affected document changed. No changes were committed.");
}

export async function migrateGamingAccessories(client, db, { mode = "dry-run", mapping = {} } = {}) {
  const backups = db.collection("catalog_migration_backups");
  if (mode === "dry-run") return { mode, ...summarize(await makePlan(db, mapping)) };
  return client.withSession((session) => session.withTransaction(async () => {
    const options = { session };
    const previous = await backups.findOne({ _id: marker }, options);
    if (mode === "rollback") {
      if (previous?.status !== "applied") return { mode, changed: false };
      const entries = await backups.find({ run: previous.run, document: { $exists: true } }, options).toArray();
      for (const { document, collection, field, target } of entries) {
        const records = db.collection(collection);
        const current = await records.findOne({ _id: document._id }, options);
        if (!field) {
          if (current || await records.findOne({ slug: document.slug }, options)) {
            throw new Error("The retired category ID or slug has been reused. Rollback stopped.");
          }
          await records.insertOne(document, options);
          continue;
        }
        if (!current || !sameId(current[field], target)) {
          throw new Error("An affected product or category was moved after migration. Rollback stopped.");
        }
        requireMatch(await records.updateOne({ _id: document._id, [field]: target },
          { $set: { [field]: document[field] } }, options));
      }
      requireMatch(await backups.updateOne({ _id: marker, run: previous.run }, { $set: { status: "rolled_back" } }, options));
      return { mode, changed: true, run: previous.run };
    }
    if (mode !== "apply") throw new Error("Unknown migration mode.");
    const plan = await makePlan(db, mapping, session);
    const report = summarize(plan);
    if (previous?.status === "applied") {
      if (plan.roots.length) throw new Error("A retired category was recreated after migration. Review before running again.");
      return { mode, changed: false, ...report };
    }
    if (!plan.roots.length || plan.blockers.length) return { mode, changed: false, ...report };
    const run = randomUUID();
    await backups.replaceOne({ _id: marker }, { _id: marker, run, status: "applied", createdAt: new Date() }, { ...options, upsert: true });
    const entries = [
      ...plan.roots.map((document) => ({ collection: "categories", document })),
      ...plan.categoryMoves.map(({ document, target }) => ({ collection: "categories", document, field: "parent", target: target._id })),
      ...plan.productMoves.map(({ document, target }) => ({ collection: "products", document, field: "category", target: target._id })),
    ];
    await backups.insertMany(entries.map((entry) => ({ ...entry, run })), options);
    for (const { collection, document, field, target } of entries) {
      if (!field) continue;
      requireMatch(await db.collection(collection).updateOne({ _id: document._id, [field]: document[field] },
        { $set: { [field]: target } }, options));
    }
    const deleted = await db.collection("categories").deleteMany({ _id: { $in: plan.roots.map(({ _id }) => _id) } }, options);
    if (deleted.deletedCount !== plan.roots.length) throw new Error("Category set changed.");
    return { mode, changed: true, run, ...report };
  }));
}

async function main() {
  const { values } = parseArgs({ options: {
    database: { type: "string" }, mapping: { type: "string" }, apply: { type: "boolean" }, rollback: { type: "boolean" },
  } });
  if (!values.database || (values.apply && values.rollback)) {
    throw new Error("Pass --database NAME and at most one of --apply or --rollback.");
  }
  const uri = process.env.CATEGORY_MIGRATION_URI;
  if (!uri) throw new Error("Set CATEGORY_MIGRATION_URI for the intended database.");
  const mapping = values.mapping ? JSON.parse(await readFile(values.mapping, "utf8")) : {};
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)
    || Object.entries(mapping).some(([id, slug]) => !/^[a-f0-9]{24}$/.test(id) || typeof slug !== "string" || !slug)) {
    throw new Error("The mapping must be a JSON object of product IDs and existing category slugs.");
  }
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
  try {
    await client.connect();
    const mode = values.rollback ? "rollback" : values.apply ? "apply" : "dry-run";
    const report = await migrateGamingAccessories(client, client.db(values.database), { mode, mapping });
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (mode === "apply" && report.blockers?.length) process.exitCode = 1;
  } finally {
    await client.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.name === "MongoServerSelectionError" ? "Could not connect to the target database." : error.message);
    process.exitCode = 1;
  });
}

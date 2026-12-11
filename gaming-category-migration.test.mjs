import test from "node:test";
import assert from "node:assert/strict";
import { MongoClient, ObjectId } from "mongodb";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { migrateGamingAccessories } from "./scripts/migrate-gaming-accessories.mjs";
import { buildCategoryEntries, publicCategoryRows } from "./lib/catalog/category-seo.ts";

test("the public category tree retires the old root and retains child paths", () => {
  const rows = [
    { _id: "old", slug: "gaming-accessories", parent: null, name: "لوازم‌گیمینگ" },
    { _id: "current", slug: "accessories", parent: null, name: "لوازم جانبی" },
    { _id: "child", slug: "mouse", parent: "old", name: "موس" },
  ];
  const entries = buildCategoryEntries(publicCategoryRows(rows), [{ _id: "child", count: 3 }]);
  assert.deepEqual(entries.map(({ slug, parent, productCount }) => [slug, parent, productCount]), [
    ["accessories", null, 3], ["mouse", "current", 3],
  ]);
});

test("migration dry run, mapping, dependency blocking, backup and rollback on a local replica set", {
  skip: process.env.CATEGORY_MIGRATION_LOCAL_TESTS !== "true", timeout: 90_000,
}, async (t) => {
  const replica = await MongoMemoryReplSet.create({ replSet: { ip: "127.0.0.1", count: 1 } });
  const client = new MongoClient(replica.getUri());
  t.after(async () => { await client.close(); await replica.stop(); });
  await client.connect();
  const db = client.db("gaming_category_migration_test");
  const old = { _id: new ObjectId(), name: "لوازم گیمینگ", slug: "gaming-accessories", parent: null };
  const existing = { _id: new ObjectId(), name: "لوازم جانبی", slug: "accessories", parent: null };
  const child = { _id: new ObjectId(), name: "موس", slug: "mouse", parent: old._id };
  const product = { _id: new ObjectId(), category: old._id, slug: "test-product", title: "Test product", stock: 3 };
  const leafProduct = { _id: new ObjectId(), category: child._id, slug: "test-mouse", title: "Test mouse" };
  const categories = db.collection("categories");
  const products = db.collection("products");
  await categories.insertMany([old, existing, child]);
  await products.insertMany([product, leafProduct]);
  const dryRun = await migrateGamingAccessories(client, db);
  assert.equal(dryRun.products[0].target, null);
  assert.equal(dryRun.productsInMovedCategories[0].slug, leafProduct.slug);
  assert.equal(await db.collection("catalog_migration_backups").countDocuments(), 0);
  assert.deepEqual(await products.findOne({ _id: product._id }), product);
  assert.equal((await migrateGamingAccessories(client, db, { mode: "apply" })).changed, false);

  const mapping = { [String(product._id)]: "mouse" };
  const coupons = db.collection("coupons");
  const { insertedId: coupon } = await coupons.insertOne({ categories: [old._id] });
  const blocked = await migrateGamingAccessories(client, db, { mode: "apply", mapping });
  assert.equal(blocked.changed, false);
  assert.deepEqual(blocked.dependencies.coupons, [String(coupon)]);
  await coupons.deleteOne({ _id: coupon });

  const applied = await migrateGamingAccessories(client, db, { mode: "apply", mapping });
  assert.equal(applied.changed, true);
  assert.equal(await categories.findOne({ _id: old._id }), null);
  assert.deepEqual(await categories.findOne({ _id: child._id }), { ...child, parent: existing._id });
  assert.deepEqual(await products.findOne({ _id: product._id }), { ...product, category: child._id });
  assert.deepEqual(await products.findOne({ _id: leafProduct._id }), leafProduct);
  assert.equal(await db.collection("catalog_migration_backups").countDocuments({ run: applied.run, collection: { $exists: true } }), 3);
  assert.equal((await migrateGamingAccessories(client, db, { mode: "apply", mapping })).changed, false);

  await products.updateOne({ _id: product._id }, { $set: { category: existing._id } });
  await assert.rejects(migrateGamingAccessories(client, db, { mode: "rollback" }), /moved after migration/);
  assert.equal(await categories.findOne({ _id: old._id }), null);
  await products.updateOne({ _id: product._id }, { $set: { category: child._id, stock: 5 } });
  assert.equal((await migrateGamingAccessories(client, db, { mode: "rollback" })).changed, true);
  assert.deepEqual(await categories.findOne({ _id: old._id }), old);
  assert.deepEqual(await categories.findOne({ _id: child._id }), child);
  assert.deepEqual(await products.findOne({ _id: product._id }), { ...product, stock: 5 });
  assert.equal((await migrateGamingAccessories(client, db, { mode: "rollback" })).changed, false);
});

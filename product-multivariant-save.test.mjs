import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import "./scripts/pos-test-loader.mjs";
import Product from "./model/Product.ts";
import Category from "./model/Category.ts";
import Change from "./model/PosCatalogChange.ts";
import CatalogCounter from "./model/PosCatalogCounter.ts";
import BarcodeCounter from "./model/BarcodeCounter.ts";
import BarcodeIdentity from "./model/BarcodeIdentity.ts";
import { getStoreStock } from "./lib/product-inventory.ts";
import { hasInventoryStateChanged } from "./lib/pos/catalog-changes.ts";
import {
  adjustProductInventoriesWithCatalogChange,
  createProductWithCatalogChange,
  saveProductWithCatalogChange,
} from "./lib/pos/catalog-outbox.ts";

const { buildProductWriteInput } = await import("./lib/productInput.ts");

const colors = ["red", "blue", "white", "black"];

function multiData(category) {
  const variants = colors.map((color, index) => ({
    _id: new mongoose.Types.ObjectId(), title: color, sku: `DS-${color}`,
    price: 100 + index * 10, discountPrice: 90 + index * 10,
    stock: index + 2, storeStock: index + 4,
  }));
  return {
    title: "Synthetic DualSense", slug: "synthetic-dualsense", sku: "DS",
    category, productType: "multi", status: "draft", price: 100,
    variants, defaultVariantId: variants[0]._id,
    purchasePrices: Object.fromEntries(variants.map((variant, index) => [String(variant._id), 60 + index])),
    variantSelector: {
      enabled: true, version: 1,
      groups: [{ id: "color", key: "color", label: "Color", displayType: "swatches", order: 0,
        options: colors.map((color, order) => ({ id: color, label: color, order, color: ["#ff0000", "#0000ff", "#ffffff", "#000000"][order] })) }],
      mappings: variants.map(variant => ({ variantId: variant._id, optionIds: { color: variant.title } })),
    },
  };
}

// Match the PUT route's product input normalization, revision and inventory guard.
function prepareEdit(product, edits) {
  const previous = product.toObject({ depopulate: true });
  const { productData, removedVariantIds, purchasePrices } = buildProductWriteInput({
    ...product.toObject({ flattenMaps: true }),
    _id: String(product._id),
    variants: product.variants.map(variant => ({ ...variant.toObject(), _id: String(variant._id) })),
    defaultVariantId: product.defaultVariantId ? String(product.defaultVariantId) : null,
    variantSelector: product.variantSelector && JSON.parse(JSON.stringify(product.variantSelector)),
    ...edits,
  }, {
    mode: "update", productId: String(product._id),
    previousCondition: product.condition, previousDigital: product.isDigital,
    existingVariantIds: product.variants.map(variant => String(variant._id)),
    existingDefaultVariantId: product.defaultVariantId && String(product.defaultVariantId),
    existingPurchasePrices: product.purchasePrices,
    existingStoreStock: new Map([["single", getStoreStock(product)],
      ...product.variants.map(variant => [String(variant._id), getStoreStock(product, variant)])]),
  });
  const costsChanged = product.purchasePrices.size !== Object.keys(purchasePrices).length ||
    Object.entries(purchasePrices).some(([key, value]) => product.purchasePrices.get(key) !== value);
  const version = product.inventoryVersion ?? 0;
  product.$where = { inventoryVersion: version === 0 ? { $in: [0, null] } : version };
  product.$locals.removedVariantIds = removedVariantIds;
  product.set({ ...productData, ...(costsChanged ? { purchasePrices } : {}),
    catalogRevision: previous.catalogRevision + 1,
    ...(hasInventoryStateChanged(previous, { ...previous, ...productData }) ? { inventoryVersion: version + 1 } : {}),
  });
  return { product, previous };
}

test("editing a hydrated multi-product with images validates on the original document", async () => {
  const product = Product.hydrate({ ...multiData(new mongoose.Types.ObjectId()), _id: new mongoose.Types.ObjectId(), __v: 0 });
  product.set({ mainImage: "/main.webp", images: [{ url: "/gallery.webp" }] });
  await product.validate();
  assert.equal(product.variants[0].ownerDocument(), product);
});

test("product edits and catalog transactions on a synthetic replica set", {
  skip: process.env.POS_LOCAL_TRANSACTION_TESTS !== "true", timeout: 180_000,
}, async () => {
  const { MongoMemoryReplSet } = await import("mongodb-memory-server");
  const repl = await MongoMemoryReplSet.create({
    binary: { version: process.platform === "win32" ? "8.2.6" : "7.0.24" },
    replSet: { count: 1, ip: "127.0.0.1" },
  });
  process.env.MONGODB_URI = repl.getUri("product_multivariant_synthetic_test");
  assert.match(process.env.MONGODB_URI, /^mongodb:\/\/127\.0\.0\.1:/);
  try {
    const { default: dbConnect } = await import("./lib/mongodb.ts");
    await dbConnect();
    await Promise.all([Product, Category, Change, CatalogCounter].map(model => model.init()));
    await BarcodeCounter.createCollection();
    await BarcodeIdentity.createCollection();
    await BarcodeIdentity.createIndexes();
    await BarcodeCounter.create({ _id: "KAT", value: 0 });
    const category = await Category.create({ name: "Synthetic", slug: "synthetic" });
    const draft = await createProductWithCatalogChange(multiData(category._id));
    const load = id => Product.findById(id).select("+purchasePrices");
    const persisted = id => Product.findById(id).select("+purchasePrices +purchasePricesUpdatedAt").lean();
    const eventCount = id => Change.countDocuments({ productId: id });
    const inventoryAndPrices = product => ({
      sku: product.sku, price: product.price, discountPrice: product.discountPrice,
      stock: product.stock, storeStock: product.storeStock,
      purchasePrices: product.purchasePrices,
      purchasePricesUpdatedAt: product.purchasePricesUpdatedAt,
      defaultVariantId: product.defaultVariantId, variantSelector: product.variantSelector,
      variants: product.variants.map(({ _id, sku, stock, storeStock, price, discountPrice }) =>
        ({ _id, sku, stock, storeStock, price, discountPrice })),
      inventoryVersion: product.inventoryVersion,
    });
    const baseline = await persisted(draft._id);
    const edit = async (id, fields) => saveProductWithCatalogChange(prepareEdit(await load(id), fields));

    await edit(draft._id, { mainImage: "/draft.webp", images: [{ url: "/draft-gallery.webp" }] });
    const savedDraft = await persisted(draft._id);
    assert.equal(savedDraft.status, "draft");
    assert.equal(savedDraft.mainImage, "/draft.webp");
    assert.equal(savedDraft.images[0].url, "/draft-gallery.webp");
    assert.deepEqual(inventoryAndPrices(savedDraft), inventoryAndPrices(baseline));
    assert.equal(savedDraft.catalogRevision, baseline.catalogRevision + 1);
    assert.equal((await Change.findOne({ productId: draft._id }).sort({ sequence: -1 })).action, "remove");

    const originalCreate = Change.create;
    const draftCounter = await CatalogCounter.findOne().lean();
    const draftBarcodeCounter = await BarcodeCounter.findById("KAT").lean();
    Change.create = async function (...args) {
      await originalCreate.apply(this, args);
      throw new Error("synthetic outbox failure");
    };
    try {
      await assert.rejects(edit(draft._id, { status: "published" }), /synthetic outbox failure/);
    } finally { Change.create = originalCreate; }
    assert.deepEqual(await persisted(draft._id), savedDraft);
    assert.deepEqual(await CatalogCounter.findOne().lean(), draftCounter);
    assert.deepEqual(await BarcodeCounter.findById("KAT").lean(), draftBarcodeCounter);
    assert.equal(await BarcodeIdentity.countDocuments({ productId: draft._id }), 0);
    assert.equal(await eventCount(draft._id), 2);

    await edit(draft._id, { status: "published", mainImage: "/published.webp" });
    const published = await persisted(draft._id);
    assert.equal(published.status, "published");
    assert.equal(published.variants.length, 4);
    assert.equal(new Set(published.variants.map(variant => variant.barcode)).size, 4);
    assert.ok(published.variants.every(variant => /^KAT\d{8}$/.test(variant.barcode)));
    assert.deepEqual(inventoryAndPrices(published), inventoryAndPrices(baseline));
    assert.equal(await BarcodeIdentity.countDocuments({ productId: draft._id }), 4);

    await edit(draft._id, { mainImage: "/new.webp", images: [{ url: "/one.webp" }, { url: "/two.webp" }] });
    const updated = await persisted(draft._id);
    assert.equal(updated.mainImage, "/new.webp");
    assert.deepEqual(updated.images.map(image => image.url), ["/one.webp", "/two.webp"]);
    assert.deepEqual(inventoryAndPrices(updated), inventoryAndPrices(published));
    assert.deepEqual(updated.variants.map(variant => variant.barcode), published.variants.map(variant => variant.barcode));
    assert.equal(updated.catalogRevision, published.catalogRevision + 1);
    assert.equal(await eventCount(draft._id), 4);
    const event = await Change.findOne({ productId: draft._id }).sort({ sequence: -1 }).lean();
    assert.equal(event.action, "upsert");
    assert.equal(event.catalogRevision, updated.catalogRevision);
    assert.equal(event.inventoryVersion, updated.inventoryVersion);
    assert.equal(event.snapshot.imageUrl, updated.mainImage);
    assert.ok(updated.__v > published.__v);

    const single = await createProductWithCatalogChange({ title: "Single", slug: "synthetic-single", sku: "SINGLE",
      category: category._id, productType: "single", status: "published", mainImage: "/old.webp",
      price: 200, discountPrice: 180, stock: 5, storeStock: 8, brand: "Synthetic", purchasePrices: { single: 130 } });
    const singleBefore = await persisted(single._id);
    await edit(single._id, { mainImage: "/single.webp", images: [{ url: "/single-gallery.webp" }] });
    const singleAfter = await persisted(single._id);
    assert.equal(singleAfter.mainImage, "/single.webp");
    assert.equal(singleAfter.images[0].url, "/single-gallery.webp");
    assert.deepEqual(inventoryAndPrices(singleAfter), inventoryAndPrices(singleBefore));
    assert.equal(singleAfter.barcode, singleBefore.barcode);
    assert.equal(singleAfter.catalogRevision, singleBefore.catalogRevision + 1);
    await edit(single._id, { brand: "", stock: 6, storeStock: 9, purchasePrice: 140 });
    const changedSingle = await persisted(single._id);
    assert.equal(changedSingle.brand, undefined);
    assert.equal(changedSingle.stock, 6);
    assert.equal(changedSingle.storeStock, 9);
    assert.equal(changedSingle.purchasePrices.single, 140);
    assert.equal(changedSingle.inventoryVersion, singleAfter.inventoryVersion + 1);
    assert.equal(changedSingle.catalogRevision, singleAfter.catalogRevision + 1);
    const invalid = await load(single._id);
    const previousInvalid = invalid.toObject();
    invalid.set({ price: "invalid", catalogRevision: invalid.catalogRevision + 1 });
    await assert.rejects(saveProductWithCatalogChange({ product: invalid, previous: previousInvalid }), { name: "ValidationError" });
    assert.deepEqual(await persisted(single._id), changedSingle);
    assert.equal(await eventCount(single._id), 3);

    // Fail after inserting the outbox event. Product, event and counters must roll back.
    const beforeFailure = await persisted(draft._id);
    const counterBefore = await CatalogCounter.findOne().lean();
    const barcodeCountBefore = await BarcodeIdentity.countDocuments();
    Change.create = async function (...args) {
      await originalCreate.apply(this, args);
      throw new Error("synthetic outbox failure");
    };
    try {
      await assert.rejects(edit(draft._id, { mainImage: "/rollback.webp" }), /synthetic outbox failure/);
    } finally { Change.create = originalCreate; }
    assert.deepEqual(await persisted(draft._id), beforeFailure);
    assert.deepEqual(await CatalogCounter.findOne().lean(), counterBefore);
    assert.equal(await BarcodeIdentity.countDocuments(), barcodeCountBefore);
    assert.equal(await eventCount(draft._id), 4);

    // A transient transaction failure retries with a fresh document and exactly one event.
    let attempts = 0;
    Change.create = async function (...args) {
      const result = await originalCreate.apply(this, args);
      if (++attempts === 1) {
        const error = new mongoose.mongo.MongoServerError({ message: "synthetic transient transaction failure" });
        error.addErrorLabel("TransientTransactionError");
        throw error;
      }
      return result;
    };
    try {
      await edit(draft._id, { mainImage: "/retried.webp" });
    } finally { Change.create = originalCreate; }
    assert.equal(attempts, 2);
    assert.equal((await persisted(draft._id)).mainImage, "/retried.webp");
    assert.equal(await eventCount(draft._id), 5);

    const stale = prepareEdit(await load(draft._id), { mainImage: "/stale.webp" });
    await adjustProductInventoriesWithCatalogChange([{ productId: String(draft._id),
      variantId: String(updated.variants[0]._id), quantityDelta: -1, source: "system" }]);
    const afterStockChange = await persisted(draft._id);
    await assert.rejects(saveProductWithCatalogChange(stale), { name: /DocumentNotFoundError|VersionError/ });
    assert.deepEqual(await persisted(draft._id), afterStockChange);
    assert.equal(afterStockChange.inventoryVersion, updated.inventoryVersion + 1);
    assert.equal(afterStockChange.variants[0].stock, updated.variants[0].stock - 1);
    assert.equal(await eventCount(draft._id), 6);

    const staleCatalog = prepareEdit(await load(draft._id), { mainImage: "/stale-catalog.webp" });
    await edit(draft._id, { mainImage: "/latest.webp" });
    await assert.rejects(saveProductWithCatalogChange(staleCatalog), { name: /DocumentNotFoundError|VersionError/ });
    assert.equal((await persisted(draft._id)).mainImage, "/latest.webp");
    assert.equal(await eventCount(draft._id), 7);
  } finally {
    await mongoose.disconnect();
    await repl.stop();
  }
});

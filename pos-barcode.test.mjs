import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import mongoose from "mongoose";
import "./scripts/pos-test-loader.mjs";
import { barcodeSequence, formatInternalBarcode, isBarcodeEligible } from "./lib/pos/barcode-format.ts";

test("internal barcode format, reservation matching and physical eligibility", () => {
  assert.equal(formatInternalBarcode(125), "KAT00000125");
  assert.equal(formatInternalBarcode(99_999_999), "KAT99999999");
  assert.equal(barcodeSequence(" kat00000125 "), 125);
  assert.equal(barcodeSequence("KAT00000000"), null);
  assert.equal(barcodeSequence("3760000000012"), null);
  assert.equal(isBarcodeEligible({}), true);
  assert.equal(isBarcodeEligible({ isDigital: true }), false);
  assert.equal(isBarcodeEligible({ isOnlineGame: true }), false);
});

test("barcode transactions and POS routes on a synthetic replica set", {
  skip: process.env.POS_LOCAL_TRANSACTION_TESTS !== "true", timeout: 180_000,
}, async (t) => {
  const { MongoMemoryReplSet } = await import("mongodb-memory-server");
  const repl = await MongoMemoryReplSet.create({
    binary: { version: process.env.MONGOMS_VERSION ?? (process.platform === "win32" ? "8.2.6" : "7.0.24") },
    replSet: { count: 1, ip: "127.0.0.1" },
  });
  const uri = repl.getUri("barcode_synthetic_test");
  process.env.MONGODB_URI = uri;
  process.env.POS_TOKEN_PEPPER = "synthetic-only-test-pepper-for-node-tests";
  try {
    const { default: dbConnect } = await import("./lib/mongodb.ts");
    const { default: Product } = await import("./model/Product.ts");
    const { default: Change } = await import("./model/PosCatalogChange.ts");
    const { default: Counter } = await import("./model/BarcodeCounter.ts");
    const { default: Identity } = await import("./model/BarcodeIdentity.ts");
    const { default: Device } = await import("./model/PosDevice.ts");
    const { default: RateLimit } = await import("./model/PosRateLimit.ts");
    const { default: Category } = await import("./model/Category.ts");
    const { assignPosBarcode } = await import("./lib/pos/barcode-assignment.ts");
    const { createProductWithCatalogChange, saveProductWithCatalogChange, softDeleteProductWithCatalogChange } =
      await import("./lib/pos/catalog-outbox.ts");
    const { POS_CATALOG_COUNTER_KEY, encodeCatalogChangesCursor } = await import("./lib/pos/catalog-changes.ts");
    const { default: CatalogCounter } = await import("./model/PosCatalogCounter.ts");
    const { inspectBarcodes } = await import("./scripts/migrate-barcode-registry.mjs");
    const { POST } = await import("./app/api/pos/v1/catalog/barcodes/assign/route.ts");
    const { GET: snapshot } = await import("./app/api/pos/v1/catalog/snapshot/route.ts");
    const { GET: changes } = await import("./app/api/pos/v1/catalog/changes/route.ts");
    const { generatePosDeviceId, generatePosToken, hashPosToken } = await import("./lib/pos/token.ts");

    await dbConnect();
    await Promise.all([Product, Change, CatalogCounter, Category, Device, RateLimit].map(model => model.init()));
    const category = await Category.create({ name: "Synthetic", slug: "synthetic" });
    const data = (slug, extra = {}) => ({
      slug, title: slug, status: "published", productType: "single", price: 100,
      mainImage: "/synthetic.webp", category: category._id, purchasePrices: { single: 50 }, ...extra,
    });
    const legacy = await Product.create(data("legacy"));
    const factory = await Product.create(data("factory", { barcode: "QR-factory-1" }));
    const oldInternal = await Product.create(data("old-internal", { barcode: "KAT00000125" }));
    const duplicate = await Product.create(data("duplicate", { barcode: "qr-FACTORY-1" }));
    const inspection = await inspectBarcodes(mongoose.connection.db);
    assert.equal(inspection.report.duplicates.length, 1);
    assert.equal(inspection.report.duplicates[0].owners.length, 2);
    assert.equal(inspection.report.physicalProductsWithoutBarcode, 1);
    assert.equal(inspection.report.nextAvailableBarcode, "KAT00000126");
    assert.equal(await Counter.countDocuments(), 0);
    assert.equal(await Identity.countDocuments(), 0);
    await Product.deleteOne({ _id: duplicate._id });

    // Exercise rollout only against the private synthetic replica set.
    execFileSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      "scripts/migrate-barcode-registry.mjs", "--initialize"], {
      env: { ...process.env, BARCODE_AUDIT_MONGODB_URI: uri },
    });
    assert.equal((await Counter.findById("KAT")).value, 125);
    assert.equal(await Identity.countDocuments(), 2);

    async function device(scopes) {
      const deviceId = generatePosDeviceId();
      const token = generatePosToken();
      await Device.create({ deviceId, name: "Synthetic device", scopes, tokenHash: hashPosToken(token), createdBy: category._id });
      return { authorization: `Bearer ${token}`, "x-pos-device-id": deviceId };
    }
    const reader = await device(["catalog"]);
    const writer = await device(["catalog", "barcodes:write"]);
    const call = (headers = writer, body = {}, productId = String(legacy._id)) => POST(
      new Request("https://pos.test/api/pos/v1/catalog/barcodes/assign", {
        method: "POST", headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ productId, idempotencyKey: "test-request", ...body }),
      }),
    );
    const assign = (product, variant) => assignPosBarcode({
      productId: String(product._id),
      variantId: variant && String(variant._id),
      deviceId: "synthetic",
      idempotencyKey: "direct-request",
    });

    await t.test("scope isolation, concurrent assignment, replay, and catalog snapshot and changes", async () => {
      assert.equal((await call(reader)).status, 403);
      assert.equal((await call(writer, { idempotencyKey: "" })).status, 400);
      assert.equal((await Counter.findById("KAT")).value, 125);
      const responses = await Promise.all(Array.from({ length: 6 }, () => call()));
      assert.deepEqual(responses.map(response => response.status), Array(6).fill(200));
      const results = await Promise.all(responses.map(response => response.json()));
      assert.equal(results.filter(result => result.created).length, 1);
      assert.ok(results.every(result => result.barcode === "KAT00000126" && result.barcodeType === "internal"));
      assert.deepEqual(await (await call()).json(), { barcode: "KAT00000126", barcodeType: "internal",
        productId: String(legacy._id), variantId: null, created: false });
      assert.equal((await Counter.findById("KAT")).value, 126);
      assert.equal(await Change.countDocuments({ productId: legacy._id }), 1);
      assert.equal(await Identity.countDocuments({ productId: legacy._id }), 1);
      const response = await snapshot(new Request("https://pos.test/api/pos/v1/catalog/snapshot", { headers: reader }));
      const item = (await response.json()).items.find(item => item.productId === String(legacy._id));
      assert.equal(item.barcode, results[0].barcode);
      assert.equal(item.barcodeEligible, true);
      assert.equal(item.catalogRevision, 1);
      const deltaResponse = await changes(new Request(
        `https://pos.test/api/pos/v1/catalog/changes?cursor=${encodeCatalogChangesCursor(0)}`, { headers: reader },
      ));
      const event = (await deltaResponse.json()).items.find(event => event.productId === String(legacy._id));
      assert.equal(event.product.barcode, item.barcode);
      assert.equal(event.product.barcodeEligible, true);
      assert.equal(event.catalogRevision, 1);
      assert.deepEqual(event.changes, ["catalog"]);
    });

    await t.test("reserved factory and KAT identities survive removal", async () => {
      const result = await assign(factory);
      assert.equal(result.barcode, "QR-factory-1");
      assert.equal(result.barcodeType, "factory");
      assert.equal(result.created, false);
      await softDeleteProductWithCatalogChange(String(factory._id));
      await assert.rejects(createProductWithCatalogChange(data("reuse", { barcode: "qr-FACTORY-1" })),
        { code: "POS_BARCODE_ALREADY_RESERVED" });
      await softDeleteProductWithCatalogChange(String(oldInternal._id));
      const next = await createProductWithCatalogChange(data("new-product"));
      assert.equal(next.barcode, "KAT00000127");
      assert.equal(await Identity.countDocuments({ barcode: "KAT00000125" }), 1);
    });

    await t.test("published physical variants, draft publish, eligibility and POS rejection rules", async () => {
      const firstId = new mongoose.Types.ObjectId();
      const secondId = new mongoose.Types.ObjectId();
      const multi = await createProductWithCatalogChange(data("multi", {
        status: "draft", productType: "multi",
        variants: [{ _id: firstId, title: "First", price: 100 }, { _id: secondId, title: "Second", price: 110, isActive: false }],
        purchasePrices: { [firstId]: 50, [secondId]: 50 },
      }));
      assert.equal(multi.variants[0].barcode, null);
      const previous = multi.toObject();
      multi.status = "published";
      multi.catalogRevision++;
      const published = await saveProductWithCatalogChange({ product: multi, previous });
      assert.match(published.variants[0].barcode, /^KAT\d{8}$/);
      assert.equal(published.variants[1].barcode, null);
      assert.equal((await assign(published, published.variants[0])).created, false);
      await assert.rejects(assign(published), { code: "POS_BARCODE_VARIANT_REQUIRED" });
      await assert.rejects(assign(published, published.variants[1]), { code: "POS_BARCODE_VARIANT_INACTIVE" });

      const legacyVariantId = new mongoose.Types.ObjectId();
      const legacyMulti = await Product.create(data("legacy-multi", {
        productType: "multi", variants: [{ _id: legacyVariantId, title: "Legacy variant", price: 100 }],
        purchasePrices: { [legacyVariantId]: 50 },
      }));
      const before = legacyMulti.toObject();
      legacyMulti.title = "Updated legacy multi";
      legacyMulti.catalogRevision++;
      const edited = await saveProductWithCatalogChange({ product: legacyMulti, previous: before });
      assert.equal(edited.variants[0].barcode, null);
      const variantResult = await assign(edited, edited.variants[0]);
      assert.equal(variantResult.created, true);
      const identity = await Identity.findOne({ barcode: variantResult.barcode });
      assert.equal(String(identity.variantId), String(legacyVariantId));
      assert.deepEqual((await Change.findOne({ productId: edited._id }).sort({ sequence: -1 })).changes, ["variants"]);

      await assert.rejects(createProductWithCatalogChange(data("digital-with-barcode", {
        isDigital: true, barcode: "new-factory-barcode",
      })), { code: "POS_BARCODE_PRODUCT_INELIGIBLE" });
      const digital = await createProductWithCatalogChange(data("digital", { isDigital: true }));
      const account = await createProductWithCatalogChange(data("account", { isOnlineGame: true }));
      for (const product of [digital, account]) {
        assert.equal(product.barcode, null);
        await assert.rejects(assign(product), { code: "POS_BARCODE_PRODUCT_INELIGIBLE" });
        assert.equal((await Change.findOne({ productId: product._id })).snapshot.barcodeEligible, false);
      }
    });

    await t.test("outbox failure rolls back barcode, registry, sequence and revision", async () => {
      const product = await Product.create(data("rollback"));
      const previous = await Counter.findById("KAT");
      const catalogBefore = await CatalogCounter.findOne({ key: POS_CATALOG_COUNTER_KEY });
      const original = Change.create;
      Change.create = async () => { throw new Error("synthetic outbox failure"); };
      try {
        await assert.rejects(assign(product), /synthetic outbox failure/);
      } finally {
        Change.create = original;
      }
      const stored = await Product.findById(product._id);
      assert.equal(stored.barcode, null);
      assert.equal(stored.catalogRevision, 0);
      assert.equal(await Identity.countDocuments({ productId: product._id }), 0);
      assert.equal((await Counter.findById("KAT")).value, previous.value);
      assert.equal((await CatalogCounter.findOne({ key: POS_CATALOG_COUNTER_KEY })).value, catalogBefore.value);
      assert.equal(await Change.countDocuments({ productId: product._id }), 0);
    });
  } finally {
    await mongoose.disconnect();
    await repl.stop();
  }
});

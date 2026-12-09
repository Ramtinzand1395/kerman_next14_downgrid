import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { spawnSync } from 'node:child_process';

// Never accepts an external MongoDB URI. Only synthetic data on a private loopback replica set.
test('POS local replica-set integration', { skip: process.env.POS_LOCAL_TRANSACTION_TESTS !== 'true', timeout: 180000 }, async (t) => {
  const { MongoMemoryReplSet } = await import('mongodb-memory-server');
  const repl = await MongoMemoryReplSet.create({ binary: { version: '7.0.24' }, replSet: { count: 1, ip: '127.0.0.1', args: process.platform === 'win32' ? [] : ['--nounixsocket'] } });
  const savedEnv = Object.fromEntries(['MONGODB_URI', 'NEXTAUTH_URL', 'POS_TOKEN_PEPPER', 'POS_SALES_ENABLED', 'POS_OFFLINE_SALE_REVIEW_AFTER_MINUTES'].map(key => [key, process.env[key]]));
  process.env.MONGODB_URI = repl.getUri('pos_synthetic_test');
  process.env.NEXTAUTH_URL = 'http://localhost';
  process.env.POS_OFFLINE_SALE_REVIEW_AFTER_MINUTES = '15';
  assert.match(process.env.MONGODB_URI, /^mongodb:\/\/127\.0\.0\.1:/);
  try {
    await import('./scripts/pos-test-loader.mjs');
    const { default: dbConnect } = await import('./lib/mongodb.ts');
    await dbConnect();
    const { default: Product } = await import('./model/Product.ts');
    const { default: Category } = await import('./model/Category.ts');
    const { default: Sale } = await import('./model/PosSale.ts');
    const { default: Movement } = await import('./model/PosInventoryMovement.ts');
    const { default: Change } = await import('./model/PosCatalogChange.ts');
    const { default: Counter } = await import('./model/PosCatalogCounter.ts');
    const { registerPosSale } = await import('./lib/pos/sales-service.ts');
    const { generatePosDeviceId, generatePosToken, hashPosToken } = await import('./lib/pos/token.ts');
    await Promise.all([Product, Category, Sale, Movement, Change, Counter].map(model => model.init()));
    const category = await Category.create({ name: 'Synthetic', slug: 'synthetic' });
    const makeProduct = async (slug, extra = {}) => {
      const product = new Product({ title: slug, slug, price: 100, stock: 10,
        mainImage: '/synthetic.webp', category: category._id, status: 'published', productType: 'single', ...extra });
      product.purchasePrices = product.productType === 'multi'
        ? Object.fromEntries(product.variants.map(variant => [String(variant._id), 60]))
        : { single: 60 };
      return product.save();
    };
    const single = await makeProduct('single');
    const multi = await makeProduct('multi', { productType: 'multi', variants: [
      { title: 'A', sku: 'synthetic-a', price: 100, stock: 8, isActive: true },
      { title: 'B', sku: 'synthetic-b', price: 100, stock: 6, isActive: true },
    ] });
    const line = (product, quantity = 1, variantId = null) => ({ productId: String(product._id), variantId, quantity, unitPriceToman: 100, discountToman: 0 });
    const payload = (saleId, items, extra = {}) => {
      const total = items.reduce((sum, item) => sum + item.quantity * (item.unitPriceToman - item.discountToman), 0);
      return { saleId, soldAtUtc: new Date().toISOString(), items, finalAmountToman: total,
        paymentMethods: [{ method: 'cash', amountToman: total }], cashier: { cashierId: 'synthetic', name: 'Synthetic' }, ...extra };
    };
    const context = { deviceId: generatePosDeviceId() };
    const counts = async () => Promise.all([Sale.countDocuments(), Movement.countDocuments(), Change.countDocuments()]);
    let first;
    await t.test('single stock, movement, version and outbox commit together', async () => {
      const body = payload('single-1', [line(single, 2)]);
      first = { body, result: await registerPosSale(body, context) };
      assert.equal(first.result.replayed, false);
      const stored = await Sale.findOne({ saleId: 'single-1' }).select('+salePurchasePrices +purchasePricesEstimated');
      assert.deepEqual(Array.from(stored.salePurchasePrices), [60]);
      assert.equal(stored.purchasePricesEstimated, false);
      assert.equal(JSON.stringify(first.result).includes('salePurchasePrices'), false);
      const product = await Product.findById(single._id);
      assert.equal(product.stock, 8); assert.equal(product.inventoryVersion, single.inventoryVersion + 1);
      assert.deepEqual(await counts(), [1, 1, 1]);
      const movement = await Movement.findOne({ saleId: 'single-1' });
      assert.equal(movement.quantityDelta, -2); assert.equal(movement.itemStockAfter, 8);
    });
    await t.test('identical replay returns same receipt without inventory or outbox changes', async () => {
      const before = await counts();
      const result = await registerPosSale(first.body, context);
      assert.equal(result.replayed, true); assert.equal(result.sale.siteSaleId, first.result.sale.siteSaleId);
      assert.deepEqual(await counts(), before); assert.equal((await Product.findById(single._id)).stock, 8);
    });
    await t.test('same saleId with changed payload is rejected without writes', async () => {
      const before = await counts();
      await assert.rejects(registerPosSale(payload('single-1', [line(single, 3)]), context), { name: 'PosSaleIdempotencyConflictError' });
      assert.deepEqual(await counts(), before);
    });
    await t.test('specific variant decreases, sibling untouched, parent stock recomputed', async () => {
      await registerPosSale(payload('multi-1', [line(multi, 3, String(multi.variants[0]._id))]), context);
      const product = await Product.findById(multi._id);
      assert.equal(product.variants[0].stock, 5); assert.equal(product.variants[1].stock, 6); assert.equal(product.stock, 11);
    });
    await t.test('multiple products in one invoice', async () => {
      await registerPosSale(payload('mixed-1', [line(single), line(multi, 2, String(multi.variants[1]._id))]), context);
      assert.equal((await Product.findById(single._id)).stock, 7);
      assert.equal((await Product.findById(multi._id)).variants[1].stock, 4);
      assert.equal(await Movement.countDocuments({ saleId: 'mixed-1' }), 2);
    });
    await t.test('insufficient stock aborts whole invoice', async () => {
      const before = await counts();
      await assert.rejects(registerPosSale(payload('insufficient', [line(single), line(multi, 100, String(multi.variants[0]._id))]), context));
      assert.deepEqual(await counts(), before); assert.equal((await Product.findById(single._id)).stock, 7);
    });
    await t.test('failure after product, outbox and sale writes rolls back everything', async () => {
      const before = await counts(); const original = Movement.create;
      Movement.create = async () => { throw new Error('synthetic mid-transaction failure'); };
      try { await assert.rejects(registerPosSale(payload('rollback', [line(single)]), context), /synthetic/); }
      finally { Movement.create = original; }
      assert.deepEqual(await counts(), before); assert.equal((await Product.findById(single._id)).stock, 7);
    });
    await t.test('price mismatch and offline delay flag review without rewriting site price', async () => {
      const result = await registerPosSale(payload('review', [{ ...line(single), unitPriceToman: 90 }], {
        soldAtUtc: new Date(Date.now() - 86400000).toISOString(),
      }), context);
      assert.equal(result.sale.syncStatus, 'review_required');
      assert.deepEqual(result.sale.reviewReasons, ['offline_delay', 'price_mismatch']);
      assert.equal((await Product.findById(single._id)).price, 100);
    });
    await t.test('concurrent identical submissions deduct once', async () => {
      const body = payload('race', [line(single)]); const before = (await Product.findById(single._id)).stock;
      const results = await Promise.all([registerPosSale(body, context), registerPosSale(body, context)]);
      assert.equal(results[0].sale.siteSaleId, results[1].sale.siteSaleId);
      assert.equal((await Product.findById(single._id)).stock, before - 1);
      assert.equal(await Sale.countDocuments({ saleId: 'race' }), 1);
    });
    await t.test('real GET route: auth, scope, isolation, safe DTO, no writes and disabled submission gate', async () => {
      const { GET } = await import('./app/api/pos/v1/sales/[saleId]/route.ts');
      const { default: Device } = await import('./model/PosDevice.ts');
      process.env.POS_TOKEN_PEPPER = 'synthetic-test-pepper-32-bytes-only';
      process.env.POS_SALES_ENABLED = 'false';
      const token = generatePosToken(); const otherId = generatePosDeviceId();
      await Device.init();
      await Device.create({ deviceId: context.deviceId, name: 'Synthetic', scopes: ['sales'], tokenHash: hashPosToken(token), createdBy: new mongoose.Types.ObjectId() });
      const before = await counts(); const beforeStock = (await Product.findById(single._id)).stock;
      const query = (headers, id = 'single-1') => GET(new Request('http://localhost/api/pos/v1/sales/' + id, { headers }), { params: { saleId: id } });
      const headers = { authorization: `Bearer ${token}`, 'X-POS-Device-ID': context.deviceId };
      assert.equal((await query({})).status, 401);
      const found = await query(headers);
      assert.equal(found.status, 200); assert.match(found.headers.get('cache-control'), /no-store/);
      const body = await found.json();
      assert.equal(body.registrationStatus, 'registered');
      assert.equal(body.sale.siteSaleId, first.result.sale.siteSaleId);
      assert.deepEqual(Object.keys(body.sale).sort(), ['saleId', 'siteSaleId', 'invoiceNumber', 'soldAtUtc', 'syncedAtUtc', 'finalAmountToman', 'syncStatus', 'reviewReasons'].sort());
      assert.equal((await query(headers, 'missing')).status, 404);
      assert.equal((await query(headers, '../invalid')).status, 400);
      const otherToken = generatePosToken();
      await Device.create({ deviceId: otherId, name: 'Other', scopes: ['sales'], tokenHash: hashPosToken(otherToken), createdBy: new mongoose.Types.ObjectId() });
      assert.equal((await query({ authorization: `Bearer ${otherToken}`, 'X-POS-Device-ID': otherId })).status, 404);
      await Device.updateOne({ deviceId: context.deviceId }, { $set: { scopes: ['catalog'] } });
      assert.equal((await query(headers)).status, 403);
      await Device.updateOne({ deviceId: context.deviceId }, { $set: { scopes: ['sales'], isActive: false } });
      assert.equal((await query(headers)).status, 401);
      assert.deepEqual(await counts(), before); assert.equal((await Product.findById(single._id)).stock, beforeStock);
    });
    await t.test('two used units retain separate identities when online checkout races POS for the last unit', async () => {
      const { adjustProductInventoriesWithCatalogChange } = await import('./lib/pos/catalog-outbox.ts');
      const unit = await makeProduct('used-one', { condition: 'used', sku: 'used-one', stock: 1 });
      const sibling = await makeProduct('used-two', { condition: 'used', sku: 'used-two', stock: 1 });
      const checkout = { productId: String(unit._id), quantityDelta: -1, requireAvailable: 1, source: 'zarinpal', idempotencyKey: 'test-last-unit' };
      const request = payload('pos-last-unit', [line(unit)]);
      const [web, pos] = await Promise.allSettled([
        adjustProductInventoriesWithCatalogChange([checkout]), registerPosSale(request, context),
      ]);
      assert.equal(web.status, 'fulfilled');
      const webWon = Boolean(web.value);
      assert.notEqual(webWon, pos.status === 'fulfilled');
      if (webWon) {
        assert.equal(pos.reason.code, 'POS_SALE_INVENTORY_CONFLICT');
        assert.ok(await adjustProductInventoriesWithCatalogChange([checkout]));
      } else {
        assert.equal((await registerPosSale(request, context)).replayed, true);
      }
      const sold = await Product.findById(unit._id);
      assert.equal(sold.stock, 0);
      assert.ok(sold.usedUnitSoldAt);
      assert.equal((await Product.findById(sibling._id)).stock, 1);
      assert.equal(await Change.countDocuments({ productId: unit._id }), 1);
      assert.equal(await adjustProductInventoriesWithCatalogChange([{ productId: String(unit._id), quantityDelta: 2, source: 'system' }]), null);
    });
    await t.test('web and POS share warehouse stock but only web consumes the online allocation first', async () => {
      const { adjustProductInventoriesWithCatalogChange } = await import('./lib/pos/catalog-outbox.ts');
      const product = await makeProduct('allocated', { stock: 10, onlineStock: 3 });
      const productId = String(product._id);
      const web = (key, quantity) => adjustProductInventoriesWithCatalogChange([{
        productId, source: 'zarinpal', quantityDelta: -quantity, idempotencyKey: key,
      }]);
      const inventory = async () => {
        const row = await Product.findById(productId).lean();
        return [row.stock, row.onlineStock];
      };
      assert.ok(await web('allocation-web-1', 1));
      assert.deepEqual(await inventory(), [9, 2]);
      await registerPosSale(payload('allocated-pos-1', [line(product, 2)]), context);
      assert.deepEqual(await inventory(), [7, 2]);
      await adjustProductInventoriesWithCatalogChange([{ productId, source: 'system', channel: 'warehouse', quantityDelta: 5 }]);
      assert.deepEqual(await inventory(), [12, 2]);
      await registerPosSale(payload('allocated-pos-2', [line(product, 11)]), context);
      assert.deepEqual(await inventory(), [1, 1]);
      await adjustProductInventoriesWithCatalogChange([{ productId, source: 'system', channel: 'warehouse', quantityDelta: 5 }]);
      const simultaneous = await Promise.all([web('allocation-web-2', 1), web('allocation-web-3', 1)]);
      assert.equal(simultaneous.filter(Boolean).length, 1);
      assert.deepEqual(await inventory(), [5, 0]);
      assert.equal(await web('allocation-web-4', 1), null);
      assert.deepEqual(await inventory(), [5, 0]);

      const { loadApplication } = await import('./scripts/test-load-application.mjs');
      const load = loadApplication({ '@/lib/mongodb': async () => mongoose });
      const { GET: detail } = load('app/api/products/[slug]/route');
      const json = await (await detail(new Request('http://localhost'), { params: { slug: product.slug } })).json();
      assert.equal(json.slug, 'allocated');
      assert.equal(json.stock, 0);
      assert.equal(json.onlineStock, undefined);
      assert.equal(json._doc, undefined);
      const { GET: list } = load('app/api/products/all_products/route');
      const listed = await (await list(new Request('http://localhost?q=allocated&inStock=1'))).json();
      assert.deepEqual(listed.products, []);

      const loadAdmin = loadApplication({
        '@/lib/mongodb': async () => mongoose,
        'next-auth': { getServerSession: async () => ({ user: { role: 'superadmin' } }) },
      });
      const { PATCH } = loadAdmin('app/api/admin/product/[id]/route');
      const version = (await Product.findById(productId).lean()).inventoryVersion;
      const patch = (stock, onlineStock) => PATCH(new Request('http://localhost/api/admin/product/' + productId, {
        method: 'PATCH', headers: { origin: 'http://localhost', 'content-type': 'application/json' },
        body: JSON.stringify({ expectedInventoryVersion: version, items: [{ stock, onlineStock }] }),
      }), { params: { id: productId } });
      assert.equal((await patch(5, 6)).status, 400);
      assert.equal((await patch(7, 0)).status, 200);
      assert.equal((await patch(7, 7)).status, 409);
      assert.deepEqual(await inventory(), [7, 0]);
    });
    await t.test('variant online limits are independent and migration preserves explicit zero', async () => {
      const { adjustProductInventoriesWithCatalogChange } = await import('./lib/pos/catalog-outbox.ts');
      const { toPublicInventory } = await import('./lib/product-inventory.ts');
      const { resolveOnlineStock } = await import('./lib/productInput.ts');
      for (const invalid of [-1, 1.5, 6, "3", null]) {
        assert.throws(() => resolveOnlineStock(invalid, 5, undefined), { name: 'ProductInputValidationError' });
      }
      assert.equal(resolveOnlineStock(0, 5, undefined), 0);
      assert.equal(resolveOnlineStock(undefined, 5, undefined), 5);
      assert.equal(resolveOnlineStock(undefined, 5, 0), 0);
      assert.equal(resolveOnlineStock(undefined, 15, 5), 5);
      const product = await makeProduct('allocation-variants', { productType: 'multi', variants: [
        { title: 'Closed', price: 100, stock: 4, onlineStock: 0 },
        { title: 'Legacy', price: 100, stock: 5 },
      ] });
      const migration = args => spawnSync(process.execPath, ['scripts/migrate-online-stock.mjs', '--db', 'pos_synthetic_test', ...args], {
        env: { ...process.env, MONGODB_URI: repl.getUri('pos_synthetic_test') }, encoding: 'utf8',
      });
      const dry = migration(['--dry-run']);
      assert.equal(dry.status, 0, dry.stderr);
      assert.ok(JSON.parse(dry.stdout).candidates >= 1);
      let raw = await Product.findById(product._id).lean();
      assert.equal(raw.variants[1].onlineStock, undefined);
      assert.deepEqual(toPublicInventory(raw).variants.map(variant => variant.stock), [0, 5]);
      const migrated = migration(['--apply']);
      assert.equal(migrated.status, 0, migrated.stderr);
      const replay = migration(['--apply']);
      assert.equal(replay.status, 0, replay.stderr);
      assert.equal(JSON.parse(replay.stdout).updated, 0);
      raw = await Product.findById(product._id).lean();
      assert.deepEqual(raw.variants.map(item => item.onlineStock), [0, 5]);
      const online = variantId => adjustProductInventoriesWithCatalogChange([{
        productId: String(product._id), variantId: String(variantId), quantityDelta: -1, source: 'wallet',
      }]);
      assert.equal(await online(raw.variants[0]._id), null);
      assert.ok(await online(raw.variants[1]._id));
      raw = await Product.findById(product._id).lean();
      assert.deepEqual(raw.variants.map(item => [item.stock, item.onlineStock]), [[4, 0], [4, 4]]);
    });
    await t.test('first snapshot in fresh process populates Category; Changes exposes decreased stock', async () => {
      const run = code => spawnSync(process.execPath, ['--import', './scripts/pos-test-loader.mjs', '--input-type=module', '-e', code], {
        cwd: process.cwd(), env: { ...process.env, MONGODB_URI: repl.getUri('pos_synthetic_test') }, encoding: 'utf8', timeout: 30000,
      });
      const cold = run(`
        import { getCatalogSnapshotPage } from './lib/pos/catalog-repository.ts';
        import mongoose from 'mongoose';
        const snapshot = await getCatalogSnapshotPage({ limit: 100, cursorId: null });
        if (!snapshot.items.some(item => item.category?.name === 'Synthetic')) throw new Error('Category not populated');
        console.log('COLD_SNAPSHOT_OK'); await mongoose.disconnect();
      `);
      assert.equal(cold.status, 0, cold.stderr); assert.match(cold.stdout, /COLD_SNAPSHOT_OK/);
      const changes = run(`
        import { getCatalogChangesPage } from './lib/pos/catalog-changes-repository.ts';
        import mongoose from 'mongoose';
        const result = await getCatalogChangesPage({ limit: 100, afterSequence: 0 });
        if (!result.ok || !result.items.some(item => item.product?.centralStock < 10)) throw new Error(JSON.stringify(result));
        console.log('CHANGES_OK'); await mongoose.disconnect();
      `);
      assert.equal(changes.status, 0, changes.stderr); assert.match(changes.stdout, /CHANGES_OK/);
    });
  } finally {
    await mongoose.disconnect(); await repl.stop();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

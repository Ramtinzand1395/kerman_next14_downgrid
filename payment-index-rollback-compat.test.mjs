import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import test from "node:test";
import mongoose from "mongoose";
import { MongoClient, ObjectId } from "mongodb";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import ts from "typescript";

function loadApplication(mocks) {
  const modules = new Map();
  function load(path) {
    const root = resolve(path);
    const file = root.endsWith(".ts") && existsSync(root)
      ? root
      : [root + ".ts", resolve(root, "index.ts")].find(existsSync);
    assert.ok(file, path);
    if (modules.has(file)) return modules.get(file).exports;
    const module = { exports: {} };
    modules.set(file, module);
    const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    });
    const require = createRequire(file);
    new Function("require", "module", "exports", outputText)((name) => {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      if (name.startsWith("@/")) return load(name.slice(2));
      if (name.startsWith(".")) return load(resolve(dirname(file), name));
      return require(name);
    }, module, module.exports);
    return module.exports;
  }
  return load;
}

test("production rollback checkout works with legacy and additive payment indexes", {
  skip: process.env.ROLLBACK_INDEX_LOCAL_TESTS !== "true", timeout: 120_000,
}, async (t) => {
  const mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, ip: "127.0.0.1" } });
  const client = await MongoClient.connect(mongo.getUri());
  const originalFetch = globalThis.fetch;
  const env = {
    NODE_ENV: "production",
    SITE_URL: "https://rollback.example.test",
    ZARINPAL_MERCHANT_ID: "00000000-0000-4000-8000-000000000001",
    MONGODB_URI: "",
  };
  const previous = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);
  t.after(async () => {
    globalThis.fetch = originalFetch;
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await mongoose.disconnect();
    delete globalThis.mongooseCache;
    await client.close();
    await mongo.stop();
  });

  for (const layout of ["legacy_unique", "atlas_additive"]) {
    await t.test(layout, async () => {
      const db = client.db(layout);
      process.env.MONGODB_URI = mongo.getUri(layout);
      const orders = db.collection("orders");
      const usages = db.collection("couponusages");
      const unique = layout === "legacy_unique";
      await orders.createIndex({ paymentAuthority: 1 }, { name: "paymentAuthority_1", unique, sparse: true });
      await usages.createIndex({ order: 1 }, { name: "order_1", unique });
      if (!unique) {
        await orders.createIndex({ paymentAuthority: 1 }, { name: "unique_payment_authority", unique: true, sparse: true });
        await usages.createIndex({ order: 1 }, { name: "unique_coupon_usage_order", unique: true });
        await db.collection("temppayments").createIndex({ userId: 1, idempotencyKey: 1 }, {
          unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } },
        });
      }
      await usages.createIndex({ coupon: 1, user: 1, usageSlot: 1 }, {
        unique: true, partialFilterExpression: { releasedAt: null, usageSlot: { $type: "number" } },
      });
      const indexesBefore = [await orders.indexes(), await usages.indexes()];
      const user = new ObjectId();
      const product = new ObjectId();
      await db.collection("users").insertOne({ _id: user, username: "Synthetic buyer", mobile: "09000000001" });
      await db.collection("products").insertOne({
        _id: product, title: "Synthetic game", slug: "synthetic-game", price: 200_000, sku: "ROLLBACK-1",
        stock: 5, productType: "single", isDigital: true, status: "published", deletedAt: null,
      });

      const authority = "A" + "1".repeat(35);
      const cancelledAuthority = "A" + "2".repeat(35);
      const gatewayCalls = [];
      let unexpectedNetwork = 0;
      globalThis.fetch = async (input, init) => {
        const url = new URL(input);
        if (url.origin !== "https://payment.zarinpal.com"
          || !["/pg/v4/payment/request.json", "/pg/v4/payment/verify.json"].includes(url.pathname)) {
          unexpectedNetwork++;
          throw new Error("Unmocked network request");
        }
        assert.equal(init.method, "POST");
        const payload = JSON.parse(init.body);
        assert.equal(payload.merchant_id, env.ZARINPAL_MERCHANT_ID);
        assert.equal(payload.amount, 1_800_000);
        gatewayCalls.push(url.pathname);
        if (url.pathname.endsWith("/request.json")) {
          assert.equal(payload.callback_url, env.SITE_URL + "/api/payment-zarinpal/verify");
          return Response.json({ data: { code: 100, authority: gatewayCalls.length === 1 ? authority : cancelledAuthority } });
        }
        assert.equal(payload.authority, authority);
        return Response.json({ data: { code: 100, ref_id: 12345 } });
      };
      let paidSms = 0;
      const load = loadApplication({
        "next-auth": { getServerSession: async () => ({ user: { id: String(user) } }) },
        "@/app/api/auth/[...nextauth]/options": { authOptions: {} },
        "@/lib/notifications/events": {
          notifyInventoryFailure: async () => {}, notifyLowInventory: async () => {},
          notifyOrderPaid: async () => {}, notifyPaymentFailed: async () => {},
        },
        "@/lib/notifications/service": { notifyUser: async () => {} },
        "@/lib/sms/order-patterns": { smsProductOrderPaid: async () => { paidSms++; } },
        "@/lib/loyalty/purchase.hooks": { onSuccessfulPurchase: async () => {} },
      });
      const request = load("app/api/payment-zarinpal/request/route").POST;
      const callback = load("app/api/payment-zarinpal/verify/route").GET;
      try {
        await load("lib/mongodb").default();
        const Order = load("model/Order").default;
        const CouponUsage = load("model/Loyalty Club/CouponUsage").default;
        assert.equal(Order.schema.options.autoIndex, false);
        assert.equal(CouponUsage.schema.options.autoIndex, false);
        await Promise.all([Order.init(), CouponUsage.init()]);
        assert.deepEqual([await orders.indexes(), await usages.indexes()], indexesBefore);
        const Coupon = load("model/Loyalty Club/Coupon").default;
        const coupon = await Coupon.create({ code: "ROLLBACK", type: "fixed", value: 20_000, perUserLimit: 2 });

        const checkout = async () => {
          const response = await request(new Request(env.SITE_URL + "/api/payment-zarinpal/request", {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ items: [{ productId: String(product), quantity: 1 }], couponCode: "ROLLBACK" }),
          }));
          const body = await response.json();
          assert.equal(response.status, 200, JSON.stringify(body));
          assert.equal(body.success, true);
          return body.authority;
        };
        const verify = (id, status) => callback(new Request(env.SITE_URL +
          "/api/payment-zarinpal/verify?" + new URLSearchParams({ Authority: id, Status: status })));
        assert.equal(await checkout(), authority);
        const paid = await verify(authority, "OK");
        assert.equal(new URL(paid.headers.get("location")).pathname, "/payment-success");
        const replay = await verify(authority, "OK");
        assert.equal(replay.headers.get("location"), paid.headers.get("location"));

        assert.equal(await checkout(), cancelledAuthority);
        const cancelled = await verify(cancelledAuthority, "NOK");
        assert.equal(new URL(cancelled.headers.get("location")).pathname, "/payment-failed");
        assert.equal((await db.collection("temppayments").findOne({ authority: cancelledAuthority })).status, "failed");
        assert.equal(await orders.countDocuments(), 1);
        const order = await orders.findOne({ paymentAuthority: authority });
        assert.equal(order.paymentStatus, "paid");
        assert.equal(order.finalPrice, 180_000);
        assert.equal(order.couponDiscount, 20_000);
        assert.equal(await usages.countDocuments({ order: order._id }), 1);
        assert.equal((await Coupon.findById(coupon._id)).usedCount, 1);
        assert.equal((await db.collection("products").findOne({ _id: product })).stock, 4);
        assert.equal(await db.collection("poscatalogchanges").countDocuments(), 1);
        assert.deepEqual(gatewayCalls.map((path) => path.split("/").at(-1)), ["request.json", "verify.json", "request.json"]);
        assert.equal(paidSms, 1);
        assert.equal(unexpectedNetwork, 0);
        assert.deepEqual([await orders.indexes(), await usages.indexes()], indexesBefore);
      } finally {
        await mongoose.disconnect();
        mongoose.deleteModel(/.*/);
        delete globalThis.mongooseCache;
      }
    });
  }
});

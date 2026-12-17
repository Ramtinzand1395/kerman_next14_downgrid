import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import * as historicalPaymentReview from "./lib/historical-payment-review.mjs";
import { splitCheckout } from "./lib/hybrid-checkout-policy.ts";
import { purchasePayload } from "./lib/analytics/purchase.ts";
import { recordedPaymentSplit } from "./lib/orderSummary.ts";
import { loadApplication } from "./scripts/test-load-application.mjs";
import { approvedScope, assessPaymentDrain, paymentDrainCounts } from "./scripts/audit-supervised-payment-drain.mjs";

test("the prepared release requires owner evidence bound to its live base and build", () => {
  const candidate = "f".repeat(40);
  const buildId = "synthetic-build-id";
  const approval = {
    candidateSha: candidate, unresolvedPayments: 0,
    supervisedRelease: {
      activeSha: "768b24b5372a04d48e1a06156a5ad723787bd77c", buildId,
      approvalReference: "#84", rollbackEvidenceReference: "CASE-123/rollback",
      backupVerificationReference: "CASE-123/backup",
    },
  };
  assert.equal(approvedScope(approval, "#84", candidate, buildId), null);
  assert.throws(() => approvedScope(approval, "#85", candidate, buildId), /Missing owner approval/);
  assert.throws(() => approvedScope(approval, "#84", "e".repeat(40), buildId), /Missing owner approval/);
  assert.throws(() => approvedScope(approval, "#84", candidate, "other-build"), /Missing owner approval/);
  assert.throws(() => approvedScope({
    ...approval, supervisedRelease: { ...approval.supervisedRelease, activeSha: "7a4c7ca" },
  }, "#84", candidate, buildId), /Missing owner approval/);
  assert.throws(() => approvedScope({ ...approval, unresolvedPayments: 1 }, "#84", candidate, buildId),
    /zero unresolved payments/);
  const warningApproval = {
    ...approval, unresolvedPayments: undefined, paymentIngressControlled: true,
    supervisedRelease: { ...approval.supervisedRelease, pendingRecordsPolicy: "warn" },
  };
  assert.equal(approvedScope(warningApproval, "#84", candidate, buildId), null);
  assert.throws(() => approvedScope({ ...warningApproval, paymentIngressControlled: false }, "#84", candidate, buildId),
    /controlled payment ingress/);
});

test("supervised payment warnings preserve the critical finance checks", () => {
  const counts = { openGateway: 6, pendingWalletCharges: 2, pendingAppointmentPayments: 4 };
  assert.deepEqual(assessPaymentDrain(counts, false), { drained: false, blockingCounts: counts });
  assert.deepEqual(assessPaymentDrain(counts, true), { drained: false, blockingCounts: {} });
  const critical = {
    gatewayPendingSettlementOrRefund: 1, initiatingAppointmentPayments: 1,
    pendingWalletDebits: 1, openHybridAttempts: 1, processingWalletAttempts: 1, ordersPendingRefund: 1,
  };
  assert.deepEqual(assessPaymentDrain({ ...counts, ...critical }, true).blockingCounts, critical);
});

test("checkout split keeps the total exact and requires a valid gateway remainder", () => {
  for (const [available, wallet, gateway] of [[0, 0, 1000], [450, 450, 550], [1000, 1000, 0], [1500, 1000, 0]]) {
    const result = splitCheckout(1000, available, 100);
    assert.equal(result.walletAmount, wallet);
    assert.equal(result.gatewayAmount, gateway);
    assert.equal(result.postPurchaseBalance, available - wallet);
  }
  assert.deepEqual(splitCheckout(1000, 950, 100), {
    walletAmount: 900, gatewayAmount: 100, adjusted: true, blocked: false, postPurchaseBalance: 50,
  });
  assert.equal(splitCheckout(50, 25, 100).blocked, true);
  assert.equal(splitCheckout(100, 50, 100).walletAmount, 0);
  assert.equal(recordedPaymentSplit({ finalPrice: 1000 }), null);
  const payload = purchasePayload({
    _id: "receipt", paymentVerifiedAt: new Date(), items: [], finalPrice: 1000, shippingCost: 100,
    walletPaidAmount: 250, gatewayPaidAmount: 750,
  }, { clientId: "1.2", sessionId: 3 }, false).events[0].params;
  assert.equal(payload.value_toman, 900);
  assert.equal(payload.wallet_paid_toman, 250);
  assert.equal(payload.gateway_paid_toman, 750);
});

test("hybrid checkout commits and recovers on an isolated MongoDB replica set", {
  skip: process.env.HYBRID_CHECKOUT_LOCAL_TESTS !== "true", timeout: 120_000,
}, async (t) => {
  const mongo = await MongoMemoryReplSet.create({ replSet: { ip: "127.0.0.1", count: 1 } });
  const uri = mongo.getUri("hybrid_checkout_test");
  process.env.MONGODB_URI = uri;
  await mongoose.connect(uri);
  const originalFetch = globalThis.fetch;
  t.after(async () => { globalThis.fetch = originalFetch; await mongoose.disconnect(); await mongo.stop(); });
  const spinShippingOnly = process.env.HYBRID_SPIN_TEST_ONLY === "true";
  if (!spinShippingOnly) await t.test("read-only drain catches work outside the historical scope in a snapshot", async () => {
    const client = mongoose.connection.getClient();
    const db = client.db("supervised_drain_synthetic");
    const temp = db.collection("temppayments");
    const held = await temp.insertOne({ status: "initiated", purpose: "order" });
    const service = await temp.insertOne({ status: "paid_pending", purpose: "appointment_checkout" });
    await db.collection("wallettransactions").insertOne({ type: "payment", status: "pending" });
    await db.collection("hybridcheckouts").insertOne({ status: "reserved" });
    await db.collection("appointments").insertOne({ payment: { status: "pending" } });
    const counts = await client.withSession({ snapshot: true }, (session) =>
      paymentDrainCounts(db, session, {
        tempPaymentIds: [held.insertedId.toString(), service.insertedId.toString()], walletChargeIds: [],
      }, false));
    assert.deepEqual(counts, {
      openGateway: 0, openAppointmentGateway: 1, pendingWalletCharges: 0, pendingWalletDebits: 1,
      openHybridAttempts: 1, processingWalletAttempts: 0, pendingAppointmentPayments: 1,
      ordersPendingRefund: 0,
    });
    assert.equal(await temp.countDocuments({}), 2);
  });
  process.env.HYBRID_CHECKOUT_ENABLED = "true";
  process.env.ZARINPAL_MERCHANT_ID = randomUUID();
  process.env.ZARINPAL_CHECKOUT_MIN_TOMAN = "100";
  process.env.SITE_URL = "https://shop.example.test";
  process.env.NEXTAUTH_URL = process.env.SITE_URL;
  let sessionUser;
  const smsOrders = new Set();
  const intakePrints = [];
  const load = loadApplication({
    "@/lib/mongodb": async () => mongoose,
    "@/lib/historical-payment-review.mjs": historicalPaymentReview,
    "next-auth": { getServerSession: async () => sessionUser },
    "@/lib/sms/order-patterns": { smsProductOrderPaid: async (order) => smsOrders.add(String(order._id)), smsAppointmentPaymentReady: async () => ({ state: "sent" }) },
    "@/lib/sms/business": { deliverBusinessSms: async () => ({ state: "sent" }) },
    "@/lib/print/queue": { ensureStoreOrderPrintJob: async (id) => { intakePrints.push(id); } },
  });
  const Product = load("model/Product").default;
  const User = load("model/User").default;
  const Address = load("model/Address").default;
  const Order = load("model/Order").default;
  const Temp = load("model/TempPayment").default;
  const Category = load("model/Category").default;
  const Attempt = load("model/HybridCheckout").default;
  const Appointment = load("model/Appointment").default;
  const Comment = load("model/Comment").default;
  const Wallet = load("model/Loyalty Club/Wallet").default;
  const Ledger = load("model/Loyalty Club/WalletTransaction").default;
  const Log = load("model/Loyalty Club/WalletLog").default;
  const Coupon = load("model/Loyalty Club/Coupon").default;
  const Usage = load("model/Loyalty Club/CouponUsage").default;
  const Notification = load("model/Notification").default;
  const Change = load("model/PosCatalogChange").default;
  await Promise.all([Product, User, Address, Order, Temp, Attempt, Appointment, Comment, Wallet, Ledger, Log, Coupon, Usage, Change, Notification].map((model) => model.init()));
  const hybrid = load("lib/hybrid-checkout");
  const { appointmentCartLine } = load("lib/appointments/cart-line");
  const { debit, expireCredits } = load("lib/loyalty/wallet.service");
  const { POST } = load("app/api/payment-hybrid/route");
  const refunds = load("app/api/admin/order/hybrid-refunds/route");
  const gatewayOnly = load("app/api/payment-zarinpal/request/route");
  const { GET: callback } = load("app/api/payment-zarinpal/verify/route");
  const { NextRequest } = await import("next/server.js");
  let requestCount = 0;
  let requestMode = "success";
  let verifyMode = "success";
  const charges = new Map();
  globalThis.fetch = async (url, init) => {
    const target = new URL(url);
    assert.equal(target.origin, "https://payment.zarinpal.com");
    const body = JSON.parse(init.body);
    assert.equal(body.merchant_id, process.env.ZARINPAL_MERCHANT_ID);
    if (target.pathname.endsWith("/request.json")) {
      requestCount++;
      assert.equal(body.callback_url, "https://shop.example.test/api/payment-zarinpal/verify");
      if (requestMode === "timeout") throw new DOMException("timeout", "TimeoutError");
      if (requestMode === "reject") return Response.json({ errors: { code: -12 } }, { status: 422 });
      const authority = "A" + String(requestCount).padStart(35, "0");
      charges.set(authority, { amount: body.amount, verified: false });
      return Response.json({ data: { code: 100, authority } });
    }
    const charge = charges.get(body.authority);
    assert.ok(charge);
    assert.equal(body.amount, charge.amount);
    if (verifyMode === "timeout") throw new DOMException("timeout", "TimeoutError");
    if (verifyMode === "unpaid") return Response.json({ errors: { code: -51 } }, { status: 422 });
    if (verifyMode === "wrong_amount") return Response.json({ data: { code: 100, amount: charge.amount + 10 } });
    const code = charge.verified ? 101 : 100;
    charge.verified = true;
    return Response.json({ data: { code, amount: charge.amount, ref_id: 91234 } });
  };
  let fixtureNumber = 0;
  const category = await Category.create({ name: "Synthetic", slug: "synthetic" });
  const coupon = await Coupon.create({ code: "LOCAL", type: "fixed", value: 100, usageLimit: 1, perUserLimit: 1 });
  async function fixture(balance, { price = 1000, stock = 6, digital = true, credits = [], active = true } = {}) {
    fixtureNumber++;
    const user = await User.create({ mobile: "0912" + String(fixtureNumber).padStart(7, "0"), username: "Fixture customer" });
    const wallet = await Wallet.create({ user: user._id, balance, expiringCredits: credits, isActive: active });
    const product = await Product.create({
      title: "Test product", slug: "test-product-" + fixtureNumber, price, stock, mainImage: "/test.webp",
      category: category._id, status: "published", productType: "single", isDigital: digital, purchasePrices: { single: 40 },
    });
    return { user, userId: String(user._id), wallet, product, payload: {
      items: [{ productId: String(product._id), quantity: 1 }], analytics: { clientId: "123.456", sessionId: 123 },
    } };
  }
  const balanceOf = async (f) => (await Wallet.findById(f.wallet._id)).balance;
  const quote = async (f, useWallet = true) => (await hybrid.quoteHybridCheckout(f.userId, f.payload, undefined, useWallet)).quote;
  const start = async (f, q, requestId = randomUUID(), useWallet = true) =>
    hybrid.startHybridCheckout(f.userId, requestId, q.confirmation, f.payload, useWallet);
  const request = (path, body, { method = "POST", origin = process.env.SITE_URL, headers = {} } = {}) =>
    new NextRequest(process.env.SITE_URL + path, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { "content-type": "application/json", origin, ...headers },
    });
  const callbackRequest = (authority, status = "OK") => new NextRequest(process.env.SITE_URL
    + "/api/payment-zarinpal/verify?" + new URLSearchParams({ Authority: authority, Status: status }));

  async function serviceFixture(balance, options) {
    const f = await fixture(balance, options);
    f.appointment = await Appointment.create({
      user: f.user._id, trackingCode: "LOCAL-" + fixtureNumber, clientRequestKey: randomUUID(),
      requestHash: "a".repeat(64), serviceType: "game_install", device: "ps5", installationType: "copy",
      fulfillment: "courier", customerName: "Fixture customer", phone: f.user.mobile,
      startsAt: new Date(), endsAt: new Date(Date.now() + 60_000), slotKey: randomUUID(),
      status: "completed", reservationFinalizedAt: new Date(),
      pricing: { known: true, serviceBaseAmount: 1100, serviceDiscountAmount: 100, serviceFinalAmount: 1000,
        shippingBaseAmount: 200, shippingDiscountAmount: 200, shippingFinalAmount: 0, finalAmount: 1000 },
    });
    f.payload = { appointmentId: String(f.appointment._id) };
    return f;
  }

  await t.test("spin shipping reserves once, releases on failure, and loses priority to the club minimum", async () => {
    const Spins = load("model/Loyalty Club/SpinHistory").default;
    const Settings = load("model/Loyalty Club/LoyaltySettings").default;
    const { invalidateSettingsCache } = load("lib/loyalty/experience.service");
    await Spins.init();
    const f = await fixture(0, { digital: false, price: 500_000 });
    const address = await Address.create({ userId: f.user._id, province: "کرمان", city: "کرمان",
      postalCode: "7613912345", address: "خیابان آزمایشی", plaque: "1" });
    Object.assign(f.payload, { addressId: String(address._id), shippingMethod: "kerman_local" });
    const reward = await Spins.create({ user: f.user._id, dayKey: "synthetic", prize: new mongoose.Types.ObjectId(),
      applied: true, prizeSnapshot: { title: "ارسال رایگان", type: "free_shipping", value: 0 } });
    try {
      await Settings.updateOne({ key: "global" }, { $set: { freeShipping: {
        enabled: true, minimumToman: 500_000, postal: true, courier: true,
      } } }, { upsert: true });
      invalidateSettingsCache();
      const threshold = await quote(f, false);
      assert.equal(threshold.summary.freeShippingReason, "loyalty_minimum");
      assert.equal(threshold.summary.shippingCost, 0);
      assert.equal(threshold.spinShipping, false);
      const reduction = await Coupon.create({ code: "SHIPPING-NET", type: "fixed", value: 100 });
      f.payload.couponCode = reduction.code;
      assert.equal((await quote(f, false)).summary.freeShippingReason, "spin_reward");
      delete f.payload.couponCode;
      await Settings.updateOne({ key: "global" }, { $set: { "freeShipping.enabled": false } });
      invalidateSettingsCache();
      const q = await quote(f, false);
      assert.equal(q.summary.freeShippingReason, "spin_reward");
      assert.equal(q.summary.payable, 500_000);
      const competing = await Promise.allSettled([start(f, q, randomUUID(), false), start(f, q, randomUUID(), false)]);
      const succeeded = competing.filter(result => result.status === "fulfilled");
      assert.equal(succeeded.length, 1);
      const first = succeeded[0].value;
      assert.equal((await quote(f, false)).spinShipping, false);
      verifyMode = "unpaid";
      await hybrid.verifyHybridCheckout(first.authority, "NOK");
      assert.equal((await Spins.findById(reward._id)).shippingReservation, undefined);
      verifyMode = "success";
      const paid = await start(f, await quote(f, false), randomUUID(), false);
      assert.equal((await hybrid.verifyHybridCheckout(paid.authority, "OK")).status, "completed");
      assert.ok((await Spins.findById(reward._id)).shippingUsedAt);
      assert.equal((await Order.findOne({ user: f.user._id })).shipping.freeReason, "spin_reward");
      assert.equal((await quote(f, false)).spinShipping, false);

      const service = await serviceFixture(2_000);
      await Appointment.updateOne({ _id: service.appointment._id }, { $set: {
        "pricing.shippingDiscountAmount": 0, "pricing.shippingFinalAmount": 200, "pricing.finalAmount": 1_200,
      } });
      await Spins.create({ user: service.user._id, dayKey: "synthetic", prize: new mongoose.Types.ObjectId(),
        applied: true, prizeSnapshot: { title: "ارسال رایگان", type: "free_shipping", value: 0 } });
      const serviceQuote = await quote(service);
      assert.equal(serviceQuote.summary.payable, 1_000);
      assert.equal(serviceQuote.summary.freeShippingReason, "spin_reward");
      await start(service, serviceQuote);
      const booked = await Appointment.findById(service.appointment._id);
      assert.equal(booked.pricing.shippingFinalAmount, 0);
      assert.equal(booked.pricing.shippingFreeReason, "spin_reward");
      assert.equal(booked.payment.walletPaidAmount, 1_000);

      const postal = await fixture(0, { digital: false, price: 500_000 });
      const postalAddress = await Address.create({ userId: postal.user._id, province: "تهران", city: "تهران",
        postalCode: "1234567890", address: "خیابان آزمایشی", plaque: "1" });
      Object.assign(postal.payload, { addressId: String(postalAddress._id), shippingMethod: "post_pishtaz" });
      await Spins.create({ user: postal.user._id, dayKey: "synthetic", prize: new mongoose.Types.ObjectId(),
        applied: true, prizeSnapshot: { title: "ارسال رایگان", type: "free_shipping", value: 0 } });
      const Shipping = load("model/StoreShippingSettings").default;
      await Shipping.updateOne({ key: "global" }, { $set: { "postPishtaz.enabled": true } }, { upsert: true });
      const postalQuote = await hybrid.quoteHybridCheckout(postal.userId, postal.payload, undefined, false);
      await Shipping.updateOne({ key: "global" }, { $set: { "postPishtaz.enabled": false } });
      assert.equal(postalQuote.snapshot.shipping.feeToman, 0);
      assert.equal(postalQuote.snapshot.shipping.paymentTiming, "online");
      assert.equal(postalQuote.snapshot.shippingPaymentType, "PREPAID");
      assert.equal(postalQuote.quote.summary.payable, 500_000);

      const Rule = load("model/VisitRewardRule").default;
      const { copyGameDiscount } = load("lib/appointments/rewards.service");
      await Rule.create({ title: "Automatic copy game", isActive: true, requiredVisits: 1,
        reward: { type: "free_game", paidGames: 10, freeGames: 1, eligibleDevices: ["ps5"] } });
      const selectedGames = Array.from({ length: 22 }, (_, index) => ({ platform: "ps5Copy", gameId: String(index), price: 100 }));
      const gameOrder = { serviceType: "game_install", installationType: "copy", device: "ps5", selectedGames };
      assert.equal(await copyGameDiscount(gameOrder), 200);
      assert.equal(await copyGameDiscount({ ...gameOrder, installationType: "account" }), 0);
      assert.equal(await copyGameDiscount({ ...gameOrder, device: "ps4" }), 0);
      await Rule.deleteOne({ title: "Automatic copy game" });
    } finally {
      verifyMode = "success";
      invalidateSettingsCache();
    }
  });

  if (spinShippingOnly) return;

  await t.test("courier installation and repair complete through appointment, store intake, checkout and review routes", async () => {
    const clientRoutes = load("app/api/profile/appointments/route");
    const adminRoutes = load("app/api/admin/appointments/[id]/route");
    const storeRoutes = load("app/api/admin/store-order/route");
    const serviceReview = load("app/api/profile/service-reviews/route");
    const deliveryReview = load("app/api/profile/delivery-reviews/route");
    const StoreOrder = load("model/StoreOrder").default;
    const Settings = load("model/AppointmentSettings").default;
    const GameList = load("model/GameList").default;
    const { courierWorkflow } = load("lib/appointments/courier-policy");
    const { tehranDateKey } = load("lib/appointments/settings");
    const operator = await User.create({ username: "Courier operator", mobile: "09000000213" });
    await Settings.create({ courierClosedWeekdays: [], courierRegions: [{ id: "local", title: "Test", city: "کرمان", shippingCost: 100 }] });
    const catalog = await GameList.create({ platform: "ps5", items: [{ name: "Local game", size: 12 }] });
    const params = (id) => ({ params: Promise.resolve({ id }) });

    for (const serviceType of ["game_install", "repair"]) {
      const fixtureData = await fixture(serviceType === "game_install" ? 0 : 1200);
      const customer = { user: { id: fixtureData.userId, role: "user" } };
      const staff = { user: { id: String(operator._id), role: "admin" } };
      const address = await Address.create({ userId: fixtureData.userId, province: "کرمان", city: "کرمان", address: "Local test street" });
      const payload = {
        clientRequestKey: randomUUID(), fulfillment: "courier", serviceType, device: "ps5",
        ...(serviceType === "game_install"
          ? { installationType: "account", selectedGames: [{ platform: "ps5", gameId: String(catalog.items[0]._id) }] }
          : { repairIssue: "power" }),
        addressId: String(address._id), pickupDate: tehranDateKey(new Date(Date.now() + 86400_000)),
        pickupWindow: { start: "09:00", end: "13:00" }, description: "Local original request",
      };
      sessionUser = customer;
      const response = await clientRoutes.POST(request("/api/profile/appointments", payload));
      assert.equal(response.status, 201, await response.clone().text());
      const { appointment } = await response.json();
      const id = appointment._id;
      const duplicate = await clientRoutes.POST(request("/api/profile/appointments", payload));
      assert.equal(duplicate.status, 200);
      assert.equal((await duplicate.json()).appointment._id, id);
      assert.equal(await Appointment.countDocuments({ user: fixtureData.userId }), 1);

      const patchAdmin = (body, options) => adminRoutes.PATCH(request("/api/admin/appointments/" + id, body, { method: "PATCH", ...options }), params(id));
      const progress = async () => {
        sessionUser = staff;
        const response = await adminRoutes.GET(request("/api/admin/appointments/" + id, undefined, { method: "GET" }), params(id));
        assert.equal(response.status, 200);
        const adminRow = (await response.json()).data;
        sessionUser = customer;
        const clientRow = (await (await clientRoutes.GET()).json()).appointments.find((item) => item._id === id);
        assert.equal(clientRow.status, adminRow.status);
        assert.equal(clientRow.courier.status, adminRow.courier.status);
        assert.equal(clientRow.payment.status, adminRow.payment.status);
        assert.deepEqual(courierWorkflow(clientRow), courierWorkflow(adminRow));
        sessionUser = staff;
        return adminRow;
      };
      const patchAndCheck = async (input, state) => {
        const previous = await progress();
        const response = await patchAdmin({ ...input, expectedUpdatedAt: previous.updatedAt });
        assert.equal(response.status, 200, await response.clone().text());
        assert.equal((await progress()).courier.status, state);
      };

      assert.equal((await patchAdmin({ status: "confirmed", baseAmount: 1000 })).status, 403);
      await progress();
      assert.equal((await patchAdmin({ status: "confirmed", baseAmount: 1000 }, { origin: "https://foreign.example.test" })).status, 403);
      await patchAndCheck({ status: "confirmed", baseAmount: 1000 }, "pending");
      await patchAndCheck({ courierStatus: "scheduled" }, "scheduled");
      await patchAndCheck({ courierStatus: "assigned" }, "assigned");
      assert.equal((await patchAdmin({ courierStatus: "at_store" })).status, 409);
      await patchAndCheck({ courierStatus: "picked_up" }, "picked_up");
      assert.ok((await progress()).courier.pickupAt);
      await patchAndCheck({ courierStatus: "at_store" }, "at_store");
      const arrived = await progress();
      assert.equal(courierWorkflow(arrived).stages[courierWorkflow(arrived).current].label, "ثبت سفارش در فروشگاه");
      assert.equal((await patchAdmin({ finalizeService: true, baseAmount: 1000 })).status, 409);

      const intake = { registerStoreOrder: true, storeOrderCustomerId: fixtureData.userId, storeOrderDescription: "Local received device",
        baseAmount: 1000, expectedUpdatedAt: arrived.updatedAt };
      const attempts = await Promise.all([patchAdmin(intake), patchAdmin(intake)]);
      assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 409]);
      const registered = await progress();
      assert.equal(registered._id, id);
      assert.ok(registered.storeOrderRegisteredAt);
      assert.equal(registered.description, intake.storeOrderDescription);
      assert.match(courierWorkflow(registered).stages[courierWorkflow(registered).current].label, serviceType === "repair" ? /تعمیرات/ : /نصب بازی/);
      assert.equal(intakePrints.filter((entry) => entry === id).length, 1);
      const wrongStorePost = await storeRoutes.POST(request("/api/admin/store-order", { appointmentId: id }));
      assert.equal(wrongStorePost.status, 422);
      const storeResponse = await storeRoutes.GET();
      const registeredRows = Object.values(await storeResponse.json()).flat().filter((row) => row.appointmentId === id);
      assert.equal(registeredRows.length, 1);
      assert.equal(await StoreOrder.countDocuments(), 0);

      await patchAndCheck({ finalizeService: true, baseAmount: 1000 }, "return_ready");
      const ready = await progress();
      assert.equal(ready.status, "confirmed");
      assert.equal(ready.pricing.finalAmount, 1200);
      assert.equal((await patchAdmin({ courierStatus: "returning" })).status, 409);
      assert.equal((await patchAdmin({ baseAmount: 1100 })).status, 409);
      fixtureData.payload = { appointmentId: id, items: [], shippingMethod: null };
      sessionUser = customer;
      const reviewBody = { appointment: id, rating: 5, quality: 4, courierRating: 4, text: "Local service review" };
      const reviewPath = "/api/profile/service-reviews";
      assert.equal((await serviceReview.POST(request(reviewPath, reviewBody))).status, 403);
      const quoted = await POST(request("/api/payment-hybrid", { action: "quote", payload: fixtureData.payload }));
      assert.equal(quoted.status, 200, await quoted.clone().text());
      const q = (await quoted.json()).quote;
      assert.deepEqual([q.summary.payable, q.summary.shippingCost], [1200, 200]);
      if (serviceType === "game_install") {
        const failed = await start(fixtureData, q);
        verifyMode = "unpaid";
        const failure = await callback(callbackRequest(failed.authority, "NOK"));
        verifyMode = "success";
        assert.match(failure.headers.get("location"), /servicePayment=failed/);
        assert.equal((await Appointment.findById(id)).payment.status, "failed");
        const retried = await start(fixtureData, await quote(fixtureData));
        const firstCallback = await callback(callbackRequest(retried.authority));
        const repeatedCallback = await callback(callbackRequest(retried.authority));
        for (const callbackResponse of [firstCallback, repeatedCallback]) assert.match(callbackResponse.headers.get("location"), /servicePayment=paid/);
        assert.equal(await Attempt.countDocuments({ appointment: id, status: "completed" }), 1);
      } else {
        const key = randomUUID();
        const startRequest = () => POST(request("/api/payment-hybrid", { action: "start", payload: fixtureData.payload,
          requestId: key, confirmation: q.confirmation, useWallet: true }));
        const results = await Promise.all([startRequest(), startRequest()]);
        for (const result of results) {
          assert.equal(result.status, 200, await result.clone().text());
          assert.equal((await result.json()).appointmentId, id);
        }
        assert.equal(await Ledger.countDocuments({ user: fixtureData.userId, type: "payment", status: "completed" }), 1);
      }
      const paid = await progress();
      assert.equal(paid.payment.status, "paid");
      assert.equal(paid.status, "confirmed");
      assert.equal(paid.history.filter((entry) => entry.to === "paid").length, 1);
      assert.equal(await Order.countDocuments({ user: fixtureData.userId }), 0);
      await assert.rejects(quote(fixtureData), { code: "SERVICE_NOT_PAYABLE" });
      await patchAndCheck({ courierStatus: "returning" }, "returning");
      await patchAndCheck({ courierStatus: "delivered" }, "delivered");
      const delivered = await progress();
      assert.equal(delivered.status, "completed");
      assert.ok(delivered.completedAt);
      assert.ok(delivered.history.filter((entry) => entry.actorType === "admin").every((entry) => entry.actor === String(operator._id) && entry.at));
      assert.equal((await patchAdmin({ courierStatus: "assigned" })).status, 409);
      sessionUser = customer;
      const reviews = await Promise.all([
        serviceReview.POST(request(reviewPath, reviewBody)),
        deliveryReview.POST(request("/api/profile/delivery-reviews", { source: "appointment", target: id, rating: 5 })),
      ]);
      for (const response of reviews) assert.equal(response.status, 201, await response.clone().text());
    }
  });

  await t.test("service checkout settles the existing appointment in wallet, gateway and mixed modes", async () => {
    for (const [balance, useWallet, walletAmount, gatewayAmount] of [
      [1000, true, 1000, 0], [1000, false, 0, 1000], [400, true, 400, 600], [0, true, 0, 1000],
    ]) {
      const f = await serviceFixture(balance);
      const serviceLine = appointmentCartLine(await Appointment.findById(f.payload.appointmentId).lean());
      assert.equal(serviceLine.kind, "service");
      assert.equal(serviceLine.servicePrice, 1100);
      assert.equal(serviceLine.amount, serviceLine.servicePrice + serviceLine.courierFee - serviceLine.discount);
      const q = await quote(f, useWallet);
      sessionUser = { user: { id: f.userId } };
      const quoteResponse = await POST(request("/api/payment-hybrid", { action: "quote", payload: f.payload, useWallet }));
      assert.equal(quoteResponse.status, 200);
      assert.equal((await quoteResponse.json()).quote.appointmentAmount, serviceLine.amount);
      assert.deepEqual([q.summary.payable, q.summary.shippingCost, q.walletAmount, q.gatewayAmount], [1000, 0, walletAmount, gatewayAmount]);
      const before = requestCount;
      const idempotency = randomUUID();
      const attempts = await Promise.all([start(f, q, idempotency, useWallet), start(f, q, idempotency, useWallet)]);
      if (gatewayAmount) {
        assert.equal(requestCount, before + 1);
        const resumed = await quote(f);
        assert.equal(resumed.requestId, idempotency);
        await assert.rejects(start(f, q, randomUUID(), useWallet), { code: "SERVICE_PAYMENT_IN_PROGRESS" });
        const authority = attempts.find((attempt) => attempt.authority).authority;
        const response = await callback(callbackRequest(authority));
        assert.match(response.headers.get("location"), /servicePayment=paid/);
        assert.match((await callback(callbackRequest(authority))).headers.get("location"), /servicePayment=paid/);
        assert.equal((await Temp.findOne({ authority })).purpose, "appointment_checkout");
        assert.equal(charges.get(authority).amount, gatewayAmount * 10);
      } else {
        assert.equal(requestCount, before);
        assert.equal(attempts[0].appointmentId, f.payload.appointmentId);
      }
      const current = await Appointment.findById(f.appointment._id).lean();
      assert.deepEqual([current.payment.status, current.payment.walletPaidAmount, current.payment.gatewayPaidAmount],
        ["paid", walletAmount, gatewayAmount]);
      assert.equal(await Order.countDocuments({ user: f.user._id }), 0);
      assert.equal(await Ledger.countDocuments({ "ref.kind": "Appointment", "ref.item": f.appointment._id, status: "completed" }),
        walletAmount ? 1 : 0);
      assert.equal(await balanceOf(f), balance - walletAmount);
      await assert.rejects(quote(f), { code: "SERVICE_NOT_PAYABLE" });
    }
  });

  await t.test("service checkout rejects foreign IDs and client amounts; failures release the same hold", async () => {
    const f = await serviceFixture(400);
    const other = await fixture(0);
    await assert.rejects(hybrid.quoteHybridCheckout(other.userId, f.payload), { code: "SERVICE_NOT_FOUND" });
    sessionUser = { user: { id: f.userId } };
    const tampered = await POST(request("/api/payment-hybrid", { action: "quote", payload: { ...f.payload, amount: 1 } }));
    assert.equal(tampered.status, 400);
    try {
      requestMode = "reject";
      await assert.rejects(start(f, await quote(f)), { code: "GATEWAY_REJECTED" });
      assert.equal(await balanceOf(f), 400);
      assert.equal((await Appointment.findById(f.appointment._id)).payment.status, "failed");
      requestMode = "success";
      const payment = await start(f, await quote(f));
      assert.equal(await balanceOf(f), 0);
      verifyMode = "unpaid";
      assert.match((await callback(callbackRequest(payment.authority, "NOK"))).headers.get("location"), /servicePayment=failed/);
      assert.equal(await balanceOf(f), 400);
      assert.equal((await Appointment.findById(f.appointment._id)).payment.status, "failed");
    } finally { requestMode = "success"; verifyMode = "success"; }
  });

  await t.test("service checkout combines a product with the appointment in one charge and settles each original record", async () => {
    const f = await serviceFixture(1200, { digital: false });
    f.payload.items = [{ productId: String(f.product._id), quantity: 1 }];
    const address = await Address.create({ userId: f.userId, province: "کرمان", city: "کرمان", address: "Mixed local delivery test" });
    f.payload.addressId = String(address._id);
    f.payload.shippingMethod = "kerman_local";
    const ordinary = await hybrid.quoteHybridCheckout(f.userId, { ...f.payload, appointmentId: undefined });
    assert.ok(ordinary.quote.summary.shippingCost > 0);
    const q = await quote(f);
    assert.deepEqual([q.summary.shippingCost, q.summary.payable, q.walletAmount, q.gatewayAmount], [0, 2000, 1200, 800]);
    const requestId = randomUUID();
    const { authority } = await start(f, q, requestId);
    const replay = await start(f, q, requestId);
    assert.equal(replay.authority, authority);
    const response = await callback(callbackRequest(authority));
    assert.match(response.headers.get("location"), /payment-success/);
    await callback(callbackRequest(authority));
    const order = await Order.findOne({ user: f.user._id }).lean();
    const appointment = await Appointment.findById(f.appointment._id).lean();
    assert.deepEqual([order.finalPrice, order.walletPaidAmount, order.gatewayPaidAmount], [1000, 1000, 0]);
    assert.deepEqual([order.shipping.method, order.shipping.feeToman, order.shippingCost], ["kerman_local", 0, 0]);
    assert.deepEqual([appointment.payment.status, appointment.payment.walletPaidAmount, appointment.payment.gatewayPaidAmount], ["paid", 200, 800]);
    assert.equal(await Order.countDocuments({ user: f.user._id }), 1);
    assert.equal(await Ledger.countDocuments({ user: f.user._id, type: "payment", amount: 1200, status: "completed" }), 1);
  });

  await t.test("service checkout uses live promotional credits and leaves expired credits outside the available balance", async () => {
    const f = await serviceFixture(1000, { credits: [
      { amount: 300, expiresAt: new Date(Date.now() - 60_000), sourceTx: new mongoose.Types.ObjectId() },
      { amount: 350, expiresAt: new Date(Date.now() + 60_000), sourceTx: new mongoose.Types.ObjectId() },
    ] });
    const q = await quote(f);
    assert.deepEqual([q.walletAmount, q.gatewayAmount], [700, 300]);
    const { authority } = await start(f, q);
    const attempt = await Attempt.findOne({ authority }).lean();
    assert.equal(attempt.credits.reduce((sum, credit) => sum + credit.amount, 0), 350);
    assert.match((await callback(callbackRequest(authority))).headers.get("location"), /servicePayment=paid/);
  });

  await t.test("order reviews enforce ownership, delivery, payment and rating; published buyer badges are based on orders", async () => {
    const f = await fixture(0);
    const other = await fixture(0);
    const orderId = new mongoose.Types.ObjectId();
    const order = {
      _id: orderId, user: f.user._id, createdAt: new Date(), invoiceNumber: "LOCAL-REV-1", trackingCode: "LOCAL-REV-1",
      status: "shipped", paymentStatus: "paid", totalPrice: 2000, finalPrice: 2000,
      items: [{ product: f.product._id, productTitle: f.product.title, price: 1000, total: 1000, quantity: 1 },
        { product: other.product._id, productTitle: other.product.title, price: 1000, total: 1000, quantity: 1 }],
    };
    await Order.collection.insertOne(order);
    const { POST: submit } = load("app/api/products/comments/route");
    const { GET: details } = load("app/api/products/[slug]/route");
    const { GET: orders } = load("app/api/profile/orders/route");
    const profileProduct = () => details(new Request(process.env.SITE_URL), { params: { slug: f.product.slug } });
    const input = { productId: String(f.product._id), orderId: String(orderId), rating: 5, text: "Synthetic review" };
    const send = (payload) => submit(request("/api/products/comments", payload));
    sessionUser = { user: { id: f.userId } };
    assert.equal((await send(input)).status, 403);
    await Order.collection.updateOne({ _id: orderId }, { $set: { status: "delivered", paymentStatus: "unpaid" } });
    assert.equal((await send(input)).status, 403);
    await Order.collection.updateOne({ _id: orderId }, { $set: { paymentStatus: "paid" } });
    assert.equal((await send({ ...input, rating: 6 })).status, 400);
    sessionUser = { user: { id: other.userId } };
    assert.equal((await send(input)).status, 403);
    sessionUser = { user: { id: f.userId } };
    const productsBefore = (await (await orders()).json())[0].reviewProducts;
    assert.equal(productsBefore.length, 2);
    assert.ok(productsBefore.every(({ review }) => review === null));
    const attempts = await Promise.all([send(input), send(input)]);
    assert.deepEqual(attempts.map(({ status }) => status).sort(), [201, 409]);
    assert.equal(await Comment.countDocuments({ user: f.user._id, product: f.product._id }), 1);
    const review = (await attempts.find(({ status }) => status === 201).json()).comment;
    assert.equal((await (await profileProduct()).json()).comments.length, 0);
    assert.equal((await (await orders()).json())[0].reviewProducts.find(({ id }) => id === input.productId).review.verified, false);
    await Comment.updateOne({ _id: review._id }, { $set: { verified: true, status: "approved" } });
    const [published] = (await (await profileProduct()).json()).comments;
    assert.equal(published.verifiedBuyer, true);
    assert.deepEqual(Object.keys(published.user).sort(), ["_id", "username"]);
    assert.equal((await (await orders()).json())[0].reviewProducts.find(({ id }) => id === input.productId).review.verified, true);
    assert.equal((await send({ ...input, productId: String(other.product._id) })).status, 201);
    const unrelated = await fixture(0);
    assert.equal((await send({ ...input, productId: String(unrelated.product._id) })).status, 403);
    assert.equal((await send({ ...input, orderId: undefined, productId: String(unrelated.product._id) })).status, 403);
    assert.equal(await Comment.countDocuments({ order: orderId, user: f.user._id }), 2);
  });

  await t.test("exact and excess wallet settle digital carts with no gateway, no duplicate ledger or rewards", async () => {
    for (const balance of [1000, 1400]) {
      const f = await fixture(balance);
      const id = randomUUID();
      const q = await quote(f);
      const before = requestCount;
      const first = await start(f, q, id);
      const again = await start(f, q, id);
      assert.equal(first.orderId, again.orderId);
      assert.equal(requestCount, before);
      const rewards = await Ledger.find({ user: f.user._id, type: "cashback", status: "completed" });
      assert.equal(rewards.length, 1);
      assert.equal(await balanceOf(f), balance - 1000 + rewards[0].amount);
      const order = await Order.findById(first.orderId).select("+purchaseAnalytics");
      assert.equal(order.paymentGateway, "wallet");
      assert.deepEqual(recordedPaymentSplit(order), { wallet: 1000, gateway: 0 });
      assert.ok(order.invoiceNumber && order.trackingCode && order.purchaseAnalytics);
      assert.equal(await Ledger.countDocuments({ user: f.user._id, status: "completed", type: "payment" }), 1);
      assert.equal(await Change.countDocuments({ productId: f.product._id }), 1);
      assert.equal((await Product.findById(f.product._id)).stock, 5);
      assert.equal((await User.findById(f.user._id)).successfulOrders, 1);
      assert.equal(await Notification.countDocuments({ eventKey: "PAYMENT_SUCCESS:" + order._id }), 1);
      assert.ok(smsOrders.has(String(order._id)));
    }
    const free = await fixture(0, { price: 100 });
    const allOff = await Coupon.create({ code: "FREE", type: "fixed", value: 100 });
    free.payload.couponCode = allOff.code;
    const receipt = await start(free, await quote(free, false), randomUUID(), false);
    assert.deepEqual(recordedPaymentSplit(await Order.findById(receipt.orderId)), { wallet: 0, gateway: 0 });
    assert.equal(await Ledger.countDocuments({ user: free.user._id }), 0);
  });

  await t.test("physical shipping and coupon produce an immutable mixed charge", async () => {
    const f = await fixture(400, { digital: false });
    await Product.updateOne({ _id: f.product._id }, { $set: { storeStock: 2 } });
    const addressId = new mongoose.Types.ObjectId();
    await Address.collection.insertOne({ _id: addressId, userId: f.user._id, province: "کرمان", city: "کرمان",
      postalCode: "7613912345", address: "خیابان آزمایشی", plaque: "1" });
    Object.assign(f.payload, { addressId: String(addressId), shippingMethod: "kerman_local", couponCode: coupon.code });
    const q = await quote(f);
    assert.equal(q.summary.couponDiscount, 100);
    assert.ok(q.summary.shippingCost > 0);
    assert.equal(q.gatewayAmount, q.summary.payable - 400);
    const id = randomUUID();
    const payment = await start(f, q, id);
    assert.equal((await start(f, q, id)).authority, payment.authority);
    assert.equal(await balanceOf(f), 0);
    assert.equal(charges.get(payment.authority).amount, q.gatewayAmount * 10);
    assert.equal(await Order.countDocuments({ user: f.user._id }), 0);
    assert.equal((await Coupon.findById(coupon._id)).usedCount, 1);
    verifyMode = "wrong_amount";
    assert.equal((await hybrid.verifyHybridCheckout(payment.authority, "OK")).status, "pending");
    verifyMode = "success";
    const replies = await Promise.all([callback(callbackRequest(payment.authority)), callback(callbackRequest(payment.authority))]);
    for (const response of replies) assert.match(response.headers.get("location"), /payment-success/);
    const order = await Order.findOne({ user: f.user._id });
    assert.equal(order.paymentGateway, "mixed");
    assert.deepEqual(recordedPaymentSplit(order), { wallet: 400, gateway: q.gatewayAmount });
    assert.equal(await Usage.countDocuments({ order: order._id, releasedAt: null }), 1);
    assert.equal(await Change.countDocuments({ productId: f.product._id }), 1);
    const sold = await Product.findById(f.product._id);
    assert.deepEqual([sold.stock, sold.storeStock], [5, 2]);
    assert.equal((await User.findById(f.user._id)).successfulOrders, 1);
    assert.equal((await hybrid.verifyHybridCheckout(payment.authority, "NOK")).status, "completed");

    const results = await Promise.all([
      hybrid.refundCancelledOrder(String(order._id), f.userId, { status: "cancelled" }),
      hybrid.refundCancelledOrder(String(order._id), f.userId, { status: "cancelled" }),
    ]);
    assert.equal(results.filter(Boolean).length, 1);
    const restored = await Product.findById(f.product._id);
    assert.deepEqual([restored.stock, restored.storeStock], [6, 2]);
    assert.equal(await balanceOf(f), q.summary.payable);
    assert.equal(await Ledger.countDocuments({ user: f.user._id, type: "refund" }), 1);
    assert.equal((await Coupon.findById(coupon._id)).usedCount, 0);
  });

  await t.test("zero and disabled wallets use the legacy gateway. Tampering and stale prices are rejected", async () => {
    const disabled = await fixture(1000, { active: false });
    assert.equal((await quote(disabled)).walletAmount, 0);
    const empty = await fixture(0);
    const q = await quote(empty);
    assert.equal(q.walletAmount, 0);
    sessionUser = { user: { id: empty.userId, role: "user" } };
    const wrong = await gatewayOnly.POST(request("/api/payment-zarinpal/request", { ...empty.payload, expectedTotalToman: 50 }));
    assert.equal(wrong.status, 409);
    const gateway = await (await gatewayOnly.POST(request("/api/payment-zarinpal/request", {
      ...empty.payload, expectedTotalToman: q.summary.payable,
    }, { headers: { "Idempotency-Key": randomUUID() } }))).json();
    assert.ok(gateway.authority);
    assert.match((await callback(callbackRequest(gateway.authority))).headers.get("location"), /payment-success/);
    const legacy = await Order.findOne({ user: empty.user._id });
    assert.equal(legacy.paymentGateway, "zarinpal");
    assert.equal(recordedPaymentSplit(legacy), null);

    const f = await fixture(950);
    sessionUser = { user: { id: f.userId, role: "user" } };
    const adjusted = await quote(f);
    assert.deepEqual([adjusted.adjusted, adjusted.walletAmount, adjusted.gatewayAmount], [true, 900, 100]);
    const invalid = await POST(request("/api/payment-hybrid", { action: "start", payload: { ...f.payload, walletAmount: 950 },
      confirmation: adjusted.confirmation, requestId: randomUUID() }));
    assert.equal(invalid.status, 400);
    assert.equal((await POST(request("/api/payment-hybrid", { action: "quote", payload: f.payload },
      { origin: "https://other.example" }))).status, 403);
    await Product.updateOne({ _id: f.product._id }, { $set: { price: 1200 } });
    await assert.rejects(start(f, adjusted), { code: "QUOTE_CHANGED" });
    assert.ok(await balanceOf(f) >= 950);
  });

  await t.test("reservation prevents concurrent spends, restores live credit on cancel and never restores expired credit", async () => {
    const expiry = new Date(Date.now() + 120_000);
    const sourceTx = new mongoose.Types.ObjectId();
    const f = await fixture(500, { credits: [{ amount: 200, expiresAt: expiry, sourceTx }] });
    const q = await quote(f);
    const repeated = await Promise.allSettled([start(f, q), start(f, q)]);
    assert.equal(repeated.filter((result) => result.status === "fulfilled").length, 1);
    const pay = repeated.find((result) => result.status === "fulfilled").value;
    assert.equal(await balanceOf(f), 0);
    assert.equal((await debit({ userId: f.userId, amount: 1, type: "payment", idempotencyKey: "while-held" })).ok, false);
    verifyMode = "timeout";
    assert.equal((await hybrid.verifyHybridCheckout(pay.authority, "NOK")).status, "pending");
    assert.equal(await balanceOf(f), 0);
    verifyMode = "unpaid";
    assert.equal((await hybrid.verifyHybridCheckout(pay.authority, "NOK")).status, "released");
    assert.equal((await hybrid.verifyHybridCheckout(pay.authority, "NOK")).status, "released");
    assert.equal(await balanceOf(f), 500);
    const restored = await Wallet.findById(f.wallet._id);
    assert.equal(String(restored.expiringCredits[0].sourceTx), String(sourceTx));
    assert.equal(restored.expiringCredits[0].expiresAt.getTime(), expiry.getTime());

    const next = await start(f, await quote(f));
    const attempt = await Attempt.findOne({ authority: next.authority });
    await Attempt.updateOne({ _id: attempt._id }, { $set: {
      expiresAt: new Date(0), "credits.0.expiresAt": new Date(0),
    } });
    await hybrid.recoverHybridCheckouts();
    assert.equal(await balanceOf(f), 300);
    verifyMode = "success";
    assert.equal((await hybrid.verifyHybridCheckout(next.authority, "OK")).status, "refund_required");
    assert.equal(await Order.countDocuments({ user: f.user._id }), 0);
    sessionUser = { user: { id: f.userId, role: "user" } };
    assert.equal((await refunds.GET()).status, 403);
    sessionUser.user.role = "superadmin";
    assert.equal((await refunds.PUT(request("/api/admin/order/hybrid-refunds", {
      id: String(attempt._id), amount: 499, reference: "refund-local",
    }, { method: "PUT" }))).status, 409);
    const record = () => refunds.PUT(request("/api/admin/order/hybrid-refunds", {
      id: String(attempt._id), amount: 500, reference: "refund-local",
    }, { method: "PUT" }));
    assert.equal((await record()).status, 200);
    assert.equal((await record()).status, 200);
    assert.equal((await Attempt.findById(attempt._id)).status, "refund_required");
    assert.equal((await Temp.findOne({ authority: next.authority })).status, "refund_required");
    assert.equal((await (await refunds.GET()).json()).items.find((row) => row._id === String(attempt._id)).refundReference, "REFUND-LOCAL");
    assert.equal(await Log.countDocuments({ user: f.user._id, action: "report_external_checkout_refund" }), 1);
    assert.equal((await hybrid.verifyHybridCheckout(next.authority, "OK")).status, "refund_required");

    const staleCredits = await fixture(500, { credits: [{ amount: 200, expiresAt: new Date(0) }] });
    assert.equal((await quote(staleCredits)).availableBalance, 300);
    await expireCredits();
    assert.equal(await balanceOf(staleCredits), 300);
    await expireCredits();
    assert.equal(await balanceOf(staleCredits), 300);
  });

  await t.test("timeouts, DB failures, and inventory failures preserve payment evidence and permit recovery", async () => {
    const f = await fixture(500);
    const q = await quote(f);
    const id = randomUUID();
    requestMode = "timeout";
    await assert.rejects(start(f, q, id), { code: "GATEWAY_PENDING" });
    assert.equal(await balanceOf(f), 0);
    requestMode = "success";
    const createTemp = Temp.create;
    Temp.create = async () => { throw new Error("injected authority write failure"); };
    try { await assert.rejects(start(f, q, id), /injected authority write failure/); }
    finally { Temp.create = createTemp; }
    assert.equal(await Temp.countDocuments({ userId: f.user._id }), 0);
    const held = await Attempt.findOne({ user: f.user._id });
    await Attempt.updateOne({ _id: held._id }, { $set: { leaseUntil: new Date(0) } });
    const payment = await start(f, q, id);
    const createOrder = Order.create;
    Order.create = async () => { throw new Error("injected order write failure"); };
    try { assert.equal((await hybrid.verifyHybridCheckout(payment.authority, "OK")).status, "pending"); }
    finally { Order.create = createOrder; }
    assert.ok((await Attempt.findById(held._id)).gatewayVerifiedAt);
    assert.equal((await Product.findById(f.product._id)).stock, 6);
    assert.equal(await Order.countDocuments({ user: f.user._id }), 0);
    await hybrid.recoverHybridCheckouts();
    assert.equal((await hybrid.verifyHybridCheckout(payment.authority, "OK")).status, "completed");
    assert.equal(await Order.countDocuments({ user: f.user._id }), 1);

    const depleted = await fixture(200, { stock: 1 });
    const another = await start(depleted, await quote(depleted));
    await Product.updateOne({ _id: depleted.product._id }, { $set: { stock: 0 } });
    assert.equal((await hybrid.verifyHybridCheckout(another.authority, "OK")).status, "refund_required");
    assert.equal(await balanceOf(depleted), 200);
    assert.equal(await Order.countDocuments({ user: depleted.user._id }), 0);
    assert.equal(await Change.countDocuments({ productId: depleted.product._id }), 0);

    const rejected = await fixture(200);
    requestMode = "reject";
    try { await assert.rejects(start(rejected, await quote(rejected)), { code: "GATEWAY_REJECTED" }); }
    finally { requestMode = "success"; }
    assert.equal(await balanceOf(rejected), 200);
  });

  await t.test("flag rollback blocks new holds and keeps prior authorities recoverable", async () => {
    const f = await fixture(300);
    const q = await quote(f);
    const id = randomUUID();
    const payment = await start(f, q, id);
    process.env.HYBRID_CHECKOUT_ENABLED = "false";
    try {
      assert.equal((await start(f, q, id)).authority, payment.authority);
      await assert.rejects(start(f, q), { code: "HYBRID_DISABLED" });
      assert.equal((await hybrid.verifyHybridCheckout(payment.authority, "OK")).status, "completed");
    } finally {
      process.env.HYBRID_CHECKOUT_ENABLED = "true";
    }
  });

  await t.test("feature-off wallet checkout is atomic and a replay never creates a second debit", async () => {
    const f = await fixture(1000);
    const { POST: fullWallet } = load("app/api/payment-wallet/route");
    sessionUser = { user: { id: f.userId, role: "user" } };
    const key = randomUUID();
    const pay = (expectedTotalToman) => fullWallet(request("/api/payment-wallet", {
      ...f.payload, expectedTotalToman,
    }, { headers: { "Idempotency-Key": key } }));
    process.env.HYBRID_CHECKOUT_ENABLED = "false";
    try {
      const createOrder = Order.create;
      Order.create = async () => { throw new Error("injected full wallet persistence failure"); };
      try { assert.equal((await pay(1000)).status, 503); }
      finally { Order.create = createOrder; }
      assert.equal(await balanceOf(f), 1000);
      assert.equal(await Ledger.countDocuments({ user: f.user._id }), 0);
      assert.equal((await Product.findById(f.product._id)).stock, 6);
      const accepted = await pay(1000);
      assert.equal(accepted.status, 200);
      const { orderId } = await accepted.json();
      assert.equal((await (await pay(1000)).json()).orderId, orderId);
      assert.equal((await pay(999)).status, 409);
      assert.equal(await Ledger.countDocuments({ user: f.user._id, type: "payment" }), 1);
      const order = await Order.findById(orderId);
      order.gatewayPaidAmount = 1;
      await assert.rejects(order.validate(), /amounts must cover the order exactly/);
    } finally {
      process.env.HYBRID_CHECKOUT_ENABLED = "true";
    }
  });

  await t.test("admin credit and debit requests are payload-bound, replayable, and preserve credit source", async () => {
    const f = await fixture(1000);
    sessionUser = { user: { id: f.userId, role: "superadmin" } };
    const adminWallet = load("app/api/admin/loyalty/wallet/route");
    const lookup = (mobile) => adminWallet.GET(request("/api/admin/loyalty/wallet?" + new URLSearchParams({ mobile }), undefined, { method: "GET" }));
    assert.equal((await lookup("invalid")).status, 422);
    assert.equal((await lookup("09990000001")).status, 404);
    const walletless = await User.create({ username: "Walletless user", mobile: "09990000002" });
    const empty = (await (await lookup(walletless.mobile)).json()).data;
    assert.equal(empty.user._id, String(walletless._id));
    assert.equal(empty.balance, 0);
    const formattedMobile = ("+98 " + f.user.mobile.slice(1)).replace(/\d/g, (digit) => "۰۱۲۳۴۵۶۷۸۹"[Number(digit)]);
    const found = (await (await lookup(formattedMobile)).json()).data;
    assert.equal(found.balance, 1000);
    assert.equal(found.user._id, f.userId);
    sessionUser.user.role = "user";
    assert.equal((await lookup(formattedMobile)).status, 403);
    sessionUser.user.role = "superadmin";
    const key = randomUUID();
    const gift = (amount) => adminWallet.POST(request("/api/admin/loyalty/wallet",
      { userId: found.user._id, amount, expiresInDays: 1 }, { headers: { "Idempotency-Key": key } }));
    const gifted = await Promise.all([gift(1000), gift(1000)]);
    assert.deepEqual(gifted.map((response) => response.status), [200, 200]);
    assert.equal((await gift(1100)).status, 409);
    const source = await Ledger.findOne({ idempotencyKey: "admin-wallet:" + key });
    const wallet = await Wallet.findById(f.wallet._id);
    assert.equal(wallet.balance, 2000);
    assert.equal(String(wallet.expiringCredits[0].sourceTx), String(source._id));
    const adjustKey = randomUUID();
    const adjust = () => adminWallet.PATCH(request("/api/admin/loyalty/wallet",
      { userId: found.user._id, amount: -500, description: "Fixture adjustment" },
      { method: "PATCH", headers: { "Idempotency-Key": adjustKey } }));
    assert.deepEqual((await Promise.all([adjust(), adjust()])).map((response) => response.status), [200, 200]);
    assert.equal(await balanceOf(f), 1500);
    assert.equal(await Ledger.countDocuments({ user: f.user._id, type: "admin_adjust" }), 1);
  });

  await t.test("a gateway-only callback retries atomic settlement after a database failure", async () => {
    const f = await fixture(0);
    sessionUser = { user: { id: f.userId, role: "user" } };
    const key = randomUUID();
    const open = () => gatewayOnly.POST(request("/api/payment-zarinpal/request", {
      ...f.payload, expectedTotalToman: 1000,
    }, { headers: { "Idempotency-Key": key } }));
    const payment = await (await open()).json();
    verifyMode = "timeout";
    assert.match((await callback(callbackRequest(payment.authority, "NOK"))).headers.get("location"), /payment-pending/);
    assert.equal((await Temp.findOne({ authority: payment.authority })).status, "initiated");
    verifyMode = "success";
    const createOrder = Order.create;
    Order.create = async () => { throw new Error("injected gateway checkout persistence failure"); };
    try {
      assert.match((await callback(callbackRequest(payment.authority))).headers.get("location"), /payment-pending/);
    } finally {
      Order.create = createOrder;
    }
    assert.equal((await Product.findById(f.product._id)).stock, 6);
    assert.match((await callback(callbackRequest(payment.authority))).headers.get("location"), /payment-success/);
    const paid = await Order.findOne({ user: f.user._id });
    assert.equal((await (await open()).json()).orderId, String(paid._id));
    assert.equal(await Order.countDocuments({ user: f.user._id }), 1);
    assert.equal(await Change.countDocuments({ productId: f.product._id }), 1);
    await hybrid.refundCancelledOrder(String(paid._id), f.userId, { status: "cancelled" });
    assert.equal(await balanceOf(f), 1000);
    assert.equal((await Order.findById(paid._id)).walletRefundedAt instanceof Date, true);
  });

  await t.test("cashback and cancellation serialize without profitable repeat refunds", async () => {
    const { credit } = load("lib/loyalty/wallet.service");
    for (let i = 0; i < 3; i++) {
      const f = await fixture(0);
      const receipt = await Order.create({
        user: f.user._id, totalPrice: 1000, finalPrice: 1000, paymentGateway: "zarinpal", paymentStatus: "paid",
        items: [{ product: f.product._id, price: 1000, quantity: 1, total: 1000 }],
      });
      const cashback = () => credit({
        userId: f.userId, amount: 20, type: "cashback", idempotencyKey: "cashback:" + receipt._id,
        ref: { kind: "Order", item: receipt._id },
      });
      const refund = () => hybrid.refundCancelledOrder(String(receipt._id), f.userId, { status: "cancelled" });
      if (i === 0) await cashback();
      if (i === 1) await refund();
      await Promise.all([cashback(), refund()]);
      assert.equal(await balanceOf(f), 1000);
      assert.equal(await Ledger.countDocuments({ user: f.user._id, type: "refund" }), 1);
      assert.ok(await Ledger.countDocuments({ user: f.user._id, type: "cashback" }) <= 1);
    }
  });

  await t.test("cleanup authorization, lease, and read-only audit preserve financial state", async () => {
    const { POST: cleanup } = load("app/api/payments/cleanup-pending/route");
    process.env.CRON_SECRET = "a".repeat(64);
    assert.equal((await cleanup(request("/api/payments/cleanup-pending"))).status, 401);
    const authorized = () => cleanup(request("/api/payments/cleanup-pending", undefined, {
      headers: { Authorization: "Bearer " + process.env.CRON_SECRET },
    }));
    const leases = mongoose.connection.db.collection("jobleases");
    await leases.insertOne({ _id: "payment-cleanup", owner: "fixture", expiresAt: new Date(Date.now() + 60_000) });
    assert.equal((await authorized()).status, 409);
    await leases.deleteOne({ _id: "payment-cleanup" });
    assert.equal((await authorized()).status, 200);
    assert.equal(await leases.countDocuments(), 0);
    const before = await Ledger.countDocuments();
    const result = JSON.parse(execFileSync(process.execPath, ["scripts/audit-payment-readiness.mjs"], {
      env: { ...process.env, MONGODB_URI: uri }, encoding: "utf8",
    }));
    assert.equal(result.replicaSet, true);
    assert.equal(result.review.invalidWalletBalances, 0);
    assert.equal(result.review.invalidRecordedSplits, 0);
    assert.equal(await Ledger.countDocuments(), before);
  });

});

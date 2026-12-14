import assert from "node:assert/strict";
import { test } from "node:test";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { loadApplication } from "./scripts/test-load-application.mjs";

test("courier and service reviews use shared moderation", async (t) => {
  const local = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
  t.after(async () => { await mongoose.disconnect(); await local.stop(); });
  await mongoose.connect(local.getUri());
  const origin = "http://localhost:3000";
  const previousOrigin = process.env.NEXTAUTH_URL;
  process.env.NEXTAUTH_URL = origin;
  t.after(() => {
    if (previousOrigin === undefined) delete process.env.NEXTAUTH_URL;
    else process.env.NEXTAUTH_URL = previousOrigin;
  });

  const objectId = () => new mongoose.Types.ObjectId();
  const owner = objectId(), regular = objectId(), adminId = objectId();
  let session;
  let rewards = 0;
  const login = (id = owner, role = "user") => { session = { user: { id: String(id), role } }; };
  const load = loadApplication({
    "@/lib/mongodb": async () => mongoose,
    "next-auth": { getServerSession: async () => session },
    "next/cache": { revalidatePath: () => {} },
    "@/lib/notifications/service": { notifyAdmins: async () => {}, notifyUser: async () => {} },
    "@/lib/loyalty/purchase.hooks": { onApprovedReview: async () => { rewards++; } },
  });
  const Product = load("model/Product").default;
  const User = load("model/User").default;
  const Order = load("model/Order").default;
  const Appointment = load("model/Appointment").default;
  const Comment = load("model/Comment").default;
  const DeliveryReview = load("model/DeliveryReview").default;
  const delivery = load("app/api/profile/delivery-reviews/route");
  const product = load("app/api/products/comments/route");
  const moderation = load("app/api/admin/reviews/route");
  const published = load("app/api/products/[slug]/route");
  const catalog = load("app/api/products/all_products/route");
  const { publishedReviewRating } = load("lib/product-reviews");
  const { deliveryReviewSlots } = load("lib/delivery-reviews");
  const ServiceReview = load("model/ServiceReview").default;
  const service = load("app/api/profile/service-reviews/route");
  const { customerServiceReviews, publishedServiceReviews } = load("lib/service-reviews");
  const profileReviews = load("app/api/profile/comments/route");
  const productId = objectId(), legacyId = objectId();
  await User.collection.insertMany([{ _id: owner, username: "Buyer", mobile: "09000000001" }, { _id: regular, username: "Other", mobile: "09000000002" }]);
  await Comment.collection.insertOne({ _id: legacyId, user: regular, product: productId, text: "Legacy approved", verified: true, rating: 3, createdAt: new Date() });
  await Product.collection.insertOne({ _id: productId, slug: "local-review", title: "Test", sku: "LOCAL-REV-1", status: "published", comments: [legacyId] });
  const order = async (method, status) => (await Order.collection.insertOne({
    user: owner, status, paymentStatus: "paid", shipping: { method, courierName: "Local courier" }, items: [{ product: productId }], createdAt: new Date(),
  })).insertedId;
  const appointment = async (serviceType, fulfillment, courier, status) => (await Appointment.collection.insertOne({
    user: owner, serviceType, fulfillment, status, trackingCode: String(objectId()), courier: { status: courier }, createdAt: new Date(),
  })).insertedId;
  const delivered = await order("kerman_local", "delivered");
  const shipped = await order("kerman_local", "shipped");
  const cancelled = await order("kerman_local", "cancelled");
  const tipax = await order("tipax", "delivered");
  const pickup = await order("pickup", "delivered");
  const install = await appointment("game_install", "courier", "delivered", "completed");
  const repair = await appointment("repair", "courier", "delivered", "completed");
  const incomplete = await appointment("repair", "courier", "out_for_delivery", "completed");
  const inStore = await appointment("game_install", "in_store", "delivered", "completed");
  const awaitingService = await appointment("repair", "in_store", "pending", "confirmed");
  const request = (path, method, body) => new Request(origin + path, { method, headers: { origin, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const submit = (target, extras = {}, action = "POST") => delivery[action](request("/api/profile/delivery-reviews", action, {
    source: "order", target: String(target), rating: 5, criteria: { speed: 4 }, text: "Private courier feedback", ...extras,
  }));
  const detail = async () => {
    const response = await published.GET(request("/api/products/local-review", "GET"), { params: { slug: "local-review" } });
    assert.equal(response.status, 200);
    return response.json();
  };
  const patch = (kind, id, status, extra) => moderation.PATCH(request("/api/admin/reviews", "PATCH", { kind, id: String(id), status, ...extra }));
  const list = (query) => moderation.GET(request("/api/admin/reviews?" + query, "GET"));
  let productReview, deliveryReview;

  await t.test("delivered orders and services accept one pending review including simultaneous requests", async () => {
    login();
    const attempts = await Promise.all([submit(delivered), submit(delivered)]);
    assert.deepEqual(attempts.map(({ status }) => status).sort(), [201, 409]);
    const submitted = await attempts.find(({ status }) => status === 201).json();
    assert.equal(submitted.review.status, "pending");
    assert.equal(await DeliveryReview.countDocuments({ target: delivered }), 1);
    deliveryReview = await DeliveryReview.findOne({ target: delivered }).lean();
    assert.equal(deliveryReview.courierName, "Local courier");
    assert.equal((await submit(delivered)).status, 409);
    assert.equal((await submit(install, { source: "appointment", criteria: {}, rating: 4 })).status, 201);
    assert.equal((await submit(repair, { source: "appointment", criteria: { speed: 2, behavior: 1 }, rating: 1 })).status, 201);
    assert.equal((await deliveryReviewSlots("order", String(owner), [String(delivered)])).get(String(delivered)).review.status, "pending");
  });

  await t.test("foreign, cancelled, incomplete and non-courier deliveries are denied; inputs are validated", async () => {
    login(regular);
    assert.equal((await submit(delivered)).status, 403);
    assert.equal((await submit(delivered, {}, "PATCH")).status, 403);
    assert.equal((await deliveryReviewSlots("order", String(regular), [String(delivered)])).size, 0);
    login();
    for (const id of [shipped, cancelled, tipax, pickup]) assert.equal((await submit(id)).status, 403);
    for (const id of [incomplete, inStore]) assert.equal((await submit(id, { source: "appointment" })).status, 403);
    for (const payload of [{ rating: 0 }, { criteria: { speed: 5.5 } }, { text: "a".repeat(2001) }]) assert.equal((await submit(delivered, payload)).status, 400);
  });

  await t.test("product and courier reviews are independent; only approved product reviews are public", async () => {
    login();
    const response = await product.POST(request("/api/products/comments", "POST", { productId: String(productId), orderId: String(delivered), text: "Product feedback", rating: 5 }));
    assert.equal(response.status, 201);
    productReview = (await response.json()).comment;
    assert.equal(productReview.status, "pending");
    assert.equal(await DeliveryReview.countDocuments({ target: delivered }), 1);
    assert.deepEqual((await detail()).comments.map(({ text }) => text), ["Legacy approved"]);
    assert.equal((await patch("product", productReview._id, "approved")).status, 403);
    assert.equal((await list("tab=delivery")).status, 403);
    login(adminId, "admin");
    assert.equal((await patch("product", productReview._id, "approved")).status, 403);
    login(adminId, "superadmin");
    assert.equal((await patch("product", productReview._id, "approved")).status, 200);
    assert.equal((await patch("delivery", deliveryReview._id, "approved")).status, 200);
    const publicProduct = await detail();
    assert.deepEqual(publicProduct.comments.map(({ text }) => text).sort(), ["Legacy approved", "Product feedback"]);
    assert.deepEqual(publishedReviewRating(publicProduct.comments), { ratingValue: 4, reviewCount: 2 });
    assert.ok(!JSON.stringify(publicProduct).includes("Private courier feedback"));
    assert.ok(!JSON.stringify(publicProduct).includes("reviewedBy"));
    const catalogResponse = await catalog.GET(request("/api/products/all_products", "GET"));
    assert.equal(catalogResponse.status, 200);
    const [listed] = (await catalogResponse.json()).products;
    assert.equal(listed.averageRating, 4);
    assert.ok(!JSON.stringify(listed.comments).includes("reviewedBy"));
    assert.equal(rewards, 1);
  });

  await t.test("courier official and raw averages, optional criteria, low ratings and filters", async () => {
    login(adminId, "superadmin");
    const result = await list("tab=delivery");
    assert.equal(result.status, 200);
    const { rows, stats, pending } = await result.json();
    assert.equal(rows.length, 3);
    assert.deepEqual(pending, { product: 0, delivery: 2, service: 0 });
    assert.equal(stats.official.average, 5);
    assert.equal(stats.official.satisfied, 1);
    assert.equal(stats.official.count, 1);
    assert.equal(stats.official.low, 0);
    assert.equal(stats.raw.average, 10 / 3);
    assert.equal(stats.raw.speed, 3);
    assert.equal(stats.raw.behavior, 1);
    assert.equal(stats.raw.punctuality, null);
    assert.equal(stats.raw.low, 1);
    assert.equal(stats.raw.satisfied / stats.raw.count, 2 / 3);
    const filtered = await (await list("tab=delivery&rating=1&kind=repair&status=pending")).json();
    assert.equal(filtered.rows.length, 1);
    assert.equal(filtered.rows[0].kind, "repair");
    assert.equal((await (await list("tab=delivery&from=2030-01-01&to=2030-01-04")).json()).total, 0);
  });

  await t.test("rejection reason is private, resubmission clears it, approved edits require review again", async () => {
    login(adminId, "superadmin");
    const previousApproval = await Comment.findById(productReview._id).lean();
    assert.equal(String((await Comment.findById(productReview._id).select("+reviewedBy")).reviewedBy), String(adminId));
    login();
    const update = () => product.PATCH(request("/api/products/comments", "PATCH", { id: productReview._id, text: "Edited product feedback", rating: 2 }));
    assert.equal((await update()).status, 200);
    assert.deepEqual(publishedReviewRating((await detail()).comments), { ratingValue: 3, reviewCount: 1 });
    assert.equal((await submit(delivered, { rating: 4 }, "PATCH")).status, 200);
    assert.equal((await DeliveryReview.findById(deliveryReview._id)).status, "pending");
    login(adminId, "superadmin");
    assert.equal((await patch("product", productReview._id, "approved", { revision: previousApproval.updatedAt.toISOString() })).status, 409);
    assert.equal((await patch("product", productReview._id, "approved")).status, 200);
    assert.equal(rewards, 1);
    assert.equal((await patch("product", productReview._id, "pending")).status, 200);
    assert.equal((await patch("product", productReview._id, "rejected", { reason: "Please add detail" })).status, 200);
    assert.equal((await patch("delivery", deliveryReview._id, "rejected", { reason: "Courier reason" })).status, 200);
    login();
    const [mine] = await (await profileReviews.GET()).json();
    assert.equal(mine.rejectionReason, "Please add detail");
    assert.equal((await deliveryReviewSlots("order", String(owner), [String(delivered)])).get(String(delivered)).review.rejectionReason, "Courier reason");
    assert.equal((await update()).status, 200);
    assert.equal((await submit(delivered, { rating: 4 }, "PATCH")).status, 200);
    const [resubmitted] = await (await profileReviews.GET()).json();
    assert.equal(resubmitted.status, "pending");
    assert.equal(resubmitted.rejectionReason, undefined);
    assert.equal((await DeliveryReview.findById(deliveryReview._id)).rejectionReason, undefined);
    assert.deepEqual((await detail()).comments.map(({ text }) => text), ["Legacy approved"]);
  });

  await t.test("only owners can review completed services once and approval controls the public projection", async () => {
    const submitService = (appointment, extra = {}) => service.POST(request("/api/profile/service-reviews", "POST", {
      appointment: String(appointment), rating: 5, quality: 4, text: "Service feedback", ...extra,
    }));
    login(regular);
    assert.equal((await submitService(inStore)).status, 403);
    login();
    assert.equal((await submitService(awaitingService)).status, 403);
    assert.equal((await submitService(install)).status, 400);
    assert.equal((await submitService(inStore, { courierRating: 3 })).status, 400);
    const results = await Promise.all([submitService(inStore), submitService(inStore)]);
    assert.deepEqual(results.map(({ status }) => status).sort(), [201, 409]);
    const created = await results.find(({ status }) => status === 201).json();
    assert.equal(created.review.status, "pending");
    assert.equal((await submitService(install, { courierRating: 2 })).status, 201);
    assert.equal(await DeliveryReview.countDocuments({ target: install }), 1);
    const [mine] = await customerServiceReviews(String(owner), [String(install)]);
    assert.equal(mine.courierRating, 2);
    assert.equal((await customerServiceReviews(String(regular), [String(install)])).length, 0);
    assert.deepEqual(await publishedServiceReviews(), []);
    const [visit, courier] = await Promise.all([ServiceReview.findOne({ appointment: inStore }), ServiceReview.findOne({ appointment: install })]);
    assert.equal((await patch("service", visit._id, "approved")).status, 403);
    login(adminId, "superadmin");
    assert.equal((await patch("service", visit._id, "rejected", { reason: "Needs clarification" })).status, 200);
    assert.equal((await patch("service", courier._id, "approved")).status, 200);
    assert.equal((await customerServiceReviews(String(owner), [String(inStore)]))[0].rejectionReason, "Needs clarification");
    const publicRows = await publishedServiceReviews();
    assert.equal(publicRows.length, 1);
    assert.deepEqual(Object.keys(publicRows[0]).sort(), ["_id", "kind", "quality", "rating", "text"]);
    const managed = await (await list("tab=service&status=approved")).json();
    assert.equal(managed.rows[0].courierRating, 2);
    assert.equal(managed.rows[0].appointment._id, String(install));
    assert.equal(managed.pending.service, 0);
  });
});

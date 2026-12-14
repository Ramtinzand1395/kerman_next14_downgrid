import assert from "node:assert/strict";
import { test } from "node:test";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { loadApplication } from "./scripts/test-load-application.mjs";
import { newestOrderActivityFirst } from "./lib/order-activity.ts";

test("order activity prefers modification time and falls back to creation time", () => {
  const orders = [
    { id: "new", updatedAt: "2026-12-12", createdAt: "2026-12-12" },
    { id: "changed", updatedAt: "2026-12-14", createdAt: "2026-11-01" },
    { id: "legacy", createdAt: "2026-12-13" },
  ];
  assert.deepEqual(orders.sort(newestOrderActivityFirst).map(({ id }) => id), ["changed", "legacy", "new"]);
});

test("profile badges group only owned unread events and orders are sorted by activity in both panels", async (t) => {
  const mongo = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
  t.after(async () => { await mongoose.disconnect(); await mongo.stop(); });
  await mongoose.connect(mongo.getUri());
  const id = () => new mongoose.Types.ObjectId();
  const customer = id(), outsider = id(), admin = id();
  let user = { id: String(customer), role: "user" };
  const load = loadApplication({
    "@/lib/mongodb": async () => mongoose,
    "next-auth": { getServerSession: async () => ({ user }) },
  });
  const Notification = load("model/Notification").default;
  const Receipt = load("model/NotificationReceipt").default;
  const orderNotifications = load("lib/notifications/service");
  const badges = load("app/api/notifications/profile-sections/route");
  const old = new Date("2026-11-02");
  const created = new Date("2026-12-12");
  const updated = new Date("2026-12-14");

  const orderEvent = id(), readOrderEvent = id(), archivedServiceEvent = id();
  await Notification.collection.insertMany([
    { _id: orderEvent, recipientRole: "USER", recipientId: customer, entityType: "Order", category: "order", isRead: false },
    { _id: readOrderEvent, recipientRole: "USER", recipientId: customer, entityType: "Order", category: "order", isRead: false },
    { _id: archivedServiceEvent, recipientRole: "USER", recipientId: customer, entityType: "Appointment", category: "request" },
    { recipientRole: "USER", recipientId: customer, link: "/my-profile?step=5&ordersTab=games#appointment-example", category: "payment" },
    { recipientRole: "USER", recipientId: customer, entityType: "Order", link: "/my-profile?step=8", category: "wallet" },
    { recipientRole: "USER", recipientId: customer, entityType: "SupportConversation", category: "support" },
    { for: "user", user: customer, target: { kind: "Comment" } },
    { recipientRole: "USER", recipientId: outsider, entityType: "Order", category: "order" },
    { recipientRole: "ADMIN", recipientId: null, entityType: "Order", category: "order" },
  ]);
  await Receipt.collection.insertMany([
    { notificationId: readOrderEvent, recipientId: customer, readAt: old },
    { notificationId: archivedServiceEvent, recipientId: customer, archivedAt: old },
  ]);

  const counts = async () => (await (await badges.GET()).json()).counts;
  assert.deepEqual(await counts(), { orders: 1, services: 1, wallet: 1, conversations: 1, comments: 1 });
  await orderNotifications.markAsRead(String(orderEvent), String(customer), "USER");
  assert.deepEqual(await counts(), { services: 1, wallet: 1, conversations: 1, comments: 1 });

  const Order = load("model/Order").default;
  const Appointment = load("model/Appointment").default;
  load("model/User");
  const productOld = id(), productNew = id(), serviceOld = id(), serviceNew = id();
  await Order.collection.insertMany([
    { _id: productOld, user: customer, status: "processing", items: [], createdAt: old, updatedAt: updated },
    { _id: productNew, user: customer, status: "pending", items: [], createdAt: created, updatedAt: created },
  ]);
  await Appointment.collection.insertMany([
    { _id: serviceOld, user: customer, status: "confirmed", fulfillment: "courier", startsAt: old, createdAt: old, updatedAt: updated, trackingCode: "LOCAL-BADGE-1" },
    { _id: serviceNew, user: customer, status: "pending", fulfillment: "courier", startsAt: updated, createdAt: created, updatedAt: created, trackingCode: "LOCAL-BADGE-2" },
  ]);
  const customerOrders = load("app/api/profile/orders/route");
  const customerAppointments = load("app/api/profile/appointments/route");
  const adminOrders = load("app/api/admin/order/route");
  const adminAppointments = load("app/api/admin/appointments/route");

  assert.deepEqual((await (await customerOrders.GET()).json()).map(({ id }) => id), [String(productOld), String(productNew)]);
  assert.deepEqual((await (await customerAppointments.GET()).json()).appointments.map(({ _id }) => _id), [String(serviceOld), String(serviceNew)]);
  user = { id: String(admin), role: "superadmin" };
  assert.deepEqual((await (await adminOrders.GET(new Request("http://localhost/api/admin/order"))).json()).orders.map(({ _id }) => _id), [String(productOld), String(productNew)]);
  assert.deepEqual((await (await adminAppointments.GET(new Request("http://localhost/api/admin/appointments?limit=1"))).json()).data.items.map(({ _id }) => _id), [String(serviceOld)]);
});

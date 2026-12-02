import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { loadApplication } from "./scripts/test-load-application.mjs";
import { MongoMemoryReplSet } from "mongodb-memory-server";

test("customer support and verified email against an isolated MongoDB replica set", {
  skip: process.env.PROFILE_PHASE1_LOCAL_TESTS !== "true", timeout: 120_000,
}, async (t) => {
  const mongo = await MongoMemoryReplSet.create({
    replSet: { count: 1, ip: "127.0.0.1" },
  });
  const uri = mongo.getUri("phase1_local");
  t.after(async () => { await mongoose.disconnect(); await mongo.stop(); });
  process.env.MONGODB_URI = uri;
  process.env.SITE_URL = "https://shop.example.test";
  process.env.NEXTAUTH_URL = process.env.SITE_URL;
  process.env.GOOGLE_EMAIL_CLIENT_ID = "fixture.apps.googleusercontent.com";
  process.env.EMAIL_VERIFICATION_SMTP_URL = "smtps://mail.example.test";
  process.env.EMAIL_VERIFICATION_FROM = "test@example.test";
  await mongoose.connect(uri);

  let activeUser, mobileAuthAt = Date.now(), sessionId = "otp-a", claims, mailCode;
  const events = new Set();
  const load = loadApplication({
    "@/lib/mongodb": async () => mongoose,
    "@/lib/notifications/service": {
      notifyAdmins: async (event) => events.add(event.eventKey),
      notifyUser: async (event) => events.add(event.eventKey),
    },
    "next-auth": { getServerSession: async () => activeUser ? { user: {
      id: String(activeUser._id), role: "user", mobile: activeUser.mobile,
    } } : null },
    "next-auth/jwt": { getToken: async () => activeUser ? {
      id: String(activeUser._id), mobileAuthAt, mobileAuthId: sessionId,
    } : null },
    "google-auth-library": { OAuth2Client: class {
      async verifyIdToken({ idToken, audience }) {
        assert.equal(audience, process.env.GOOGLE_EMAIL_CLIENT_ID);
        if (idToken !== "good-token") throw new Error("bad signature");
        return { getPayload: () => claims };
      }
    } },
    nodemailer: { createTransport: () => ({ sendMail: async (mail) => { mailCode = mail.text.split("\n").at(-1); } }) },
  });
  const request = (path, data, { method = "POST", origin = process.env.SITE_URL } = {}) => new Request(
    new URL(path, process.env.SITE_URL), {
      method, headers: { Origin: origin, "Content-Type": "application/json" },
      body: data === undefined ? undefined : JSON.stringify(data),
    },
  );
  const User = load("model/User").default;
  const Order = load("model/Order").default;
  const SupportMessage = load("model/SupportMessage").default;
  const SupportConversation = load("model/SupportConversation").default;
  await Promise.all([User, SupportConversation, SupportMessage].map((model) => model.init()));
  await Order.createCollection();
  const first = await User.create({ mobile: "09121111111", username: "Fixture customer" });
  const second = await User.create({ mobile: "09122222222", email: "legacy@example.test", newsletter: true });
  const third = await User.create({ mobile: "09123333333", email: "Legacy@example.test" });
  activeUser = first;

  await t.test("contact opens one owned thread for concurrent retries without an email", async () => {
    const { POST } = load("app/api/contact-us/route");
    const { getConversation, addConversationMessage } = load("lib/notifications/conversations");
    const otherOrder = new mongoose.Types.ObjectId();
    const ownOrder = new mongoose.Types.ObjectId();
    await Order.collection.insertMany([{ _id: ownOrder, user: first._id }, { _id: otherOrder, user: second._id }]);
    const body = { subject: "Support question", message: "A message with enough detail.", requestId: randomUUID() };
    assert.equal((await POST(request("/api/contact-us", { ...body, orderId: String(otherOrder) }))).status, 403);
    assert.equal((await POST(request("/api/contact-us", { ...body, mobile: second.mobile }))).status, 400);
    const retry = () => POST(request("/api/contact-us", { ...body, orderId: String(ownOrder) }));
    const results = await Promise.all([retry(), retry()]);
    assert.deepEqual(results.map((result) => result.status), [201, 201]);
    const [a, b] = await Promise.all(results.map((result) => result.json()));
    assert.equal(a.conversationId, b.conversationId);
    assert.equal(events.size, 1);
    assert.equal(await getConversation(a.conversationId, { id: String(second._id), role: "user" }), null);
    const customer = { id: String(first._id), role: "user" };
    const detail = await getConversation(a.conversationId, customer);
    assert.equal(detail.conversation.contactSnapshot.phone, first.mobile);
    assert.equal(detail.conversation.contactSnapshot.email, undefined);
    assert.equal(String(detail.conversation.orderId._id), String(ownOrder));
    assert.equal(detail.messages.length, 1);
    await addConversationMessage(a.conversationId, { id: String(third._id), role: "superadmin" }, "Admin reply");
    assert.equal((await getConversation(a.conversationId, customer)).messages.length, 2);
    await Order.deleteMany({});
  });

  await t.test("Google and mailbox proofs are session-bound, unique, and separate from consent", async () => {
    process.env.NODE_ENV = "production";
    const { POST: google } = load("app/api/profile/account/google-email/route");
    const { POST: subscribe, DELETE: unsubscribe } = load("app/api/newsletter/route");
    const { GET: getProfile, PUT: putProfile } = load("app/api/profile/account/route");
    const link = (data, options) => google(request("/api/profile/account/google-email", data, options));
    const newsletter = () => subscribe(request("/api/newsletter", { subscribe: true }));
    const audit = (...args) => execFileSync(process.execPath, ["scripts/audit-email-identities.mjs", "--database", "phase1_local", ...args], {
      env: { ...process.env, MONGODB_URI: uri }, encoding: "utf8",
    });
    const clientId = process.env.GOOGLE_EMAIL_CLIENT_ID;
    delete process.env.GOOGLE_EMAIL_CLIENT_ID;
    assert.equal((await link({ action: "start" })).status, 503);
    assert.equal((await getProfile()).status, 200);
    process.env.GOOGLE_EMAIL_CLIENT_ID = clientId;
    assert.equal(JSON.parse(audit()).legacyEmailDuplicateGroups, 1);
    assert.equal((await link({ action: "start" })).status, 503);
    const preflight = JSON.parse(audit());
    assert.equal(preflight.indexes.length, 3);
    assert.ok(preflight.indexes.every((index) => index.action === "create"));
    assert.equal((await mongoose.connection.db.listCollections({name: "emaillinkchallenges"}).toArray()).length, 0);
    const apply = () => audit("--apply", "--approval", "TEST-PROFILE").trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(apply().at(-1).indexesPresent, 3);
    assert.ok(apply()[0].indexes.every((index) => index.action === "present"));
    const challenges = mongoose.connection.db.collection("emaillinkchallenges");
    await challenges.dropIndex("expiresAt_1");
    assert.equal((await link({ action: "start" })).status, 503);
    assert.equal(apply().at(-1).indexesPresent, 3);
    assert.equal((await link({ action: "start" }, { origin: "https://elsewhere.test" })).status, 403);
    mobileAuthAt = Date.now() - 11 * 60_000;
    assert.equal((await link({ action: "start" })).status, 403);
    mobileAuthAt = Date.now();
    activeUser = second;
    assert.equal((await newsletter()).status, 409);
    assert.equal((await (await getProfile()).json()).newsletter, false);
    activeUser = first;
    const start = async () => {
      const response = await link({ action: "start" });
      assert.equal(response.status, 200);
      return (await response.json()).nonce;
    };
    claims = { email: "fixture@gmail.com", sub: "google-1", email_verified: true,
      exp: Math.floor(Date.now() / 1000) + 300, nonce: await start() };
    assert.equal((await link({ action: "link", credential: "invalid-token" })).status, 400);
    sessionId = "otp-b";
    assert.equal((await link({ action: "link", credential: "good-token" })).status, 400);
    sessionId = "otp-a";
    assert.equal((await link({ action: "link", credential: "good-token" })).status, 200);
    assert.equal((await link({ action: "link", credential: "good-token" })).status, 400);
    let profile = await (await getProfile()).json();
    assert.ok(profile.emailVerifiedAt);
    assert.equal(profile.newsletter, false);
    assert.equal(profile.googleSubject, undefined);
    assert.equal((await newsletter()).status, 200);
    activeUser = second;
    claims.nonce = await start();
    assert.equal((await link({ action: "link", credential: "good-token" })).status, 409);
    activeUser = first;
    claims = { ...claims, email: "mailbox@example.test", nonce: await start() };
    assert.equal((await (await link({ action: "link", credential: "good-token" })).json()).emailProofRequired, true);
    assert.equal((await (await getProfile()).json()).email, "fixture@gmail.com");
    assert.equal((await link({ action: "confirm", code: mailCode })).status, 200);
    assert.equal((await link({ action: "confirm", code: mailCode })).status, 400);
    profile = await (await getProfile()).json();
    assert.equal(profile.email, "mailbox@example.test");
    assert.equal(profile.newsletter, false);
    assert.equal((await newsletter()).status, 200);
    assert.equal((await unsubscribe(request("/api/newsletter", undefined, { method: "DELETE" }))).status, 200);
    assert.equal((await putProfile(request("/api/profile/account", { newsletter: true }, { method: "PUT" }))).status, 200);
    assert.equal((await putProfile(request("/api/profile/account", {
      email: "replacement@example.test", emailVerifiedAt: new Date(), googleSubject: "forged",
    }, { method: "PUT" }))).status, 200);
    assert.equal((await newsletter()).status, 409);
    assert.equal((await (await getProfile()).json()).emailVerifiedAt, null);
  });
});

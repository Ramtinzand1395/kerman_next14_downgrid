import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import ts from "typescript";

const require = createRequire(import.meta.url);

function loadApplication(mocks) {
  const modules = new Map();
  function load(path) {
    const absolute = resolve(path);
    const filename = [absolute + ".ts", resolve(absolute, "index.ts")].find((candidate) => existsSync(candidate));
    assert.ok(filename, path);
    if (modules.has(filename)) return modules.get(filename).exports;
    const module = { exports: {} };
    modules.set(filename, module);
    const code = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    new Function("require", "module", "exports", code)((name) => {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      if (name.includes("nextauth]/options")) return { authOptions: {} };
      if (name.startsWith("@/")) return load(name.slice(2));
      if (name.startsWith(".")) return load(resolve(dirname(filename), name));
      return createRequire(pathToFileURL(filename))(name);
    }, module, module.exports);
    return module.exports;
  }
  return load;
}

test("customer support, verified email and wallet against an isolated MongoDB replica set", {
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
  process.env.ZARINPAL_MERCHANT_ID = randomUUID();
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
  const Wallet = load("model/Loyalty Club/Wallet").default;
  const Ledger = load("model/Loyalty Club/WalletTransaction").default;
  const TempPayment = load("model/TempPayment").default;
  const SupportMessage = load("model/SupportMessage").default;
  const SupportConversation = load("model/SupportConversation").default;
  await Promise.all([User, Order, Wallet, Ledger, TempPayment, SupportConversation, SupportMessage].map((model) => model.init()));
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
    const { POST: google } = load("app/api/profile/account/google-email/route");
    const { POST: subscribe, DELETE: unsubscribe } = load("app/api/newsletter/route");
    const { GET: getProfile, PUT: putProfile } = load("app/api/profile/account/route");
    const link = (data, options) => google(request("/api/profile/account/google-email", data, options));
    const newsletter = () => subscribe(request("/api/newsletter", { subscribe: true }));
    const audit = (...args) => JSON.parse(execFileSync(process.execPath, ["scripts/audit-email-identities.mjs", ...args], {
      env: { ...process.env, MONGODB_URI: uri }, encoding: "utf8",
    }));
    assert.equal(audit().legacyEmailDuplicateGroups, 1);
    assert.equal((await link({ action: "start" })).status, 503);
    audit("--apply");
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

  await t.test("wallet recovers timeouts, verified settlement crashes and repeated callbacks", async (walletTest) => {
    const { POST } = load("app/api/wallet/charge/route");
    const { verifyWalletCharge } = load("lib/loyalty/wallet-charge-callback");
    const wallet = await Wallet.create({ user: first._id, balance: 0 });
    const legacy = await Ledger.create({ wallet: wallet._id, user: first._id, type: "charge", amount: 25_000, idempotencyKey: "legacy" });
    await assert.rejects(TempPayment.create({
      userId: first._id, gatewayAmount: 250_000, walletTransaction: legacy._id, purpose: "wallet_charge",
    }), /authority.*required/);
    await Ledger.collection.updateOne({ _id: legacy._id }, { $set: { updatedAt: new Date(0) } });
    const dryRun = JSON.parse(execFileSync(process.execPath, ["scripts/reconcile-wallet-charge-orphans.mjs"], {
      env: { ...process.env, MONGODB_URI: uri }, encoding: "utf8",
    }));
    assert.equal(dryRun.counts.legacyPendingWithoutAuthority, 1);
    assert.equal((await Ledger.findById(legacy._id)).status, "pending");

    const testFetch = globalThis.fetch;
    walletTest.after(() => { globalThis.fetch = testFetch; });
    let requestMode = "timeout", verifyMode = "success", requestCalls = 0, verifyCalls = 0;
    let authority = "A" + "1".repeat(35);
    globalThis.fetch = async (url, init) => {
      const gateway = new URL(url);
      assert.equal(gateway.origin, "https://payment.zarinpal.com");
      const body = JSON.parse(init.body);
      assert.equal(body.merchant_id, process.env.ZARINPAL_MERCHANT_ID);
      assert.equal(body.amount, 250_000);
      assert.ok(init.signal instanceof AbortSignal);
      if (gateway.pathname.endsWith("/request.json")) {
        requestCalls++;
        assert.equal(body.callback_url, "https://shop.example.test/api/payment-zarinpal/verify");
        if (requestMode === "timeout") throw new DOMException("timed out", "TimeoutError");
        if (requestMode === "reject") return Response.json({ errors: { code: -12 } });
        return Response.json({ data: { code: 100, authority } });
      }
      verifyCalls++;
      assert.equal(body.authority, authority);
      if (verifyMode === "failure") return Response.json({ errors: { code: -51 } });
      return Response.json({ data: { code: verifyCalls === 1 ? 100 : 101, ref_id: 123 } });
    };
    const initiate = (requestId, amount = 25_000) => POST(request("/api/wallet/charge", { requestId, amount }));
    const requestId = randomUUID();
    const merchant = process.env.ZARINPAL_MERCHANT_ID;
    process.env.ZARINPAL_MERCHANT_ID = "invalid-merchant";
    assert.equal((await initiate(requestId)).status, 503);
    process.env.ZARINPAL_MERCHANT_ID = merchant;
    assert.equal(requestCalls, 0);
    assert.equal((await initiate(requestId)).status, 502);
    requestMode = "success";
    const concurrent = await Promise.all([initiate(requestId), initiate(requestId)]);
    assert.ok(concurrent.some((response) => response.status === 200));
    assert.equal(requestCalls, 2);
    assert.equal((await initiate(requestId)).status, 200);
    assert.equal((await initiate(requestId, 30_000)).status, 409);
    assert.equal((await TempPayment.findOne({ authority })).gatewayAmount, 250_000);
    assert.equal(await verifyWalletCharge(authority, "NOK"), "cancelled");
    assert.equal(verifyCalls, 0);

    await Wallet.deleteOne({ _id: wallet._id });
    assert.equal(await verifyWalletCharge(authority, "OK"), "pending");
    await Wallet.create({ _id: wallet._id, user: first._id, balance: 0 });
    assert.deepEqual(await Promise.all([verifyWalletCharge(authority, "OK"), verifyWalletCharge(authority, "OK")]), ["success", "success"]);
    assert.equal(await verifyWalletCharge(authority, "NOK"), "success");
    assert.equal((await Wallet.findById(wallet._id)).balance, 25_000);
    assert.equal(await Ledger.countDocuments({ "gateway.authority": authority, status: "completed" }), 1);
    assert.equal(await Order.countDocuments({}), 0);
    assert.equal((await User.findById(first._id)).totalPurchase, 0);

    authority = "A" + "3".repeat(35);
    const interruptedId = randomUUID();
    const createTemp = TempPayment.create;
    TempPayment.create = async () => { throw new Error("injected write failure"); };
    try {
      assert.equal((await initiate(interruptedId)).status, 503);
    } finally {
      TempPayment.create = createTemp;
    }
    const interrupted = await Ledger.findOne({ idempotencyKey: "charge:v2:" + first._id + ":" + interruptedId });
    assert.equal(interrupted.gateway.authority, null);
    assert.equal(await TempPayment.exists({ authority }), null);
    assert.equal((await initiate(interruptedId)).status, 409);
    await Ledger.updateOne({ _id: interrupted._id }, { $set: { "chargeInitiation.leaseUntil": new Date(0) } });
    authority = "A" + "4".repeat(35);
    assert.equal((await initiate(interruptedId)).status, 200);

    activeUser = second;
    requestMode = "reject";
    assert.equal((await initiate(randomUUID())).status, 502);
    requestMode = "success";
    authority = "A" + "2".repeat(35);
    assert.equal((await initiate(randomUUID())).status, 200);
    verifyMode = "failure";
    assert.equal(await verifyWalletCharge(authority, "OK"), "failed");
    assert.equal((await Wallet.findById(wallet._id)).balance, 25_000);
    assert.equal((await Wallet.findOne({ user: second._id })).balance, 0);
    activeUser = first;
  });

  await t.test("apiFetch distinguishes a server response from a failed network request", async (fetchTest) => {
    const { apiFetch } = load("lib/loyalty/ui");
    const restoreFetch = globalThis.fetch;
    fetchTest.after(() => { globalThis.fetch = restoreFetch; });
    globalThis.fetch = async () => new Response("<html>gateway error</html>", { status: 503 });
    assert.equal((await apiFetch("/api/wallet")).errorKind, "server");
    globalThis.fetch = async () => { throw new TypeError("network"); };
    assert.equal((await apiFetch("/api/wallet")).errorKind, "network");
  });
});

import test from "node:test";
import assert from "node:assert/strict";
import send from "./helpers/CustomerSms.ts";
import { readFileSync } from "node:fs";
import ts from "typescript";

test("provider acceptance requires a receipt and uncertain responses are not marked safe for automatic retry", async (t) => {
  const previous = process.env.MELIPAYAMAK_SHARED_URL;
  process.env.MELIPAYAMAK_SHARED_URL = "https://example.invalid/sms";
  t.after(() => {
    if (previous === undefined) delete process.env.MELIPAYAMAK_SHARED_URL;
    else process.env.MELIPAYAMAK_SHARED_URL = previous;
  });
  const mock = t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ recId: "1234567890" })));
  const payload = { bodyId: 123, to: "09123456789", args: ["secret"] };
  const accepted = await send(payload);
  assert.equal(accepted.outcome, "sent");
  assert.equal(accepted.providerId, "1234567890");
  assert.equal(accepted.retryable, false);
  mock.mock.mockImplementation(async () => new Response(JSON.stringify({ recId: 0, status: "secret" })));
  const rejected = await send(payload);
  assert.equal(rejected.outcome, "failed");
  assert.equal(rejected.retryable, true);
  assert.doesNotMatch(JSON.stringify(rejected), /secret/);
  mock.mock.mockImplementation(async () => { throw new Error("secret"); });
  const uncertain = await send(payload);
  assert.equal(uncertain.outcome, "unknown");
  assert.equal(uncertain.retryable, false);
  assert.doesNotMatch(JSON.stringify(uncertain), /secret/);
});

test("administrator can resend the original payload for every completed status without an attempt cap", async () => {
  const service = { exports: {} };
  const code = ts.transpileModule(readFileSync(new URL("./lib/sms/business.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const id = "b".repeat(24);
  const original = { bodyId: 577166, destination: "09123456789", args: ["original-order", "350000"] };
  const originalTime = new Date("2026-01-01T10:00:00Z");
  let row;
  const sent = [];
  const model = {
    findOne(filter) {
      return { select: () => ({ lean: async () => row.attempts === filter.attempts ? structuredClone(row) : null }) };
    },
    findOneAndUpdate(filter, update) {
      if (update.$inc) {
        return { select: async () => {
          if (row.attempts !== filter.attempts || row.status !== filter.status) return null;
          Object.assign(row, update.$set);
          row.attempts++;
          return structuredClone(row);
        } };
      }
      row.status = update.$set.status;
      row.providerId = update.$set.providerId;
      row.attemptHistory.at(-1).status = row.status;
      return row;
    },
  };
  new Function("require", "module", "exports", code)(name => {
    if (name === "@/model/BusinessSmsEvent") return model;
    if (name === "@/helpers/CustomerSms") return async input => {
      sent.push(input);
      return { outcome: "sent", providerId: "1234567890", status: 200, retryable: false, errorCode: null };
    };
    throw new Error(name);
  }, service, service.exports);
  const { retryBusinessSms, canResendSms } = service.exports;
  for (const status of ["sent", "delivered", "failed", "unknown", "pending", "sending"]) {
    const attempts = status === "pending" ? 0 : 7;
    row = { _id: id, eventKey: "event:" + id, eventType: "PRODUCT_ORDER_CREATED", ...original,
      status, attempts, attemptedAt: originalTime, updatedAt: originalTime, providerId: "old-receipt",
      attemptHistory: [] };
    assert.equal(canResendSms(row), true, status);
    const before = sent.length;
    const [first, duplicate] = await Promise.all([
      retryBusinessSms(id, attempts, "admin"),
      retryBusinessSms(id, attempts, "admin"),
    ]);
    assert.equal(first.state, "sent");
    assert.equal(duplicate, null);
    assert.equal(sent.length, before + 1);
    assert.deepEqual(sent.at(-1), { bodyId: original.bodyId, to: original.destination, args: original.args });
    assert.equal(row.attempts, attempts + 1);
    assert.equal(row.attemptHistory.at(-1).actorId, "admin");
    if (attempts > 0) assert.equal(row.attemptHistory[0].providerId, "old-receipt");
  }
  assert.equal(canResendSms({ ...original, status: "sent", eventType: "OTP" }), false);
  assert.equal(canResendSms({ ...original, status: "sent", bodyId: 401950 }), false);
  assert.equal(canResendSms({ ...original, status: "sent", sensitive: true }), false);
  assert.equal(canResendSms({ ...original, status: "sent", args: undefined }), false);
  assert.equal(canResendSms({ ...original, status: "sending", attemptedAt: new Date() }), false);
});

test("OTP arguments are never written to the business SMS record", async () => {
  const writes = [];
  let sent;
  const service = { exports: {} };
  const code = ts.transpileModule(readFileSync(new URL("./lib/sms/business.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const id = "a".repeat(24);
  const model = {
    findOneAndUpdate(filter, update) {
      writes.push({ filter, update });
      if (update.$setOnInsert) return { _id: id, status: "pending" };
      if (update.$inc) return { select: async () => ({ _id: id, destination: "09123456789", args: [] }) };
      return { eventKey: "OTP:" + id, status: "sent", providerStatus: 200 };
    },
  };
  new Function("require", "module", "exports", code)(name => {
    if (name === "@/model/BusinessSmsEvent") return model;
    if (name === "@/helpers/CustomerSms") return async input => {
      sent = input;
      return { outcome: "sent", providerId: "1234567890", status: 200, retryable: false, errorCode: null };
    };
    throw new Error(name);
  }, service, service.exports);
  const result = await service.exports.deliverBusinessSms({
    eventKey: "OTP:" + id, eventType: "OTP", entityType: "Otp", entityId: id,
    sensitive: true, bodyId: 401950, to: "09123456789", args: ["67890"],
  });
  assert.equal(result.state, "sent");
  assert.deepEqual(sent.args, ["67890"]);
  assert.deepEqual(writes[0].update.$setOnInsert.args, []);
  assert.doesNotMatch(JSON.stringify(writes), /"67890"/);
  assert.equal(writes[1].filter.attempts, 0);
  assert.equal(writes[2].update.$set.retryable, false);
});

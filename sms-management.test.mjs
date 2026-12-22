import test from "node:test";
import assert from "node:assert/strict";
import send from "./helpers/CustomerSms.ts";
import { readFileSync } from "node:fs";
import ts from "typescript";

test("provider acceptance requires a receipt and uncertain responses cannot be retried", async (t) => {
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

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import ts from "typescript";
import moment from "moment-jalaali";
import mongoose from "mongoose";

const compile = async (path) => ts.transpileModule(await readFile(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText;
const compiled = await compile("app/api/profile/account/route.ts");
const emailCompiled = await compile("lib/account-email.ts");

function harness({ authenticated = true, found = true, recent = true } = {}) {
  const calls = [];
  const user = { _id: "user-id", username: "User", mobile: "09123456789", email: "user@example.test",
    birthday: new Date("2000-03-20"), newsletter: false, nationalCode: "legacy-private-value" };
  const document = (fields) => {
    const selected = Object.fromEntries(Object.entries(user).filter(([key]) => fields.includes(key) || fields.includes("+" + key)));
    return found ? { ...selected, toObject: () => selected } : null;
  };
  const models = {
    findOne(filter) {
      const call = { kind: "read", filter };
      calls.push(call);
      return { select(fields) { call.projection = fields; return document(fields.split(" ")); } };
    },
    findOneAndUpdate(filter, update, options) {
      calls.push({ kind: "write", filter, update, options });
      Object.assign(user, update.$set);
      for (const field of Object.keys(update.$unset)) delete user[field];
      return { select: (fields) => document(fields.split(" ")) };
    },
  };
  const email = { exports: {} };
  vm.runInNewContext(emailCompiled, { exports: email.exports, Date, URL, process: { env: {} },
    require(name) {
      if (name === "next-auth/jwt") return { getToken: async () => recent ? { id: user._id, mobileAuthId: "recent-session", mobileAuthAt: Date.now() } : null };
      if (name === "@/lib/baseUrl") return { getSiteUrl: () => "https://example.test" };
      throw new Error(name);
    },
  });
  const mocks = {
    "@/lib/mongodb": async () => {}, "@/model/User": models, "@/lib/account-email": email.exports,
    "next-auth": { getServerSession: async () => authenticated ? { user: { mobile: user.mobile } } : null },
    "../../auth/[...nextauth]/options": { authOptions: {} },
    "moment-jalaali": moment,
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
  };
  const module = { exports: {} };
  vm.runInNewContext(compiled, { exports: module.exports, console,
    require: (name) => { assert.ok(Object.hasOwn(mocks, name), name); return mocks[name]; } });
  return { ...module.exports, calls };
}
const request = (data) => new Request("https://example.test/api/profile/account", { method: "PUT", headers: { Origin: "https://example.test" }, body: JSON.stringify(data) });

test("profile GET returns public account fields without legacy identity data", async () => {
  const { GET, calls } = harness();
  const response = await GET();
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.username, "User");
  assert.equal(body.birthday, "۱۳۷۹-۰۱-۰۱");
  assert.equal(Object.hasOwn(body, "nationalCode"), false);
  assert.equal(calls[0].filter.mobile, "09123456789");
  assert.ok(!calls[0].projection.split(" ").includes("nationalCode"));
});

test("profile PUT ignores old clients' identity fields and preserves supported edits", async () => {
  const { PUT, calls } = harness();
  const response = await PUT(request({ username: "Updated", email: "new@example.test", gender: "مرد",
    birthday: "۱۳۷۹-۰۱-۰۱", newsletter: false, emailVerifiedAt: "forged", googleSubject: "forged", nationalCode: "do-not-save", role: "superadmin" }));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.user.username, "Updated");
  assert.equal(body.user.newsletter, false);
  const write = calls.find((call) => call.kind === "write");
  assert.equal(write.update.$set.birthday, "2000-03-20");
  assert.equal(Object.hasOwn(write.update.$set, "nationalCode"), false);
  assert.equal(Object.hasOwn(write.update.$set, "role"), false);
  assert.equal(Object.hasOwn(write.update.$set, "emailVerifiedAt"), false);
  assert.equal(write.update.$unset.emailVerifiedAt, 1);
  assert.equal(write.update.$unset.googleSubject, 1);
  assert.equal(Object.hasOwn(body.user, "nationalCode"), false);
  assert.equal(write.options.returnDocument, "after");
});

test("profile endpoints still require login and handle missing users", async () => {
  const guest = harness({ authenticated: false });
  assert.equal((await guest.GET()).status, 401);
  assert.equal((await guest.PUT(request({}))).status, 401);
  assert.equal(guest.calls.length, 0);
  const missing = harness({ found: false });
  assert.equal((await missing.GET()).status, 404);
  assert.equal((await missing.PUT(request({ username: "Updated" }))).status, 404);
});

test("newsletter opt-in needs existing verification and changing email needs a recent OTP", async () => {
  const signedIn = harness({ recent: false });
  const newsletter = await signedIn.PUT(request({ newsletter: true, emailVerifiedAt: "forged" }));
  assert.equal(newsletter.status, 409);
  const replacement = await signedIn.PUT(request({ email: "elsewhere@example.test" }));
  assert.equal(replacement.status, 403);
  assert.equal((await replacement.json()).code, "RECENT_MOBILE_AUTH_REQUIRED");
  assert.equal(signedIn.calls.some((call) => call.kind === "write"), false);
});

test("User schema cannot persist removed identity fields", async () => {
  const module = { exports: {} };
  vm.runInNewContext(await compile("model/User.ts"), { exports: module.exports,
    require: (name) => {
      if (name === "mongoose") return mongoose;
      if (name === "@/types/loyalty") return { VIP_TIERS: [] };
      throw new Error(`Unexpected dependency: ${name}`);
    } });
  const User = module.exports.default;
  const user = new User({ mobile: "09123456789", nationalCode: "do-not-save" });
  assert.equal(User.schema.path("nationalCode"), undefined);
  assert.equal(Object.hasOwn(user.toObject(), "nationalCode"), false);
});

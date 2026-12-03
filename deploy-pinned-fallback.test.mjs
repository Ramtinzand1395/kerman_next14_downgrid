import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { compiledPublicSettings, fingerprint, validatePaymentDrain, validateRuntimeValues } from "./scripts/verify-pinned-fallback.mjs";

const windows = process.platform === "win32";
const bash = windows ? join(process.env.ProgramFiles || "C:/Program Files", "Git", "bin", "bash.exe") : "bash";
test("pinned and automatic deployment, rollback, and backup retention use isolated fixtures", {
  skip: windows && !existsSync(bash), timeout: 180_000,
}, () => {
  const result = spawnSync(bash, ["scripts/tests/deploy-pinned-fallback.sh"], {
    encoding: "utf8", env: { ...process.env, ...(windows ? { MSYS: "winsymlinks:sys" } : {}) },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /scenarios passed/);
});

test("compiled public settings and artifact content are checked independently", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pinned-verifier-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of [".next/cache", ".next/server/app", "public", "node_modules"]) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  const page = join(root, ".next/server/app/page.html");
  const canonical = '<link href="https://kermanatari.ir/page" rel="canonical">';
  writeFileSync(page, canonical + "https://www.googletagmanager.com/gtag/js?id=G-SYNTHETIC");
  const approval = { publicBuild: { siteOrigin: "https://kermanatari.ir", baseUrl: "", analyticsId: "G-SYNTHETIC" } };
  compiledPublicSettings(root, approval);
  assert.throws(() => compiledPublicSettings(root, { publicBuild: { analyticsId: "" } }), /compiled public settings/);
  const before = fingerprint(root);
  writeFileSync(join(root, ".next/cache/image"), "runtime image cache");
  assert.equal(fingerprint(root), before);
  writeFileSync(join(root, "node_modules/dependency"), "unexpected dependency contents");
  assert.notEqual(fingerprint(root), before);
  writeFileSync(page, canonical.replace("kermanatari.ir", "staging.example.test"));
  assert.throws(() => compiledPublicSettings(root, approval), /compiled canonical origin/);
});

test("protected runtime and public inputs fail closed without including their values", () => {
  const approval = { unresolvedPayments: 0, publicBuild: { siteOrigin: "https://kermanatari.ir", baseUrl: "", analyticsId: "" } };
  const env = {
    SITE_URL: "https://kermanatari.ir", NEXTAUTH_URL: "https://kermanatari.ir",
    HYBRID_CHECKOUT_ENABLED: "false", MONGODB_URI: "mongodb://private-credential",
    NEXTAUTH_SECRET: "private-secret", ZARINPAL_MERCHANT_ID: "private-merchant",
  };
  validateRuntimeValues(env, approval, "3000");
  assert.throws(() => validateRuntimeValues(env, approval, "3000", "true"), /protected production runtime values/);
  validateRuntimeValues({ ...env, HYBRID_CHECKOUT_ENABLED: "true" }, approval, "3000", "true");
  for (const changes of [{ HYBRID_CHECKOUT_ENABLED: "true" }, { MONGODB_URI: "private-credential" },
    { NEXTAUTH_URL: "https://unapproved.example.test" }, { NEXT_PUBLIC_GA_MEASUREMENT_ID: "G-STALE" }, { PORT: "3100" }]) {
    assert.throws(() => validateRuntimeValues({ ...env, ...changes }, approval, "3000"), (error) => {
      assert.doesNotMatch(error.message, /private-|unapproved|G-STALE|3100/);
      return true;
    });
  }
  const historicalPaymentReview = { tempPaymentIds: ["1".repeat(24)], walletChargeIds: ["2".repeat(24)] };
  const held = { publicBuild: approval.publicBuild, historicalPaymentReview,
    reviewReference: "review/legacy-payments", liveUnresolvedPayments: 0, legacyPaymentWritersFenced: true };
  assert.deepEqual(validatePaymentDrain(held), historicalPaymentReview);
  for (const changes of [{ liveUnresolvedPayments: 1 }, { legacyPaymentWritersFenced: false }, { unresolvedPayments: 0 },
    { historicalPaymentReview: { ...historicalPaymentReview, tempPaymentIds: ["x"] } }]) {
    assert.throws(() => validatePaymentDrain({ ...held, ...changes }));
  }
  assert.throws(() => validateRuntimeValues(env, held, "3000"), /approved historical review scope/);
  validateRuntimeValues({ ...env, HISTORICAL_PAYMENT_REVIEW: JSON.stringify(historicalPaymentReview) }, held, "3000");
  assert.throws(() => validateRuntimeValues({ ...env, HYBRID_CHECKOUT_ENABLED: "true" }, held, "3000", "true"),
    /approved historical review scope/);
  validateRuntimeValues({ ...env, HYBRID_CHECKOUT_ENABLED: "true", HISTORICAL_PAYMENT_REVIEW: JSON.stringify(historicalPaymentReview) },
    held, "3000", "true");
});

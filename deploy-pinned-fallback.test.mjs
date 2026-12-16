import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { classifyRelease, compiledPublicSettings, fingerprint, renderedPublicSettings, validatePaymentDrain, validateRuntimeValues } from "./scripts/verify-pinned-fallback.mjs";
import { checkCompatibilityApproval, validateCompatibilityEvidence, verifyCompatibilityDiff } from "./scripts/verify-auto-compatibility.mjs";

const windows = process.platform === "win32";
const bash = windows ? join(process.env.ProgramFiles || "C:/Program Files", "Git", "bin", "bash.exe") : "bash";
test("linked-payment compatibility admits ordinary application changes and flags sensitive changes", (t) => {
  const repo = mkdtempSync(join(tmpdir(), "compatibility-diff-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const commit = () => {
    git("add", ".");
    git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  const write = (file, source) => {
    const target = join(repo, file);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, source);
  };
  const compilerRoot = process.cwd();
  const classify = (from, to, initial = false) => verifyCompatibilityDiff(repo, from, to, { initial, compilerRoot });
  write("app/api/payment-zarinpal/verify/route.ts", 'export { settle } from "@/lib/settlement-helper";');
  write("lib/settlement-helper.ts", "export const settle = () => true;");
  write("model/Loyalty Club/Wallet.ts", "export default {};");
  write("lib/appointments/availability.ts", "export const available = () => true;");
  write("app/page.tsx", 'import { available } from "@/lib/appointments/availability"; export default function Page() { return <div>{available()}</div>; }');
  write("app/api/admin/catalog/route.ts", "export const GET = () => Response.json([]);");
  const baseline = commit();
  write("scripts/deploy-vps.sh", "reviewed bootstrap");
  const policy = commit();
  classify(baseline, policy, true);
  assert.throws(() => classify(baseline, policy), /supervised/);
  write("components/Catalog.tsx", "export const Catalog = () => <div>Catalog</div>;");
  write("app/page.tsx", 'import { available } from "@/lib/appointments/availability"; import { Catalog } from "@/components/Catalog"; export default function Page() { return available() ? <Catalog/> : null; }');
  write("app/sitemap.ts", "export default function sitemap() { return []; }");
  write("app/api/admin/catalog/route.ts", 'export const GET = () => Response.json(["catalog"]);');
  write("app/api/catalog/route.ts", "export const GET = () => Response.json([]);");
  write("app/globals.css", "body { color: black; }");
  write("docs/guide.md", "docs");
  write("public/banner.webp", "asset");
  const ordinary = commit();
  classify(policy, ordinary);
  assert.equal(classifyRelease(repo, policy, ordinary), "ordinary");
  for (const [file, source] of [
    ["app/api/payment-zarinpal/verify/route.ts", "export const GET = () => Response.json(false);"],
    ["lib/settlement-helper.ts", "export const settle = () => false;"],
    ["app/api/catalog/route.ts", 'export const POST = () => import("@/model/Loyalty Club/Wallet");'],
    ["app/api/catalog/route.ts", 'export const POST = (db) => db.collection("wallettransactions").deleteMany({});'],
    ["app/api/catalog/route.ts", 'export const POST = (db) => db.renameCollection("products", "oldProducts");'],
    ["model/Loyalty Club/Wallet.ts", "export default { changed: true };"],
    ["scripts/migrate-wallet.mjs", "export {};"],
    ["middleware.ts", "export {};"],
    ["package-lock.json", "{}"],
    ["scripts/deploy-vps.sh", "unreviewed"],
  ]) {
    write(file, source);
    const changed = commit();
    assert.throws(() => classify(policy, changed), /supervised/, file);
    if (file.includes("payment-zarinpal") || file.includes("migrate-wallet")
      || file.endsWith("/Wallet.ts") || source.includes("renameCollection")) {
      assert.equal(classifyRelease(repo, ordinary, changed), "financial", file);
    }
    git("reset", "--hard", ordinary);
  }
  const blob = git("rev-parse", "HEAD:public/banner.webp");
  git("update-index", "--add", "--cacheinfo", `120000,${blob},public/linked.webp`);
  git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "symlink");
  assert.throws(() => classify(policy, git("rev-parse", "HEAD")), /supervised/);
  git("reset", "--hard", ordinary);
  write("model/StorefrontCampaign.ts", "export default {};");
  write("app/api/admin/products/price/route.ts", "export const PATCH = () => Response.json({ price: 42 });");
  assert.equal(classifyRelease(repo, ordinary, commit()), "ordinary");
  write("lib/checkout-pricing.ts", "export const amount = () => 42;");
  assert.equal(classifyRelease(repo, ordinary, commit()), "financial");
});

test("compatibility approval is bound to the existing build and restart evidence", (t) => {
  const baseline = "a".repeat(40);
  const acceptance = "acceptance/approved";
  const approval = {
    baselineSha: baseline,
    buildId: "existing-build",
    acceptanceReference: acceptance,
    reconciliationReference: "payment/open-case",
    restartEvidenceReference: "restart/evidence",
    hybridEnabled: true,
    currentDatabaseReadVerified: true,
  };
  validateCompatibilityEvidence(approval, "existing-build", baseline, acceptance);
  assert.throws(() => validateCompatibilityEvidence(approval, "another-build", baseline, acceptance), /Incomplete/);
  assert.throws(() => validateCompatibilityEvidence(approval, "existing-build", baseline, "acceptance/other"), /Incomplete/);
  assert.throws(() => validateCompatibilityEvidence({ ...approval, currentDatabaseReadVerified: false },
    "existing-build", baseline, acceptance), /Incomplete/);
  if (!windows) {
    const dir = mkdtempSync(join(tmpdir(), "compatibility-approval-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, ".next"));
    writeFileSync(join(dir, ".next", "BUILD_ID"), "existing-build\n");
    const file = join(dir, "auto-compatibility.json");
    writeFileSync(file, JSON.stringify(approval), { mode: 0o600 });
    checkCompatibilityApproval(file, dir, baseline, acceptance);
  }
});

test("manual prepared deployment, rollback, and retention use isolated fixtures", {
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
  writeFileSync(join(root, ".next/prerender-manifest.json"), JSON.stringify({ routes: { "/": {} } }));
  const page = join(root, ".next/server/app/index.html");
  const canonical = '<link href="https://kermanatari.ir/" rel="canonical">';
  writeFileSync(page, canonical + "https://www.googletagmanager.com/gtag/js?id=G-SYNTHETIC");
  const approval = { publicBuild: { siteOrigin: "https://kermanatari.ir", baseUrl: "", analyticsId: "G-SYNTHETIC" } };
  compiledPublicSettings(root, approval);
  assert.throws(() => compiledPublicSettings(root, { publicBuild: { analyticsId: "" } }), /homepage analytics/);
  const before = fingerprint(root);
  writeFileSync(join(root, ".next/cache/image"), "runtime image cache");
  assert.equal(fingerprint(root), before);
  writeFileSync(join(root, "node_modules/dependency"), "unexpected dependency contents");
  assert.notEqual(fingerprint(root), before);
  writeFileSync(page, canonical.replace("kermanatari.ir", "staging.example.test"));
  assert.throws(() => compiledPublicSettings(root, approval), /homepage canonical/);
  rmSync(page);
  assert.throws(() => compiledPublicSettings(root, approval), /index\.html/);
});

test("a dynamic homepage uses the prerender manifest, client analytics, and the rendered response", (t) => {
  const root = mkdtempSync(join(tmpdir(), "dynamic-release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of [".next/static/chunks", ".next/server/app"]) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, ".next/prerender-manifest.json"), JSON.stringify({ routes: { "/about": {} } }));
  writeFileSync(join(root, ".next/server/app/about.html"), '<link href="https://kermanatari.ir/about" rel="canonical">');
  const chunk = join(root, ".next/static/chunks/app.js");
  const analyticsId = "G-SYNTHETIC";
  const approval = { publicBuild: { analyticsId } };
  writeFileSync(chunk, 'const id = "G-STALE";');
  assert.throws(() => compiledPublicSettings(root, approval), /compiled dynamic analytics/);
  writeFileSync(chunk, 'const id = "G-SYNTHETIC";');
  compiledPublicSettings(root, approval);
  compiledPublicSettings(root, { publicBuild: { analyticsId: "" } });

  const canonical = "<link rel='canonical' href='https://kermanatari.ir/'>";
  const analytics = `<script src="https://www.googletagmanager.com/gtag/js?id=${analyticsId}"></script>`;
  renderedPublicSettings(canonical + analytics, analyticsId);
  renderedPublicSettings(canonical, "");
  for (const href of ["https://staging.example.test/", "https://kermanatari.ir/about", "https://kermanatari.ir/?preview=1"]) {
    assert.throws(() => renderedPublicSettings(canonical.replace("https://kermanatari.ir/", href) + analytics, analyticsId),
      /homepage canonical/);
  }
  assert.throws(() => renderedPublicSettings(analytics, analyticsId), /homepage canonical/);
  assert.throws(() => renderedPublicSettings(canonical, analyticsId), /homepage analytics/);
  assert.throws(() => renderedPublicSettings(canonical + analytics, ""), /homepage analytics/);
  assert.throws(() => renderedPublicSettings(canonical + analytics + analytics.replace(analyticsId, "G-STALE"), analyticsId),
    /homepage analytics/);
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

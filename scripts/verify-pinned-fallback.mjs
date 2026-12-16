#!/usr/bin/env node
// This verifier reads local files only. Avoid including exception details in output.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { parseHistoricalPaymentReview } from "../lib/historical-payment-review.mjs";

const origin = "https://kermanatari.ir";
const sha = /^[0-9a-f]{40}$/;
class FailedCheck extends Error {}
function requireCheck(ok, message) {
  if (!ok) throw new FailedCheck(message);
}
const inside = (file, root) => file.startsWith(root + path.sep);
const real = fs.realpathSync;
const git = (root, ...args) => execFileSync("git", ["-C", root, ...args], {
  encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
}).trim();

function artifactAt(root, rollbackSha) {
  requireCheck(sha.test(rollbackSha), "rollback SHA");
  const expected = path.join(path.resolve(root), "rollback-artifacts", rollbackSha);
  requireCheck(real(expected) === expected && fs.statSync(expected).isDirectory(), "artifact path");
  requireCheck(git(expected, "rev-parse", "--show-toplevel") === expected, "artifact worktree");
  requireCheck(git(expected, "rev-parse", "HEAD") === rollbackSha, "artifact SHA");
  requireCheck(!git(expected, "status", "--porcelain", "--untracked-files=all"), "artifact worktree dirty");
  for (const file of [".next/BUILD_ID", ".next/required-server-files.json", ".next/server/pages/_error.js",
    "ecosystem.config.cjs", "node_modules/next/dist/bin/next", "node_modules/next/package.json",
    "node_modules/@next/env/package.json", "node_modules/mongoose/package.json"]) {
    const target = path.join(expected, file);
    requireCheck(fs.statSync(target).isFile() && fs.statSync(target).size > 0 && inside(real(target), expected), "required build files");
  }
  requireCheck(fs.readdirSync(path.join(expected, ".next/static/chunks")).some((file) => /^webpack-.*\.js$/.test(file)),
    "required webpack asset");
  const locked = JSON.parse(fs.readFileSync(path.join(expected, "package-lock.json"), "utf8"));
  const next = JSON.parse(fs.readFileSync(path.join(expected, "node_modules/next/package.json"), "utf8"));
  requireCheck(next.version === locked.packages["node_modules/next"].version, "installed Next.js version");
  const required = JSON.parse(fs.readFileSync(path.join(expected, ".next/required-server-files.json"), "utf8"));
  requireCheck(Array.isArray(required.files) && required.files.length > 0 && required.files.every((file) => {
    const target = path.resolve(expected, file);
    return inside(target, expected) && inside(real(target), expected) && fs.statSync(target).isFile();
  }), "Next.js runtime manifest files");
  return expected;
}

export function fingerprint(artifact) {
  const hash = createHash("sha256");
  const buffer = Buffer.alloc(1024 * 1024);
  function walk(relative) {
    if (relative === ".next/cache") return; // Runtime image and build cache.
    const file = path.join(artifact, relative);
    const info = fs.lstatSync(file);
    hash.update(JSON.stringify([relative, info.mode & 0o777, info.isDirectory() ? "dir" : info.isSymbolicLink() ? "link" : info.size]) + "\n");
    if (info.isDirectory()) {
      for (const entry of fs.readdirSync(file).sort()) walk(relative + "/" + entry);
    } else if (info.isSymbolicLink()) {
      requireCheck(inside(real(file), artifact), "artifact contains an external link");
      hash.update(JSON.stringify(fs.readlinkSync(file)) + "\n");
    } else {
      requireCheck(info.isFile(), "artifact contains an unsupported file");
      const fd = fs.openSync(file, "r");
      try {
        let count;
        while ((count = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, count));
      } finally { fs.closeSync(fd); }
    }
  }
  for (const dir of [".next", "node_modules", "public"]) walk(dir);
  return hash.digest("hex");
}

function protectedFile(file) {
  const st = fs.lstatSync(file);
  requireCheck(st.isFile() && (st.mode & 0o077) === 0 && st.uid === process.getuid(), "protected file permissions");
  const dir = fs.statSync(path.dirname(file));
  requireCheck((dir.mode & 0o022) === 0 && (dir.uid === 0 || dir.uid === process.getuid()), "protected directory permissions");
}

function approvalFor(file, candidate, artifact) {
  protectedFile(file);
  const approval = JSON.parse(fs.readFileSync(file, "utf8"));
  const rollbackSha = path.basename(artifact);
  const expires = Date.parse(approval.expiresAt);
  const now = Date.now();
  requireCheck(sha.test(candidate) && candidate !== rollbackSha && approval.candidateSha === candidate
    && approval.rollbackSha === rollbackSha && approval.artifactPath === artifact
    && /^[0-9a-f]{64}$/.test(approval.artifactSha256)
    && expires > now && expires - now <= 60 * 60_000
    && approval.paymentIngressControlled === true, "approval for this candidate and controlled payment ingress");
  validatePaymentDrain(approval);
  requireCheck(process.platform === "linux" && process.versions.node === approval.nodeVersion
    && process.versions.node.split(".")[0] === "24" && process.arch === approval.arch, "Node.js runtime compatibility");
  return approval;
}

export function validatePaymentDrain(approval) {
  const review = approval.historicalPaymentReview;
  const pendingRecordsPolicy = approval.supervisedRelease?.pendingRecordsPolicy;
  const warnOnPending = pendingRecordsPolicy === "warn";
  if (pendingRecordsPolicy !== undefined) {
    requireCheck(warnOnPending
      && sha.test(approval.supervisedRelease.activeSha)
      && approval.paymentIngressControlled === true
      && approval.unresolvedPayments === undefined && approval.liveUnresolvedPayments === undefined,
    "supervised pending-record warning policy and controlled payment ingress");
  }
  if (review === undefined) {
    if (warnOnPending) return null;
    requireCheck(approval.unresolvedPayments === 0, "zero unresolved payments");
    return null;
  }
  requireCheck(approval.unresolvedPayments === undefined && (warnOnPending || approval.liveUnresolvedPayments === 0)
    && approval.legacyPaymentWritersFenced === true && /^[A-Za-z0-9][A-Za-z0-9._/-]{2,119}$/.test(approval.reviewReference ?? ""),
  "historical review approval and approved payment drain policy");
  return parseHistoricalPaymentReview(JSON.stringify(review));
}

function runtimeAt(release, envFile, approval, port, hybrid = "false") {
  protectedFile(envFile);
  const bound = path.join(release, ".env");
  requireCheck(fs.lstatSync(bound).isSymbolicLink() && real(bound) === envFile, "protected runtime environment binding");
  for (const layer of [".env.local", ".env.production", ".env.production.local"]) {
    requireCheck(!fs.lstatSync(path.join(release, layer), { throwIfNoEntry: false }), "unexpected production dotenv layer");
  }
  const moduleRequire = createRequire(path.join(release, "package.json"));
  const silent = { info() {}, error() { throw new FailedCheck("dotenv parse failure"); } };
  moduleRequire("@next/env").loadEnvConfig(release, false, silent);
  validateRuntimeValues(process.env, approval, port, hybrid);
}

export function validateRuntimeValues(env, approval, port, hybrid = "false") {
  const approvedReview = validatePaymentDrain(approval);
  const runtimeReview = parseHistoricalPaymentReview(env.HISTORICAL_PAYMENT_REVIEW);
  const scope = (review) => review && [review.tempPaymentIds.toSorted(), review.walletChargeIds.toSorted()];
  requireCheck(JSON.stringify(scope(approvedReview)) === JSON.stringify(scope(runtimeReview)), "approved historical review scope");
  const publicBuild = approval.publicBuild;
  const canonical = (value) => value === origin || value === origin + "/";
  const analytics = env.NEXT_PUBLIC_GA_MEASUREMENT_ID?.trim() || "";
  const base = env.NEXT_PUBLIC_BASE_URL?.trim() || "";
  requireCheck(canonical(env.SITE_URL?.trim()) && canonical(env.NEXTAUTH_URL?.trim())
    && (!base || canonical(base)) && (!analytics || /^G-[A-Z0-9]+$/.test(analytics)), "public runtime configuration");
  requireCheck(publicBuild?.siteOrigin === origin && publicBuild.baseUrl === base
    && publicBuild.analyticsId === analytics, "approved public build inputs");
  requireCheck(env.HYBRID_CHECKOUT_ENABLED === hybrid
    && /^mongodb(?:\+srv)?:\/\//.test(env.MONGODB_URI || "") && env.NEXTAUTH_SECRET?.trim()
    && env.ZARINPAL_MERCHANT_ID?.trim(), "protected production runtime values");
  requireCheck(!env.PORT || env.PORT === port, "production listener port");
}

function verifyBackup(root, approval) {
  const name = approval.backupArchive;
  requireCheck(typeof name === "string" && /^mongo-\d{8}T\d{6}Z\.archive\.gz$/.test(name)
    && /^[0-9a-f]{64}$/.test(approval.backupSha256 ?? ""), "approved fresh backup reference");
  const archive = path.join(root, "backups", "predeploy", name);
  protectedFile(archive);
  const stat = fs.statSync(archive);
  requireCheck(real(archive) === archive && stat.size > 0 && stat.mtimeMs <= Date.now()
    && Date.now() - stat.mtimeMs < 24 * 60 * 60_000, "fresh protected backup archive");
  const actual = execFileSync("sha256sum", ["--", archive], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  requireCheck(actual.split(" ")[0] === approval.backupSha256, "fresh backup digest");
}

function canonicalLinks(html) {
  const links = [...html.matchAll(/<link\b[^>]*>/gi)].map(([tag]) => tag);
  return links.filter((tag) => /\srel\s*=\s*(["'])canonical\1/i.test(tag))
    .map((tag) => /\shref\s*=\s*(["'])(.*?)\1/i.exec(tag)?.[2]);
}

function analyticsIds(html) {
  return [...html.matchAll(/googletagmanager\.com\/gtag\/js\?id=(G-[A-Z0-9]+)/g)].map((match) => match[1]);
}

function validateAnalytics(ids, expected, label) {
  requireCheck(expected ? ids.size === 1 && ids.has(expected) : ids.size === 0, label);
}

export function renderedPublicSettings(html, analytics) {
  const links = canonicalLinks(html);
  requireCheck(links.length > 0 && links.every((href) => {
    try { return new URL(href).href === origin + "/"; }
    catch { return false; }
  }), "rendered homepage canonical");
  validateAnalytics(new Set(analyticsIds(html)), analytics, "rendered homepage analytics");
}

export function compiledPublicSettings(artifact, approval) {
  const analytics = approval.publicBuild.analyticsId;
  const manifest = JSON.parse(fs.readFileSync(path.join(artifact, ".next/prerender-manifest.json"), "utf8"));
  requireCheck(manifest.routes && typeof manifest.routes === "object" && !Array.isArray(manifest.routes), "prerender manifest routes");
  const output = path.join(artifact, ".next/server/app");
  if (!Object.hasOwn(manifest.routes, "/")) {
    // Dynamic pages supply their metadata at request time. Check the client
    // analytics value here and validate the rendered homepage during activation.
    function hasAnalytics(dir) {
      return fs.readdirSync(dir, { withFileTypes: true }).some((entry) => {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) return hasAnalytics(file);
        return entry.isFile() && entry.name.endsWith(".js") &&
          fs.readFileSync(file, "utf8").includes(analytics);
      });
    }

    requireCheck(!analytics || hasAnalytics(path.join(artifact, ".next/static")), "compiled dynamic analytics");
    return;
  }

  renderedPublicSettings(fs.readFileSync(path.join(output, "index.html"), "utf8"), analytics);
  const ids = new Set();
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      if (!entry.isFile() || !/\.(html|rsc)$/.test(entry.name)) continue;
      const html = fs.readFileSync(file, "utf8");
      for (const href of canonicalLinks(html)) {
        requireCheck(href && new URL(href).origin === origin, "compiled canonical origin");
      }
      for (const id of analyticsIds(html)) ids.add(id);
    }
  }
  walk(output);
  validateAnalytics(ids, analytics, "compiled analytics");
}

function sourceAt(release, commit) {
  requireCheck(sha.test(commit) && real(release) === release && path.basename(release) === commit
    && git(release, "rev-parse", "--show-toplevel") === release
    && git(release, "rev-parse", "HEAD") === commit
    && !git(release, "status", "--porcelain", "--untracked-files=all"), "clean release worktree");
  for (const layer of [".env.local", ".env.production", ".env.production.local"]) {
    requireCheck(!fs.lstatSync(path.join(release, layer), { throwIfNoEntry: false }), "unexpected production dotenv layer");
  }
}

function preparedAt(release, commit, stamp) {
  sourceAt(release, commit);
  protectedFile(stamp);
  const expected = fs.readFileSync(stamp, "utf8").trim();
  requireCheck(/^[0-9a-f]{64}$/.test(expected) && fingerprint(release) === expected, "prepared release digest");
  const required = JSON.parse(fs.readFileSync(path.join(release, ".next/required-server-files.json"), "utf8"));
  requireCheck(Array.isArray(required.files) && required.files.length > 0, "Next.js runtime manifest");
  for (const file of [...required.files, ".next/BUILD_ID", ".next/server/pages/_error.js",
    "ecosystem.config.cjs", "node_modules/next/dist/bin/next"]) {
    const target = path.resolve(release, file);
    requireCheck(inside(target, release) && inside(real(target), release) && fs.statSync(target).isFile(), "required build files");
  }
  requireCheck(fs.readFileSync(path.join(release, ".next/BUILD_ID"), "utf8").trim()
    && fs.readdirSync(path.join(release, ".next/static/chunks"), { withFileTypes: true })
      .some((file) => file.isFile() && /^webpack-.*\.js$/.test(file.name)), "required build ID and webpack asset");
  const modules = createRequire(path.join(release, "package.json"));
  const lock = modules("./package-lock.json");
  requireCheck(modules("next/package.json").version === lock.packages["node_modules/next"].version, "installed Next.js version");
}

function productionRuntime(release, envFile, port) {
  protectedFile(envFile);
  const bound = path.join(release, ".env");
  requireCheck(fs.lstatSync(bound).isSymbolicLink() && real(bound) === envFile, "protected runtime environment binding");
  const modules = createRequire(path.join(release, "package.json"));
  const silent = { info() {}, error() { throw new FailedCheck("dotenv parse failure"); } };
  modules("@next/env").loadEnvConfig(release, false, silent);
  const env = process.env;
  const canonical = (value) => value === origin || value === origin + "/";
  const baseUrl = env.NEXT_PUBLIC_BASE_URL?.trim() || "";
  const analyticsId = env.NEXT_PUBLIC_GA_MEASUREMENT_ID?.trim() || "";
  requireCheck(canonical(env.SITE_URL?.trim()) && canonical(env.NEXTAUTH_URL?.trim())
    && (!baseUrl || canonical(baseUrl)) && (!analyticsId || /^G-[A-Z0-9]+$/.test(analyticsId)), "production public settings");
  requireCheck(["true", "false"].includes(env.HYBRID_CHECKOUT_ENABLED)
    && /^mongodb(?:\+srv)?:\/\//.test(env.MONGODB_URI || "") && env.NEXTAUTH_SECRET?.trim()
    && env.ZARINPAL_MERCHANT_ID?.trim() && (!env.PORT || env.PORT === port), "protected production runtime values");
  parseHistoricalPaymentReview(env.HISTORICAL_PAYMENT_REVIEW);
  return { publicBuild: { baseUrl, analyticsId }, hybrid: env.HYBRID_CHECKOUT_ENABLED };
}

export function classifyRelease(repo, active, candidate) {
  requireCheck(sha.test(active) && sha.test(candidate), "release classification SHAs");
  const paths = git(repo, "diff", "--no-renames", "--name-only", "-z", active, candidate).split("\0");
  const financial = [
    /^app\/api\/(?:payment[^/]*|wallet|orders)\//,
    /^app\/api\/.*\/(?:payment|refund|hybrid-refunds)(?:\/|$)/,
    /^app\/api\/admin\/loyalty\/wallet\//,
    /^app\/api\/admin\/(?:orders?|appointments)\/.*(?:cancel|settle|refund|confirm)/,
    /^lib\/(?:mongodb|checkout-pricing|hybrid-checkout[^/]*|historical-payment-review)\./,
    /^lib\/appointments\/(?:checkout|legacy-payment|payment-link)\./,
    /^lib\/(?:loyalty\/wallet[^/]*|pos\/.*(?:payment|refund|sales))\./,
    /^model\/(?:TempPayment|WalletPaymentAttempt|HybridCheckout|Order|Appointment|AppointmentReservation)\./,
    /^model\/Loyalty Club\/Wallet[^/]*\./,
    /^scripts\/(?:migrate-[^/]*(?:payment|wallet|refund|checkout|financial|order)|reconcile-[^/]*|payment-readiness-indexes)\./,
    /^ops\/systemd\/kermanatari-payment-cleanup/,
  ];
  if (paths.some((name) => financial.some((pattern) => pattern.test(name)))) return "financial";
  const migrations = git(repo, "diff", "--no-ext-diff", "--no-textconv", "--unified=0", active, candidate, "--",
    "app", "lib", "model", "scripts");
  const schemaChange = /^[+-](?![+-]).*\b(?:dropDatabase|dropCollection|renameCollection|dropIndexes?|syncIndexes)\s*\(/m;
  const financialMutation = /^[+-](?![+-]).*\b(?:TempPayment|WalletTransaction|WalletPaymentAttempt|HybridCheckout|Wallet)\s*\.\s*(?:create|insertMany|update\w*|find\w*And\w+|delete\w*|bulkWrite)\s*\(/m;
  return schemaChange.test(migrations) || financialMutation.test(migrations) ? "financial" : "ordinary";
}

function checkPm2(target, port, hybrid, envFile) {
  const apps = JSON.parse(fs.readFileSync(0, "utf8")).filter((app) => app.name === "kermanatari");
  if (target === "absent") return requireCheck(apps.length === 0, "web process still present");
  const [app] = apps;
  requireCheck(apps.length === 1 && app.pm2_env.status === "online" && app.pm2_env.exec_mode === "fork_mode"
    && Number.isSafeInteger(app.pid) && app.pid > 0 && real("/proc/" + app.pid + "/cwd") === target, "active PM2 process");
  const env = Object.fromEntries(fs.readFileSync("/proc/" + app.pid + "/environ", "utf8").split("\0")
    .filter((entry) => entry.includes("=")).map((entry) => [entry.slice(0, entry.indexOf("=")), entry.slice(entry.indexOf("=") + 1)]));
  requireCheck((env.PORT || "3000") === port && (env.HYBRID_CHECKOUT_ENABLED ?? hybrid) === hybrid, "active listener and Hybrid Checkout");
  const keys = Object.keys(parseEnv(fs.readFileSync(envFile, "utf8")));
  productionRuntime(target, envFile, port);
  requireCheck(keys.every((key) => key === "PORT" || !(key in env) || env[key] === process.env[key]), "active process environment override");
}

function verifyFreshBackup(root) {
  const directory = path.join(root, "backups", "predeploy");
  requireCheck(real(directory) === directory, "backup directory");
  const archives = fs.readdirSync(directory).filter((name) => /^mongo-\d{8}T\d{6}Z\.archive\.gz$/.test(name)).sort().reverse();
  for (const name of archives) {
    const archive = path.join(directory, name);
    try {
      const checksum = archive + ".sha256";
      protectedFile(checksum);
      const [backupSha256] = fs.readFileSync(checksum, "utf8").trim().split(/\s+/);
      verifyBackup(root, { backupArchive: name, backupSha256 });
      return;
    } catch { /* Try the next recent archive. */ }
  }
  throw new FailedCheck("no fresh verified backup archive");
}

function verifySupervision(file, active, candidate, release) {
  protectedFile(file);
  const evidence = JSON.parse(fs.readFileSync(file, "utf8"));
  const buildId = fs.readFileSync(path.join(release, ".next/BUILD_ID"), "utf8").trim();
  const expires = Date.parse(evidence.expiresAt);
  const auditEnvironment = path.join(path.dirname(file), "mongo-audit.env");
  protectedFile(auditEnvironment);
  requireCheck(sha.test(active) && sha.test(candidate) && evidence.activeSha === active && evidence.candidateSha === candidate
    && evidence.buildId === buildId && evidence.paymentWritersFenced === true && evidence.migrationAndRollbackReviewed === true
    && expires > Date.now() && expires - Date.now() <= 60 * 60_000
    && /^[A-Za-z0-9#][A-Za-z0-9._/#-]{1,119}$/.test(evidence.reviewReference ?? ""), "financial rollout evidence");
}

function main() {
  const [mode, root, envFileArg, approvalFile, candidate, port, release] = process.argv.slice(2);
  switch (mode) {
    case "source": return sourceAt(root, envFileArg);
    case "prepared": return preparedAt(root, envFileArg, approvalFile);
    case "runtime": {
      sourceAt(root, envFileArg);
      const runtime = productionRuntime(root, approvalFile, candidate);
      compiledPublicSettings(root, runtime);
      console.log(runtime.hybrid);
      return;
    }
    case "classify": return console.log(classifyRelease(root, envFileArg, approvalFile));
    case "fresh-backup": return verifyFreshBackup(root);
    case "rendered-public-settings": {
      const { publicBuild } = productionRuntime(root, envFileArg, approvalFile);
      renderedPublicSettings(fs.readFileSync(0, "utf8"), publicBuild.analyticsId);
      return;
    }
    case "supervision": return verifySupervision(root, envFileArg, approvalFile, candidate);
    case "pm2": return checkPm2(root, envFileArg, approvalFile, candidate);
    case "used-releases": {
      const apps = JSON.parse(fs.readFileSync(0, "utf8"));
      for (const { pm2_env } of apps) {
        for (const target of [pm2_env.pm_cwd, pm2_env.pm_exec_path]) {
          if (target && fs.existsSync(target)) console.log(real(target));
        }
      }
      return;
    }
  }
  if (mode === "auto-runtime") {
    protectedFile(approvalFile);
    const approval = JSON.parse(fs.readFileSync(approvalFile, "utf8"));
    // The pinned approval's short expiry governs switching with live payment
    // ingress fenced. Here it supplies the retained runtime and review scope.
    runtimeAt(real(release), real(envFileArg), approval, port, "true");
    return;
  }
  if (mode === "release-digest") {
    console.log(fingerprint(real(root)));
    return;
  }
  const rollbackCommit = mode === "fingerprint" ? envFileArg : (() => {
    protectedFile(approvalFile);
    return JSON.parse(fs.readFileSync(approvalFile, "utf8")).rollbackSha;
  })();
  const artifact = artifactAt(root, rollbackCommit);
  if (mode === "fingerprint") {
    console.log(fingerprint(artifact));
  } else {
    requireCheck(["verify", "candidate", "backup"].includes(mode) && /^[0-9]{2,5}$/.test(port), "verification input");
    const approval = approvalFor(approvalFile, candidate, artifact);
    if (mode === "backup") {
      verifyBackup(root, approval);
      console.log("Fresh production backup verified");
      return;
    }
    const target = mode === "verify" ? artifact : real(release);
    if (mode === "verify") requireCheck(fingerprint(artifact) === approval.artifactSha256, "artifact digest");
    runtimeAt(target, real(envFileArg), approval, port);
    compiledPublicSettings(target, approval);
    console.log(mode === "verify" ? "Pinned fallback verified" : "Candidate runtime and public build verified");
  }
}
if (process.argv[1] && real(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); }
  catch (error) {
    // Only print fixed check labels, never raw filesystem or dotenv exceptions.
    console.error("Release verification failed" + (error instanceof FailedCheck ? " (" + error.message + ")" : ""));
    process.exitCode = 1;
  }
}

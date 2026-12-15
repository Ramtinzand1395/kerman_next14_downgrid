#!/usr/bin/env node
// This verifier reads local files only. Avoid including exception details in output.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseHistoricalPaymentReview } from "../lib/historical-payment-review.mjs";

const rollbackSha = "abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54";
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

function artifactAt(root) {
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
      && approval.supervisedRelease.activeSha === "768b24b5372a04d48e1a06156a5ad723787bd77c"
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

export function compiledPublicSettings(artifact, approval) {
  let canonicalCount = 0;
  const ids = new Set();
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      if (!entry.isFile() || !/\.(html|rsc)$/.test(entry.name)) continue;
      const html = fs.readFileSync(file, "utf8");
      for (const [tag] of html.matchAll(/<link\b[^>]*\brel="canonical"[^>]*>/gi)) {
        const href = /\bhref="([^"]+)"/i.exec(tag)?.[1];
        requireCheck(href && new URL(href).origin === origin, "compiled canonical origin");
        canonicalCount++;
      }
      for (const match of html.matchAll(/googletagmanager\.com\/gtag\/js\?id=(G-[A-Z0-9]+)/g)) ids.add(match[1]);
    }
  }
  walk(path.join(artifact, ".next/server/app"));
  const analytics = approval.publicBuild.analyticsId;
  requireCheck(canonicalCount > 0 && (analytics ? ids.size === 1 && ids.has(analytics) : ids.size === 0),
    "compiled public settings");
}

function main() {
  const [mode, root, envFileArg, approvalFile, candidate, port, release] = process.argv.slice(2);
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
  const artifact = artifactAt(root);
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
    console.error("Pinned fallback verification failed" + (error instanceof FailedCheck ? " (" + error.message + ")" : ""));
    process.exitCode = 1;
  }
}

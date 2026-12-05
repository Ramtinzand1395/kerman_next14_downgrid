import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const sha = /^[a-f0-9]{40}$/;
const reference = /^[A-Za-z0-9][A-Za-z0-9._/-]{2,119}$/;
const initialPolicyFiles = new Set([
  ".github/workflows/deploy.yml",
  ".github/workflows/publish-vps-release.yml",
  ".github/workflows/validate.yml",
  "deploy-pinned-fallback.test.mjs",
  "deploy-poll.test.mjs",
  "deployment-memory.test.mjs",
  "scripts/backup-vps.sh",
  "scripts/check-vps-publisher-run.sh",
  "scripts/deploy-vps.sh",
  "scripts/poll-vps-release.sh",
  "scripts/release-profile-support-email-wallet.sh",
  "scripts/tests/deploy-pinned-fallback.sh",
  "scripts/verify-auto-compatibility.mjs",
  "scripts/verify-pinned-fallback.mjs",
]);

const financialPath = /^(?:app\/api\/(?:[^/]+\/)*(?:payments?|payment-[^/]+|gateway|zarinpal|checkout|wallet|loyalty|refunds?|orders?|pos|reconciliation)(?:\/|$)|lib\/(?:loyalty\/|pos\/|appointments\/|historical-payment-review\.mjs$|checkout-pricing\.ts$|hybrid-checkout[^/]*\.)|model\/(?:Loyalty Club\/|(?:Order|TempPayment|HybridCheckout|WalletPaymentAttempt)\.))/;
const controlledPath = /^(?:\.|ops\/|scripts\/|model\/|migrations\/|app\/api\/auth\/|lib\/(?:mongodb\.|auth(?:[.-]|\/)|security\/|admin-api-access\.)|public\/(?:\.well-known\/|sw\.js$)|(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|Dockerfile|(?:ts|js)config\.|(?:next|postcss|tailwind|ecosystem)\.config\.|(?:middleware|proxy|instrumentation)(?:[.-]|\/)))/;
const applicationModule = /\.[cm]?[jt]sx?$/;
const applicationPath = /^(?:app\/|components\/|lib\/|helpers\/|server\/)/;
const presentationHelper = /^lib\/loyalty\/(?:ui|coupon-form|dateKeys)\.[jt]s$/;
const directAccountingPath = /^(?:model\/|lib\/(?:loyalty\/|historical-payment-review\.mjs$|checkout-pricing\.ts$|hybrid-checkout)|app\/api\/)/;
const financialCollection = /^(?:wallet|wallettransaction|walletlog|temppayment|hybridcheckout|walletpaymentattempt|order|couponusage)s?$/i;
const schemaOperation = /^(?:dropDatabase|dropCollection|renameCollection|dropIndexes?|syncIndexes|collMod)$/;

function moduleDependencies(git, ts, revision) {
  const files = git("ls-tree", "-r", "--name-only", "-z", revision).split("\0").filter(Boolean);
  const paths = new Set(files);
  const cache = new Map();
  const resolve = (file, specifier) => {
    const target = specifier.startsWith("@/") ? specifier.slice(2)
      : specifier.startsWith(".") ? path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier)) : null;
    if (!target) return [];
    const stem = target.replace(/\.[cm]?js$/, "");
    const extensions = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"];
    return [...new Set([target, ...extensions.flatMap((extension) => [stem + extension, stem + "/index" + extension])])]
      .filter((candidate) => paths.has(candidate));
  };
  const direct = (file) => {
    if (cache.has(file)) return cache.get(file);
    if (!applicationModule.test(file)) return { dependencies: [], sensitiveStorage: false };
    const dependencies = [];
    let sensitiveStorage = false;
    const source = ts.createSourceFile(file, git("show", `${revision}:${file}`), ts.ScriptTarget.Latest, true);
    const add = (specifier) => {
      if (!specifier || !ts.isStringLiteralLike(specifier)) return;
      dependencies.push(...resolve(file, specifier.text));
    };
    const visit = (node) => {
      if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) {
        const bindings = node.importClause?.namedBindings;
        if (node.importClause?.name || !bindings || !ts.isNamedImports(bindings)
          || !bindings.elements.length || bindings.elements.some((item) => !item.isTypeOnly)) add(node.moduleSpecifier);
      } else if (ts.isExportDeclaration(node) && !node.isTypeOnly
        && (!node.exportClause || !ts.isNamedExports(node.exportClause)
          || node.exportClause.elements.some((item) => !item.isTypeOnly))) {
        add(node.moduleSpecifier);
      } else if (ts.isCallExpression(node)) {
        const [argument] = node.arguments;
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword
          || (ts.isIdentifier(node.expression) && node.expression.text === "require")) add(argument);
        if (ts.isPropertyAccessExpression(node.expression)) {
          const method = node.expression.name.text;
          if (schemaOperation.test(method)
            || (/^(?:collection|model)$/.test(method) && argument && ts.isStringLiteralLike(argument)
              && financialCollection.test(argument.text))) sensitiveStorage = true;
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    const entry = { dependencies, sensitiveStorage };
    cache.set(file, entry);
    return entry;
  };
  return { paths, direct };
}

function reachableModules(graph, roots) {
  const visited = new Set();
  const pending = [...roots];
  while (pending.length) {
    const file = pending.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    pending.push(...graph.direct(file).dependencies);
  }
  return visited;
}

export function verifyCompatibilityDiff(repo, from, to, { initial = false, compilerRoot = repo } = {}) {
  if (!sha.test(from) || !sha.test(to)) throw new Error("Invalid release revision");
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8", maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"],
  });
  git("merge-base", "--is-ancestor", from, to);
  const changed = git("diff", "--no-ext-diff", "--no-renames", "--raw", "-z", from, to, "--").split("\0");
  const ordinaryFiles = [];
  for (let index = 0; index < changed.length - 1; index += 2) {
    const [before, after] = changed[index].slice(1).split(" ");
    const file = changed[index + 1];
    if (![before, after].every((mode) => /^(?:000000|100644|100755)$/.test(mode))) {
      throw new Error("Change requires supervised compatibility review");
    }
    if (initial && initialPolicyFiles.has(file)) continue;
    if (controlledPath.test(file) || financialPath.test(file)) {
      throw new Error(`Change requires supervised compatibility review: ${file}`);
    }
    ordinaryFiles.push(file);
  }
  if (!ordinaryFiles.length) return;
  const ts = createRequire(path.resolve(compilerRoot, "package.json"))("typescript");
  const baseline = moduleDependencies(git, ts, from);
  const candidate = moduleDependencies(git, ts, to);
  const protectedDependencies = [baseline, candidate].map((graph) =>
    reachableModules(graph, [...graph.paths].filter((file) => applicationModule.test(file) && financialPath.test(file))));
  const financialDependency = (file) => financialPath.test(file) && !presentationHelper.test(file);
  for (const file of ordinaryFiles) {
    if (protectedDependencies.some((dependencies) => dependencies.has(file))) {
      throw new Error(`Change requires supervised financial compatibility review: ${file}`);
    }
    if (!applicationPath.test(file) || !candidate.paths.has(file) || !applicationModule.test(file)) continue;
    const { dependencies, sensitiveStorage } = candidate.direct(file);
    const previous = baseline.paths.has(file) ? reachableModules(baseline, [file]) : new Set();
    const introducedRisk = [...reachableModules(candidate, [file])].some((target) =>
      !previous.has(target) && (financialDependency(target) || candidate.direct(target).sensitiveStorage));
    if (sensitiveStorage || introducedRisk
      || dependencies.some((target) => directAccountingPath.test(target) && financialDependency(target))) {
      throw new Error(`Change requires supervised payment or storage compatibility review: ${file}`);
    }
  }
}

export function checkCompatibilityApproval(file, release, baseline, acceptance) {
  const stat = lstatSync(file);
  if (!stat.isFile() || (stat.mode & 0o777) !== 0o600 || stat.uid !== process.getuid()) {
    throw new Error("Invalid private compatibility approval");
  }
  const approval = JSON.parse(readFileSync(file, "utf8"));
  const buildId = readFileSync(path.join(release, ".next/BUILD_ID"), "utf8").trim();
  validateCompatibilityEvidence(approval, buildId, baseline, acceptance);
}

export function validateCompatibilityEvidence(approval, buildId, baseline, acceptance) {
  if (!sha.test(baseline) || approval.baselineSha !== baseline
    || approval.acceptanceReference !== acceptance || !reference.test(acceptance)
    || typeof approval.reconciliationReference !== "string" || !reference.test(approval.reconciliationReference)
    || typeof approval.restartEvidenceReference !== "string" || !reference.test(approval.restartEvidenceReference)
    || !/^[A-Za-z0-9_-]+$/.test(buildId) || approval.buildId !== buildId
    || approval.hybridEnabled !== true || approval.currentDatabaseReadVerified !== true) {
    throw new Error("Incomplete compatibility acceptance or restart evidence");
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const [mode, ...args] = process.argv.slice(2);
  try {
    if (mode === "approval" && args.length === 4) checkCompatibilityApproval(...args);
    else if ((mode === "bootstrap" || mode === "release") && args.length === 4) {
      const [repo, from, to, compilerRoot] = args;
      verifyCompatibilityDiff(repo, from, to, { initial: mode === "bootstrap", compilerRoot });
    } else throw new Error("Invalid compatibility check");
  } catch {
    console.error("Automatic deployment compatibility check failed. Review the private approval and release diff.");
    process.exitCode = 1;
  }
}

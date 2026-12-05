# VPS release process (outbound polling)

GitHub validates every push to `main` (tests, TypeScript, Next.js build). The validation workflow requests publication from the protected `vps-publisher-control` branch. The publisher checks the exact successful validation attempt, the reviewed workflow definitions, and the current tip of `main` before advancing `vps-release`. The VPS fetches both refs outbound via `ssh.github.com:443` and verifies ancestry before running the published commit's deployment script.

## Provision the GitHub release publisher

- Register **KermanAtari Release Publisher** as a private GitHub App. Give it repository **Contents: Read and write** and the automatic **Metadata: Read** permission. Disable webhooks and leave other permissions unset. Install it on **only** the Kerman Atari repository.
- Protect `refs/heads/vps-publisher-control` from updates, deletion, and force pushes with no bypass actors. Seed it from the reviewed PR commit. Keep this branch limited to reviewed publisher changes. If a reviewed publishing or validation workflow definition changes, advance the protected branch to the reviewed revision through an explicit owner-managed ruleset update. Ordinary application releases do not change this branch.
- Configure the `vps-release-publisher` Actions environment with a single exact **branch** policy for `vps-publisher-control` and no tag policies. Put the App client ID in the environment variable `RELEASE_PUBLISHER_CLIENT_ID` and put its private key in the environment secret `RELEASE_PUBLISHER_PRIVATE_KEY`. The validation job and other branches use GitHub's built-in token without access to the App key.
- Use a separate `vps-release` ruleset for **Restrict updates** with the publisher App as the sole bypass actor. Keep deletion and force-push protection in the existing no-bypass integrity ruleset. Scope these rulesets to their exact branches so direct pushes to `main` remain available.

## Enable automatic deployment from the accepted hybrid release

The commands below are for the existing PM2 owner on the VPS after the owner has approved the changes, merged them to `main`, and verified that Actions published the reviewed commit to `vps-release`. Supply the genuine private `profile-release.*` directory for the live release and the owner-approved production acceptance reference. The live release must have documented merchant acceptance with hybrid checkout enabled, a checked historical payment review scope, and evidence that it can restart against the current database. Keep the supervised release evidence and pinned rollback artifact. If the private deployment record, pinned approval, rollback evidence, or merchant acceptance is missing, complete that acceptance before running the handoff.

```bash
set +x
set -euo pipefail
repo="${REPO_DIR:-$HOME/projects/kerman_next14_downgrid}"
root="${DEPLOY_ROOT:-$HOME/projects/kermanatari-deploy}"
accepted=a3eeffd69a016916b012c05b08a2821917a2c1af
read -r -p 'Reviewed SHA published to vps-release: ' workflow
read -r -p 'Absolute path to the existing private release record: ' record
read -r -p 'Approved hybrid-enabled production acceptance reference: ' acceptance
[[ "$workflow" =~ ^[0-9a-f]{40}$ ]]
test "$(<"$root/state/deployed")" = "$accepted"
test ! -e "$root/state/enable-auto-deploy"
export GIT_TERMINAL_PROMPT=0
git -C "$repo" -c core.sshCommand='ssh -o HostName=ssh.github.com -p 443 -o BatchMode=yes -o ConnectTimeout=15 -o StrictHostKeyChecking=yes' \
  fetch --atomic --no-tags origin refs/heads/main:refs/remotes/origin/main \
  refs/heads/vps-release:refs/remotes/origin/vps-release
test "$(git -C "$repo" rev-parse refs/remotes/origin/vps-release)" = "$workflow"
git -C "$repo" merge-base --is-ancestor "$workflow" refs/remotes/origin/main
git -C "$repo" merge-base --is-ancestor "$accepted" "$workflow"
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
git -C "$repo" archive "$workflow" scripts/release-profile-support-email-wallet.sh \
  scripts/verify-pinned-fallback.mjs lib/historical-payment-review.mjs | tar -xf - -C "$stage"
RELEASE_CANDIDATE_SHA="$accepted" AUTO_WORKFLOW_SHA="$workflow" \
  bash "$stage/scripts/release-profile-support-email-wallet.sh" enable-auto "$record" "$acceptance"
systemctl --user is-active kermanatari-release-poll.timer
journalctl --user -u kermanatari-release-poll.service -n 40 --no-pager
```

The handoff checks the live SHA, PM2 working directory, private record, shared dotenv, historical review scope, and production HTTP before archiving the pin controls and atomically enabling polling. It installs the reviewed poller and monthly backup script in the shared directory. The active timer handles the first automatic release on its next tick. To pause automation while the poller is idle, move `$root/state/enable-auto-deploy` aside as the PM2 owner. Restore that same file to resume after a routine pause. Leave the private record in place.

### Compatibility handoff with linked payments still open

Use this path when linked gateway attempts remain under financial reconciliation and the owner approves release automation for a compatible baseline. Keep the existing pinned approval and its historical hold exactly as recorded. Keep the pending charges and their linked payments in a separate private reconciliation case, with their IDs, linkage, current state, owner confirmation and available merchant evidence. Leave their normal callbacks and cleanup in service. This handoff does not authorize any financial disposition.

Reuse the accepted production artifact and existing supervised hybrid merchant evidence. To gather restart evidence, run the exact baseline build in a private copy of its release directory. Bind its configuration to a current isolated database copy, keep hybrid enabled and the existing historical hold, and block payment and notification traffic. Verify the isolated database target before launching. Use Node 24 and run `node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3100` from that directory. Exercise a database-backed read and confirm it is served by this new process. Record the SHA, `.next/BUILD_ID`, startup result, read result, and database snapshot reference, then stop the isolated process. Do not run checkout, refund or cleanup against production to obtain this evidence. Stop if that artifact or evidence is unavailable.

After review, place an owner-created, mode-0600 `auto-compatibility.json` in the existing mode-0700 release record. Fill these values from the private records. The two booleans are attestations supported by the restart evidence.

```json
{
  "baselineSha": "<existing production SHA>",
  "buildId": "<existing production BUILD_ID>",
  "acceptanceReference": "<approved hybrid production acceptance reference>",
  "reconciliationReference": "<private linked-payment reconciliation case>",
  "restartEvidenceReference": "<private restart evidence>",
  "hybridEnabled": true,
  "currentDatabaseReadVerified": true
}
```

Once GitHub publishes the reviewed policy from `main`, run this as the existing VPS PM2 owner. Use the actual newly published policy SHA, the existing private release record, and the approved reference from that record. The wrapper checks the live release, historical scope, and pinned evidence. The compatibility handoff does not rerun payment drain, migrations, or reconciliation.

```bash
(
  set +x
  set -euo pipefail
  umask 077
  repo="${REPO_DIR:-$HOME/projects/kerman_next14_downgrid}"
  read -r -p 'Reviewed SHA published to vps-release: ' workflow
  read -r -p 'Existing private release record path: ' record
  read -r -p 'Approved hybrid production acceptance reference: ' acceptance
  [[ "$workflow" =~ ^[0-9a-f]{40}$ ]]
  accepted=$(<"$record/deployed")
  export GIT_TERMINAL_PROMPT=0
  git -C "$repo" -c core.sshCommand='ssh -o HostName=ssh.github.com -p 443 -o BatchMode=yes -o ConnectTimeout=15 -o StrictHostKeyChecking=yes' \
    fetch --atomic --no-tags origin refs/heads/main:refs/remotes/origin/main \
    refs/heads/vps-release:refs/remotes/origin/vps-release
  test "$(git -C "$repo" rev-parse refs/remotes/origin/vps-release)" = "$workflow"
  stage=$(mktemp -d)
  trap 'rm -rf -- "$stage"' EXIT
  git -C "$repo" archive "$workflow" scripts/release-profile-support-email-wallet.sh \
    scripts/verify-pinned-fallback.mjs scripts/verify-auto-compatibility.mjs \
    lib/historical-payment-review.mjs | tar -xf - -C "$stage"
  RELEASE_CANDIDATE_SHA="$accepted" AUTO_WORKFLOW_SHA="$workflow" \
    bash "$stage/scripts/release-profile-support-email-wallet.sh" \
      enable-auto-compatible "$record" "$acceptance"
)
```

In this mode, ordinary backward-compatible changes to React components, Next.js pages, SEO, admin features, and non-financial APIs can deploy after validation on `main`. The pinned deployer checks both the candidate and the rollback against the approved policy revision. The risk check routes payment and wallet changes, runtime dependencies of financial code, schema and migration changes, deployment and security configuration, and dependency changes to supervised review. It checks new runtime connections to financial code, direct accounting imports, access to financial collections, and schema operations such as renaming a collection. The initial policy publication can include the explicitly listed deployment tooling. Review changes that affect payment integrity or storage compatibility even when automated classification cannot infer their effects.

Automatic deployment still verifies the backup, builds in isolation, checks health, and rolls back on activation failure. The linked-payment case remains a separate financial task. An ordinary release requires no per-release reconciliation or migration approval.

## Automatic release and recovery

- The deployment lock serializes deployment. Each SHA gets an attempt marker before execution. Investigate `state/failed-auto-deploy-<sha>` before clearing it for an explicit retry. The legacy `state/failed-auto-deploy` marker also blocks its recorded SHA. Lock contention and a superseded pointer defer the attempt.
- Verified backup precedes the isolated build. The build uses the validated-SHA memory settings for the 2 GB VPS. PM2 keeps serving the current build until activation. The single web process has a short interruption at restart. Health checks verify the process, loopback login and the release's webpack chunk, plus public home and login.
- Failed activation restores the previous running release with hybrid checkout enabled and restores its recorded state. The automatic rollback target starts as the accepted hybrid-enabled release. The older supervised artifact remains separate. If the candidate and rollback both fail, or the switch is interrupted abruptly, inspect `state/auto-transition`, the web process, and the pointers before resuming.
- Production settings stay in the shared dotenv. Cloudinary assets remain external. If the VPS also has local files at `public/uploads`, the live path must already link to `$root/shared/uploads` before deploying. Move any existing local uploads there in an owner-approved maintenance step. Leave the notification worker and payment cleanup timer in their existing locations.
- The deployer retains current, previous, the accepted baseline, the pinned artifact, and worktrees in use by PM2. It prunes older worktrees created by automation when they contain only known build output. Inventory old manually prepared worktrees and any other local data separately. Deployment checks for 4 GiB free before backup/build and 1 GiB before switching.
- The backup script retains five verified predeploy pairs plus the archive named in the pinned approval, and twelve verified monthly pairs. Keep encrypted offsite copies and verify them with an isolated restore drill. A dry run verifies archive readability and restore planning.

## Releases requiring owner approval

Database models, migration and reconciliation scripts, and protected payment code changes block unattended activation. The owner must also review database and financial changes outside those paths. When such a change needs approval, include a change to `ops/vps-manual-approval` in the same commit, recording the change and its approval reference. Use a supervised release plan for that change, with its approved database procedure, fresh backup, rollback compatibility evidence, and acceptance record. Re-establish the accepted hybrid-enabled baseline before resuming polling. Routine non-financial updates use the existing accepted baseline and skip historical migration and reconciliation.

## Testing without modifying production

Use the read-only ref check below. Running the poller creates state files and can initiate a deployment when its enable flag is present. [Rollback artifact and release checks](#verify-the-pinned-rollback-artifact)

## Timer installation (later, only after full deployment and restore drill)

The existing *user* systemd timer polls every 5 minutes with `Persistent=true`, using Node/npm/PM2 under nvm and the production user's HOME. Use the approved handoff above to create the enable marker.

## Backups

MongoDB Database Tools must be available. `scripts/backup-vps.sh predeploy` runs before each build and checks the archive using `mongorestore --dryRun`. Install a separate monthly *user* systemd timer for `scripts/backup-vps.sh monthly`; use the same environment, shell and credentials as `ramtin`. Verify with a restore drill into a separate test database and keep encrypted offsite copies. Backups are sensitive files; never commit or upload them to GitHub.

## Important operational safety

Before enabling automatic activation, verify that GitHub branch permissions restrict `vps-release` writes to the validated publisher. Keep `main` protected so database and financial changes receive owner review. The live notification worker and payment cleanup timer retain their existing installation.

## Verify the pinned rollback artifact

The approved source is `abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54` under `~/projects/kermanatari-deploy/rollback-artifacts/`. The VPS build and isolated startup have passed. The following commands inspect the artifact and live state as the existing PM2 owner. Use the actual `DEPLOY_ROOT`, `REPO_DIR` and `PM2_HOME` if they differ from the defaults. Run in Bash with tracing disabled. Keep raw PM2 JSON, process environments and dotenv contents private.

```bash
set +x
set -euo pipefail
root="${DEPLOY_ROOT:-$HOME/projects/kermanatari-deploy}"
repo="${REPO_DIR:-$HOME/projects/kerman_next14_downgrid}"
rollback_sha=abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54
artifact="$root/rollback-artifacts/$rollback_sha"
export NVM_DIR="$HOME/.nvm"
. "$NVM_DIR/nvm.sh"
nvm use 24 >/dev/null
pm2_home="${PM2_HOME:-$HOME/.pm2}"
test -S "$pm2_home/rpc.sock"
daemon=$(<"$pm2_home/pm2.pid")
[[ "$daemon" =~ ^[1-9][0-9]*$ ]]
kill -0 "$daemon"
pid=$(pm2 jlist 2>/dev/null | node -e '
  try {
    const apps = JSON.parse(require("fs").readFileSync(0)).filter(a => a.name === "kermanatari");
    const a = apps[0];
    if (apps.length !== 1 || a.pm2_env.status !== "online" ||
        a.pm2_env.exec_mode !== "fork_mode" || !Number.isSafeInteger(a.pid) || a.pid < 1) process.exit(1);
    console.log(a.pid);
  } catch { process.exit(1); }')
running=$(readlink -e -- "/proc/$pid/cwd")
live_sha=$(git -C "$running" rev-parse --verify HEAD)
printf 'Running PID %s at %s (%s)\n' "$pid" "$running" "$live_sha"
"$(readlink -e -- "/proc/$pid/exe")" --version
for name in current previous; do
  if [[ -L "$root/$name" ]]; then
    target=$(readlink -e -- "$root/$name")
    test -d "$target"
    printf '%s -> %s (%s)\n' "$name" "$target" "$(git -C "$target" rev-parse --verify HEAD)"
  else
    test ! -e "$root/$name"
    printf '%s absent\n' "$name"
  fi
done
if [[ -f "$root/state/deployed" ]]; then
  recorded=$(<"$root/state/deployed")
  [[ "$recorded" =~ ^[0-9a-f]{40}$ ]]
  test "$recorded" = "$live_sha"
  test -L "$root/current"
fi
old="$repo"
if [[ -L "$root/current" ]]; then old=$(readlink -e -- "$root/current"); fi
test "$(readlink -e -- "$old")" = "$running"
printf 'Fallback selected by the current script: %s\n' "$old"
[[ ! -e "$root/state/enable-auto-deploy" && ! -L "$root/state/enable-auto-deploy" ]]
test "$(git -C "$artifact" rev-parse --verify HEAD)" = "$rollback_sha"
test -z "$(GIT_OPTIONAL_LOCKS=0 git -C "$artifact" status --porcelain --untracked-files=no)"
test -s "$artifact/.next/BUILD_ID"
test -s "$artifact/.next/server/pages/_error.js"
test -f "$artifact/ecosystem.config.cjs"
test -f "$artifact/node_modules/next/dist/bin/next"
find "$artifact/.next/static/chunks" -maxdepth 1 -type f -name 'webpack-*.js' -print -quit | grep -q .
printf 'Pinned artifact and disabled auto-deploy gate verified\n'
df -h -- "$root"
```

For the future release window, supply the already approved candidate SHA and run this check in the same shell. It reads GitHub refs without updating local refs. Missing commit objects or ancestry proof stop the check. The approved deployment will fetch and repeat these checks under its lock.

```bash
read -r -p 'Approved candidate SHA: ' candidate
[[ "$candidate" =~ ^[0-9a-f]{40}$ ]]
refs=$(GIT_TERMINAL_PROMPT=0 git -C "$repo" -c core.sshCommand='ssh -o HostName=ssh.github.com -p 443 -o BatchMode=yes -o ConnectTimeout=15 -o StrictHostKeyChecking=yes' \
  ls-remote --refs origin refs/heads/main refs/heads/vps-release 2>/dev/null)
main=$(awk '$2=="refs/heads/main" {print $1}' <<<"$refs")
release=$(awk '$2=="refs/heads/vps-release" {print $1}' <<<"$refs")
[[ "$main" =~ ^[0-9a-f]{40}$ ]]
test "$candidate" = "$release"
git -C "$repo" cat-file -e "$main^{commit}" 2>/dev/null
git -C "$repo" cat-file -e "$candidate^{commit}" 2>/dev/null
git -C "$repo" merge-base --is-ancestor "$candidate" "$main"
printf 'Candidate release pin and ancestry verified\n'
```

## Verify build-time and runtime settings

Compare the retained build invocation and its effective public settings with the owner-approved production configuration. `NEXT_PUBLIC_GA_MEASUREMENT_ID` is compiled into code and drives the public analytics layout and browser library. `NEXT_PUBLIC_BASE_URL` is a fallback for site URL resolution. An empty value is compatible if the verified effective origin is canonical. `SITE_URL` can affect static metadata during the build as well as runtime links. `NEXTAUTH_URL` must resolve to the canonical production origin at runtime. The isolated port-3100 startup confirms the server can start, and leaves build-time analytics, production authentication, and callbacks to separate verification. [Next.js environment variables](https://nextjs.org/docs/14/pages/building-your-application/configuring/environment-variables)

Use the command below in the same shell to check current inputs and inspect the compiled rollback build for the current analytics identifier. It resolves live dotenv inputs as they exist today using the process's inherited settings. It cannot prove the contents of a file at an earlier startup or establish build provenance. It prints only named verdicts. If production analytics is enabled and no matching compiled literal is found, stop for review. If analytics is disabled, verify recorded build inputs confirm it was disabled there too. Verify the artifact's static canonical metadata matches the approved origin. Missing build evidence remains a release gate.

```bash
env -i PATH="$PATH" HOME="$HOME" node - "$running" "$pid" "$artifact" 2>/dev/null <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const [live, pid, artifact] = process.argv.slice(2);
const expected = "https://kermanatari.ir";
let failed = false;
function check(label, pass) {
  console.log(label + (pass ? " PASS" : " REVIEW"));
  failed ||= !pass;
}
function sameOrigin(value) {
  try {
    const url = new URL(value?.trim());
    return url.origin === expected && url.pathname === "/" && !url.search && !url.hash &&
      !url.username && !url.password;
  } catch { return false; }
}
function hasLiteral(dir, value) {
  return fs.readdirSync(dir, { withFileTypes: true }).some((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return hasLiteral(file, value);
    return entry.isFile() && /\.(js|html|rsc|body)$/.test(entry.name) &&
      fs.readFileSync(file, "utf8").includes(value);
  });
}
function* canonicalOrigins(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* canonicalOrigins(file);
    else if (entry.isFile() && entry.name.endsWith(".html")) {
      for (const tag of fs.readFileSync(file, "utf8").matchAll(/<link\b[^>]*\brel="canonical"[^>]*>/gi)) {
        const href = /\bhref="([^"]+)"/i.exec(tag[0])?.[1];
        if (href) yield new URL(href).origin;
      }
    }
  }
}
try {
  process.env.NODE_ENV = "production";
  for (const pair of fs.readFileSync("/proc/" + pid + "/environ", "utf8").split("\0")) {
    const split = pair.indexOf("=");
    const key = pair.slice(0, split);
    if (split > 0) process.env[key] = pair.slice(split + 1);
  }
  process.env.NODE_ENV = "production";
  const quiet = { info() {}, error() { throw new Error(); } };
  createRequire(path.join(live, "package.json"))("@next/env").loadEnvConfig(live, false, quiet);
  check("SITE_URL", sameOrigin(process.env.SITE_URL));
  check("NEXTAUTH_URL", sameOrigin(process.env.NEXTAUTH_URL));
  const base = process.env.NEXT_PUBLIC_BASE_URL?.trim();
  check("NEXT_PUBLIC_BASE_URL", !base || sameOrigin(base));
  const canonical = [...canonicalOrigins(path.join(artifact, ".next/server/app"))];
  check("Rollback static canonical origins", canonical.length > 0 && canonical.every(origin => origin === expected));
  const analytics = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID?.trim();
  if (analytics) {
    check("Rollback compiled analytics identifier", /^G-[A-Z0-9]+$/.test(analytics) &&
      [".next/static", ".next/server/app"].some(dir => hasLiteral(path.join(artifact, dir), analytics)));
  } else console.log("Live analytics disabled; confirm against recorded artifact build inputs");
  check("Runtime settings present", ["MONGODB_URI", "NEXTAUTH_SECRET"].every(key => process.env[key]?.trim()));
  check("Hybrid checkout disabled", (process.env.HYBRID_CHECKOUT_ENABLED?.trim() || "false") === "false");
} catch { check("Configuration inspection", false); }
process.exitCode = failed ? 1 : 0;
NODE
```

PM2 starts one web process in fork mode with the target ecosystem file's directory as `cwd`. That file sets `NODE_ENV=production` and otherwise depends on inherited environment and the Next.js dotenv layers of that target. The deploy script links the **candidate's** `.env` to the approved shared file. It does not configure the separately built rollback artifact. At the approved window, verify its protected runtime env binding, file readability as the PM2 owner, overriding production dotenv layers and inherited overrides. Keep the staging URI, fake providers, test port and build-only values out of the production runtime. Use the protected shared file outside the release directories. Never source dotenv files as shell scripts or copy PM2 environment dumps into evidence. [PM2 ecosystem configuration](https://pm2.keymetrics.io/docs/usage/application-declaration/)

Verify the shared-file binding once separately authorized and prepared. A missing binding now means runtime readiness is pending.

```bash
shared="${PRODUCTION_ENV_FILE:-$repo/.env}"
test -r "$shared"
test -L "$artifact/.env"
test "$(readlink -e -- "$artifact/.env")" = "$(readlink -e -- "$shared")"
for layer in .env.local .env.production .env.production.local; do
  [[ ! -e "$artifact/$layer" && ! -L "$artifact/$layer" ]]
done
printf 'Rollback runtime source verified\n'
```

## Establish the actual fallback in the approved release window

In unconfigured deployments, `deploy-vps.sh` still captures `current` before the build and chooses the legacy repository if the link is absent. `previous` does not choose the deployment fallback. The validated candidate is built separately after release authorization and backup. Login and a target webpack asset are its health probes. The unconfigured path preserves its existing pointer and recovery behavior. PM2 follows the target ecosystem path, so changing a symlink alone leaves the running process where it started.

The manual form takes the approved candidate SHA and `--pinned-fallback`. Its candidate still must be the exact `vps-release` SHA and an ancestor of main. The fallback is a different Git worktree fixed to `abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54` at the canonical `$DEPLOY_ROOT/rollback-artifacts/<SHA>` path. The default root for this VPS is `/home/ramtin/projects/kermanatari-deploy`. The script checks the clean rollback checkout, locked Next.js version, required manifest and build files, and the approved SHA-256 over `.next`, `node_modules` and `public`. The mutable `.next/cache` is excluded. It also checks the Node version, architecture, approved configuration, and compiled public metadata before changing PM2. The rollback build and dependencies stay in place.

### Read-only verifier for the pinned path

Use the reviewed feature checkout (or the same files at the validated candidate SHA). In the same Bash shell as the earlier path and candidate checks, run:

```bash
reviewed="$HOME/projects/kermanatari-audit"
shared="${PRODUCTION_ENV_FILE:-$repo/.env}"
approval="$HOME/.config/kermanatari/pinned-fallback.json"
verifier="$reviewed/scripts/verify-pinned-fallback.mjs"
read -r -p 'Reviewed implementation SHA: ' reviewed_sha
[[ "$reviewed_sha" =~ ^[0-9a-f]{40}$ ]]
test "$(git -C "$reviewed" rev-parse --verify HEAD)" = "$reviewed_sha"
GIT_OPTIONAL_LOCKS=0 git -C "$reviewed" diff --quiet "$reviewed_sha" -- scripts/verify-pinned-fallback.mjs lib/historical-payment-review.mjs
test -r "$verifier"
[[ ! -e "$root/state/pinned-transition" && ! -L "$root/state/pinned-transition" ]]
# First capture the artifact fingerprint in the private approval record for review.
env -i HOME="$HOME" PATH="$PATH" NODE_ENV=production node "$verifier" fingerprint "$root"
# Once the separate approval and protected runtime binding exist:
env -i HOME="$HOME" PATH="$PATH" NODE_ENV=production \
  node "$verifier" verify "$root" "$shared" "$approval" "$candidate" 3000
```

These commands read local files. They do not start a build, start PM2 or connect to MongoDB. The fingerprint covers the whole runtime artifact and is safe to record in the private release record. The verification command emits named outcomes only. Missing evidence or an unapproved mismatch stops the release. Repeat the check immediately before an approved switch.

### Authorization and payment drain

The pinned deployment requires the following owner-created JSON at `~/.config/kermanatari/pinned-fallback.json` with mode 0600 and a directory that other users cannot write. During the separately approved preparation window, keep `$DEPLOY_ROOT/state/require-pinned-fallback` present through initial production acceptance. The marker requires the explicit manual option even if the approval file is missing. Presence of the approval file also requires that option. Keep automatic deployment disabled. Review both controls before a later return to unconfigured deployment.

```json
{
  "candidateSha": "<approved published candidate SHA>",
  "rollbackSha": "abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54",
  "artifactPath": "/home/ramtin/projects/kermanatari-deploy/rollback-artifacts/abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54",
  "artifactSha256": "<approved verifier fingerprint>",
  "expiresAt": "<UTC ISO timestamp at most 60 minutes from verification>",
  "nodeVersion": "24.21.0",
  "arch": "<Node process.arch on the VPS>",
  "paymentIngressControlled": true,
  "unresolvedPayments": 0,
  "publicBuild": {
    "siteOrigin": "https://kermanatari.ir",
    "baseUrl": "<recorded NEXT_PUBLIC_BASE_URL or empty string>",
    "analyticsId": "<recorded NEXT_PUBLIC_GA_MEASUREMENT_ID or empty string>"
  }
}
```

Record `publicBuild` from the retained build invocation and verify it against the approved runtime settings. The verifier checks the compiled canonical origin and Google tag where configured. It also requires a protected shared dotenv binding and explicit `HYBRID_CHECKOUT_ENABLED=false`. The approval contains public build settings and no runtime credentials. Record the machine architecture with `node -p process.arch`.

1. Close new payment initiation in the approved maintenance window. Account for callbacks, wallet charge authorities, reservations, pending refunds and cleanup activity. Use `unresolvedPayments: 0` only for a fully verified drain. Use the historical-review approval below when exact historical cases remain open. Confirm that the ingress and job fence survives a failed health check or interruption.
2. Keep the protected approval and runtime inputs stable while the deployment lock is held. Put the existing verified archive basename and SHA-256 in `backupArchive` and `backupSha256`. The pinned path checks the protected archive in `backups/predeploy` and requires it to be less than 24 hours old. It reuses that archive. The script rechecks the pin and effective config after building the release. It records a transition marker before touching PM2. It starts only the web process with hybrid disabled, verifies its live working directory and inherited configuration, and probes login and a target webpack asset. Preserve the notification worker.
3. On success, `current` and `state/deployed` identify the candidate and `previous` points to the pinned artifact. If the candidate fails and the fallback becomes healthy, `current` and `state/deployed` identify the pin, and `previous` points to the pre-switch release for supervised recovery. PM2 state is saved in both cases. Candidate failure still returns a nonzero exit.
4. If neither release becomes healthy, the script stops the unhealthy web process and clears active pointers once its absence is confirmed. It retains the pre-switch path and the transition marker. If state persistence is interrupted, the marker blocks further deployment attempts. Keep ingress controlled and resolve the real PM2 PID and saved state with an operator before clearing the marker. Never infer health from a symlink. Recheck payment evidence before any later binary rollback, including a rollback after healthy feature-off traffic.

After a future approved activation, rerun the first read-only check to get the live `pid`, `running` and `live_sha`. Run the following in that shell with the expected path and SHA for the outcome. The examples select the candidate-success outcome. For fallback recovery set `expected_path="$artifact"` and `expected_sha="$rollback_sha"`; the `previous` assertion is for candidate success only.

```bash
expected_path="$root/releases/$candidate"
expected_sha="$candidate"
test "$running" = "$(readlink -e -- "$expected_path")"
test "$live_sha" = "$expected_sha"
test "$(readlink -e -- "$root/current")" = "$running"
test "$(<"$root/state/deployed")" = "$expected_sha"
if [[ "$expected_sha" != "$rollback_sha" ]]; then
  test "$(readlink -e -- "$root/previous")" = "$(readlink -e -- "$artifact")"
fi
env -i HOME="$HOME" PATH="$PATH" node - "$pm2_home/dump.pm2" "$running" 2>/dev/null <<'NODE'
try {
  const fs = require("node:fs");
  const [dump, cwd] = process.argv.slice(2);
  const apps = JSON.parse(fs.readFileSync(dump)).filter(a => a.name === "kermanatari");
  if (apps.length !== 1 || fs.realpathSync(apps[0].pm_cwd) !== cwd) process.exit(1);
  console.log("Persisted PM2 web target verified");
} catch { process.exit(1); }
NODE
chunk=$(find "$running/.next/static/chunks" -maxdepth 1 -type f -name 'webpack-*.js' -printf '%f\n' -quit)
[[ "$chunk" =~ ^webpack-[a-zA-Z0-9._-]+\.js$ ]]
for path in /auth/login "/_next/static/chunks/$chunk"; do
  test "$(curl -q -s --noproxy '*' --max-time 8 -o /dev/null -w '%{http_code}' "http://127.0.0.1:3000$path")" = 200
done
for path in / /auth/login; do
  test "$(curl -q -s --noproxy '*' --max-time 8 -o /dev/null -w '%{http_code}' "https://kermanatari.ir$path")" = 200
done
printf 'Release pointers, login and local build asset verified\n'
```

[Production acceptance gates](phase-3-production-readiness.md) · [Final VPS disk cleanup checklist](payment-readiness-migration.md#post-deployment-maintenance-checklist)

### Activate with unresolved historical payments

Record the owner’s statement in the private reconciliation case as owner evidence. It identifies the 10,000 toman test purchases and the three genuine payments of 4,500,000, 6,000,000 and 2,000,000 toman. The report that other attempts were unpaid leaves their merchant outcomes open. Keep existing paid orders, attempts, ledger rows and backups. Any later settlement or refund disposition still requires merchant evidence. Leave the owner-charge apply command unused for this release.

1. In the existing private reconciliation reports, identify the exact MongoDB IDs of retained legacy store gateway attempts whose expiry has passed or is absent, and pending wallet top-ups with no authority or linked payment. Review remaining live work separately. The read-only check rejects missing IDs, active or unsupported rows, TTL that could remove held rows, and unlisted initiated or refund-review requests or pending wallet charges. Use the existing protected `mongo-audit.env` with `find` and `listIndexes` on `temppayments` and `wallettransactions` and `find` on `wallets` and `walletlogs`.
2. In the shared production env file, set `HISTORICAL_PAYMENT_REVIEW='{"tempPaymentIds":["<24-hex-id>"],"walletChargeIds":["<24-hex-id>"]}'` with the exact IDs. Empty arrays are allowed for a group with no cases. In the pinned approval omit `unresolvedPayments` and add `historicalPaymentReview` with the same object, `liveUnresolvedPayments: 0`, `legacyPaymentWritersFenced: true` and `reviewReference` pointing to the private reconciliation case. Keep `paymentIngressControlled: true` and the existing candidate, fallback, runtime and expiry fields. These attestations require a real fence and a live drain. The operator must also confirm that the backup was taken against this production database and passed its dry-run restore check.
3. Before activating, keep payment initiation and callbacks fenced from the old build and stop payment cleanup and any other legacy payment writers. Let already running writer requests and jobs finish before preflight. Maintain the fence if the pinned fallback starts. The old callback can delete evidence and does not understand the hold. After the candidate passes health checks, reopen payment traffic to the new build and resume its cleanup job. Keep the scope in the production env through later compatible deployments. Every callback for a held authority goes to pending review and cleanup skips its row. A held retry cannot return the gateway payment URL. New payments follow ordinary gateway verification.
4. Publish the reviewed compatibility commit through the main validation workflow and wait for `vps-release` to point to that exact SHA. Extract `scripts/deploy-vps.sh` from that SHA and run `bash deploy-vps.sh <sha> --prepare` before closing payment ingress. This builds in a detached release worktree while the current site stays online and records the artifact digest. Then run `RELEASE_CANDIDATE_SHA=<sha> bash scripts/release-profile-support-email-wallet.sh deploy <approved-index-change> <approved-atlas-srv-host>` using the wrapper from the same commit. It uses the existing credentials and backup, applies only the nine additive indexes with a postflight, verifies the prepared artifact and switches the web process. The completed `00e23b3` build and pinned artifact stay in place.
5. After supervised production acceptance and the separate hybrid merchant acceptance, follow [the automatic deployment handoff](#enable-automatic-deployment-from-the-accepted-hybrid-release) using the accepted live SHA and private release record.

Run the shell regression suite in a disposable Linux checkout before production approval. It uses temporary directories and mocks for Git, PM2, backups, npm and HTTP. On Linux the lock-contention case uses real `flock`.

```bash
node --test deploy-pinned-fallback.test.mjs deploy-poll.test.mjs deployment-memory.test.mjs print-deployment-preflight.test.mjs
```

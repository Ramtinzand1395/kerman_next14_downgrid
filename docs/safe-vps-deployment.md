# VPS release process (outbound polling)

GitHub validates the exact main commit (tests, TypeScript, Next.js build), then advances `vps-release`. GitHub does **not** connect to the VPS. On the VPS, `scripts/poll-vps-release.sh` fetches this ref outbound via `ssh.github.com:443`, logs new release SHA, and **does not deploy by default**. Once explicitly enabled, the poller invokes the exact commit's `scripts/deploy-vps.sh`; the latter creates a MongoDB predeploy backup and a separate Git worktree, builds it, restarts only the web PM2 app, checks health and rolls back on failed health.

## Testing without modifying production

Use the read-only ref check below. Running the poller creates state files and can initiate a deployment when its enable flag is present. [Rollback artifact and release checks](#verify-the-pinned-rollback-artifact)

## Timer installation (later, only after full deployment and restore drill)

Use a dedicated *user* systemd unit/timer to call the poller. The timer should run every 5 minutes with `Persistent=true`. It must use the correct Node/npm/PM2 PATH under nvm, and retain the production user's HOME. Verify manually before enabling automatic deploy. To allow actual deployments, explicitly create `$HOME/projects/kermanatari-deploy/state/enable-auto-deploy` after first successful manual rollout and tested rollback. To disable, remove that file; polling continues reporting only. The `enable-auto-deploy` switch is the safety gate.

## Backups

MongoDB Database Tools must be available. `scripts/backup-vps.sh predeploy` runs before each build and checks the archive using `mongorestore --dryRun`. Install a separate monthly *user* systemd timer for `scripts/backup-vps.sh monthly`; use the same environment, shell and credentials as `ramtin`. Verify with a restore drill into a separate test database and keep encrypted offsite copies. Backups are sensitive files; never commit or upload them to GitHub.

## Important operational safety

Do not enable the deployment timer until the first manual release succeeds and rollback has been tested. Before updating GitHub's release ref, ensure branch permissions prevent unvalidated direct writes to `vps-release`. The main workflow requires full validation. The first PM2 switch entails a short interruption. Do not touch the notification worker.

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

The reviewed `deploy-vps.sh` resolves `current` before building. With no link it chooses the legacy repository. It never uses `previous` to choose the automatic fallback. It restarts the pinned candidate only after GitHub release validation, backup, a separate build, and file checks. Login and a target webpack asset are its health probes. It writes `current`, `previous` and `state/deployed` only after a healthy candidate start, then calls `pm2 save`. If candidate health fails it restarts the captured path and leaves those pointers unchanged. PM2 follows the target ecosystem path. Pointing a symlink somewhere else alone leaves the running process where it started.

The preferred future approach is a separately reviewed explicit fallback option in the validated deployment script. Pin both the physical artifact path and the full rollback SHA. Verify the pin, runtime binding, build files and disk before replacing PM2. Keep the existing deployment lock, backup, exact `vps-release` check and main ancestry check for the candidate. Keep the validated artifact outside the candidate worktree so a build retry cannot remove its `.next`. Test successful activation, failed candidate health, failed fallback health and interrupted pointer or PM2 persistence updates in an isolated Linux workspace before approval. The option does not exist in the current script.

1. Keep automatic deployment and hybrid checkout disabled. Close checkout initiation during the supervised window. Drain outstanding gateway authorities, wallet holds and refund-required work before exposing the new release. Preserve the current callback handler until it is safe to switch. Confirm public build inputs, protected runtime configuration, backup restore evidence and disk headroom for the candidate plus backup.
2. Verify the running release and GitHub candidate pin under the deployment lock. Confirm the selected fallback path exactly equals the pinned artifact before touching PM2. Keep ingress controlled while the candidate starts. After health passes, verify the live web PID resolves to the candidate directory, `current` and `state/deployed` identify that candidate, and `previous` resolves exactly to the pinned artifact. Verify the persisted PM2 web entry and unchanged worker before restoring ingress.
3. If the candidate fails and the fallback becomes healthy, require the procedure to make `current`, `state/deployed` and the saved PM2 entry identify that fallback. Preserve the pre-window release for supervised recovery. If fallback startup or state persistence fails, keep checkout closed and recover under operator control. Recheck PID, files, local login, target webpack asset and public login before reopening. A later rollback after handling live traffic requires draining feature-era payments, even when hybrid checkout stayed disabled.

If retaining the script unchanged, the alternative is a separately approved and rehearsed two-stage rollout. First activate the rollback artifact as a healthy **live release** under the same deployment lock with the same runtime and health checks, and persist the matching PM2 entry, `current` and `state/deployed`. Only then can the unchanged candidate deploy select it through `current`. The rollback branch SHA does not qualify as a normal candidate unless it passes the existing release gates. Do not repoint `current` early, edit `previous` to simulate selection, publish the rollback branch as a candidate, or enable automatic deployment early.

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

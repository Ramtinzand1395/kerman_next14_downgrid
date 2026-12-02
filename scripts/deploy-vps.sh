#!/usr/bin/env bash
# Versioned VPS deployment, leaves the live .next untouched until the candidate is built.
set -Eeuo pipefail
umask 077
SHA="${1:-}"
[[ "$SHA" =~ ^[a-f0-9]{40}$ ]] || { echo "Expected full validated commit SHA" >&2; exit 2; }
MODE="${2:-}"
PREPARED="${3:-}"
[[ "$#" -le 3 && ( -z "$MODE" || "$MODE" == --pinned-fallback || "$MODE" == --prepare ) &&
   ( -z "$PREPARED" || ( "$MODE" == --pinned-fallback && "$PREPARED" == --prepared ) ) ]] || exit 2
REPO="${REPO_DIR:-$HOME/projects/kerman_next14_downgrid}"
ROOT="${DEPLOY_ROOT:-$HOME/projects/kermanatari-deploy}"
ENV_FILE="${PRODUCTION_ENV_FILE:-$REPO/.env}"
PORT="${PORT:-3000}"
[[ "$PORT" =~ ^[0-9]{2,5}$ ]] || exit 2
command -v flock >/dev/null || exit 1
command -v git >/dev/null || exit 1
export NVM_DIR="$HOME/.nvm"
[[ -s "$NVM_DIR/nvm.sh" ]] || { echo "nvm missing" >&2; exit 1; }
source "$NVM_DIR/nvm.sh"
nvm use 24 >/dev/null
command -v node >/dev/null || { echo "Node.js missing" >&2; exit 1; }
command -v pm2 >/dev/null || { echo "PM2 missing" >&2; exit 1; }
mkdir -p "$ROOT/releases" "$ROOT/state"
[[ ! -L "$ROOT/state/deploy.lock" ]] || { echo "Invalid deployment lock path" >&2; exit 1; }
exec 9>>"$ROOT/state/deploy.lock"
flock -n 9 || { echo "Another deployment is running"; exit 1; }
APPROVAL="$HOME/.config/kermanatari/pinned-fallback.json"
PIN_REQUIRED="$ROOT/state/require-pinned-fallback"
TRANSITION="$ROOT/state/pinned-transition"
[[ ! -e "$TRANSITION" && ! -L "$TRANSITION" ]] || { echo "Interrupted pinned deployment requires operator review" >&2; exit 1; }
if [[ -e "$APPROVAL" || -L "$APPROVAL" || -e "$PIN_REQUIRED" || -L "$PIN_REQUIRED" ]]; then
  [[ "$MODE" == --pinned-fallback || "$MODE" == --prepare ]] || { echo "Pinned fallback requires explicit manual deployment" >&2; exit 1; }
fi
[[ -r "$ENV_FILE" ]] || { echo "Missing production .env" >&2; exit 1; }
cd "$REPO"
export GIT_TERMINAL_PROMPT=0
SSH_GIT='ssh -o HostName=ssh.github.com -p 443 -o BatchMode=yes -o ConnectTimeout=15 -o StrictHostKeyChecking=yes'
git -c core.sshCommand="$SSH_GIT" fetch --quiet --no-tags origin refs/heads/main:refs/remotes/origin/main refs/heads/vps-release:refs/remotes/origin/vps-release
RELEASE_SHA="$(git rev-parse refs/remotes/origin/vps-release^{commit})"
[[ "$RELEASE_SHA" == "$SHA" ]] || { echo "Refusing deployment: SHA is not the published validated release" >&2; exit 1; }
git merge-base --is-ancestor "$SHA" origin/main || { echo "Validated release is not an ancestor of main" >&2; exit 1; }
[[ "$(git cat-file -t "$SHA")" == commit ]] || exit 1
[[ -z "$(git status --porcelain --untracked-files=no)" ]] || { echo "Tracked changes in production checkout; refusing" >&2; exit 1; }
# Resolve only an existing, valid release link. readlink -f can return the
# nonexistent $ROOT/current path on first deployment, creating a self-reference
# when the previous symlink is later written.
CURRENT=""
if [[ -L "$ROOT/current" ]]; then
  CURRENT="$(readlink -e -- "$ROOT/current")" || { echo "Broken current release symlink" >&2; exit 1; }
  [[ -d "$CURRENT" ]] || { echo "Current release target is not a directory" >&2; exit 1; }
elif [[ -e "$ROOT/current" ]]; then
  echo "Current release path exists but is not a symlink" >&2; exit 1
fi
if [[ -f "$ROOT/state/deployed" && -z "$CURRENT" ]]; then
  echo "Recorded deployment exists but current release link is missing" >&2; exit 1
fi
if [[ -z "$MODE" && -f "$ROOT/state/deployed" && "$(cat "$ROOT/state/deployed")" == "$SHA" ]] && [[ -n "$CURRENT" ]]; then
  echo "Already deployed $SHA"; exit 0
fi
PINNED_SHA=abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54
BACKUP_SCRIPT=""
VERIFIER=""
VERIFY_DIR=""
trap '[[ -z "$BACKUP_SCRIPT" ]] || rm -f -- "$BACKUP_SCRIPT"; if [[ -n "$VERIFY_DIR" ]]; then rm -f -- "$VERIFIER" "$VERIFY_DIR/lib/historical-payment-review.mjs"; rmdir -- "$VERIFY_DIR/scripts" "$VERIFY_DIR/lib" "$VERIFY_DIR"; fi' EXIT
clean_env() {
  env -i HOME="$HOME" PATH="$PATH" USER="$(id -un)" LOGNAME="$(id -un)" \
    PM2_HOME="${PM2_HOME:-$HOME/.pm2}" NODE_ENV=production "$@" 9>&-
}
verify_pin() {
  [[ ! -e "$ROOT/state/enable-auto-deploy" && ! -L "$ROOT/state/enable-auto-deploy" ]] || {
    echo "Disable automatic deployment before using the pinned fallback" >&2; return 1;
  }
  clean_env node "$VERIFIER" "$1" "$ROOT" "$ENV_FILE" "$APPROVAL" "$SHA" "$PORT" "${2:-}"
}
pm2_web() {
  clean_env pm2 jlist 2>/dev/null | clean_env node -e '
    try {
      const fs = require("node:fs");
      const apps = JSON.parse(fs.readFileSync(0)).filter(app => app.name === "kermanatari");
      const target = process.argv[1];
      if (target === "absent") process.exit(apps.length === 0 ? 0 : 1);
      const app = apps[0];
      if (apps.length !== 1 || app.pm2_env.status !== "online" || app.pm2_env.exec_mode !== "fork_mode" ||
          !Number.isSafeInteger(app.pid) || app.pid < 1 ||
          fs.realpathSync("/proc/" + app.pid + "/cwd") !== target) process.exit(1);
      if (process.argv[2] === "configured") {
        const env = fs.readFileSync("/proc/" + app.pid + "/environ", "utf8").split("\0");
        if (!env.includes("PORT=" + process.argv[3]) || !env.includes("HYBRID_CHECKOUT_ENABLED=false")) process.exit(1);
      }
    } catch { process.exit(1); }' "$1" "${2:-}" "$PORT"
}
if [[ "$MODE" == --pinned-fallback || "$MODE" == --prepare ]]; then
  ROOT="$(readlink -e -- "$ROOT")"
  TRANSITION="$ROOT/state/pinned-transition"
  ENV_FILE="$(readlink -e -- "$ENV_FILE")"
  [[ "$(readlink -e -- "$ROOT/state")" == "$ROOT/state" ]] || { echo "Invalid deployment state path" >&2; exit 1; }
  for scratch in "$ROOT/current.next" "$ROOT/previous.next" "$ROOT/state/deployed.tmp" "$TRANSITION.tmp"; do
    [[ ! -e "$scratch" && ! -L "$scratch" ]] || { echo "Existing deployment temporary state requires review" >&2; exit 1; }
  done
  PRE_SWITCH="$(readlink -e -- "${CURRENT:-$REPO}")"
  VERIFY_DIR="$(mktemp -d)"
  VERIFIER="$VERIFY_DIR/scripts/verify-pinned-fallback.mjs"
  mkdir -- "$VERIFY_DIR/scripts" "$VERIFY_DIR/lib"
  git show "$SHA:scripts/verify-pinned-fallback.mjs" > "$VERIFIER"
  git show "$SHA:lib/historical-payment-review.mjs" > "$VERIFY_DIR/lib/historical-payment-review.mjs"
  if [[ "$MODE" == --pinned-fallback ]]; then
    verify_pin verify
    [[ ! -e "$ROOT/previous" || -L "$ROOT/previous" ]] || { echo "Invalid previous release pointer" >&2; exit 1; }
    pm2_web "$PRE_SWITCH" || { echo "Live PM2 process disagrees with the pre-switch release" >&2; exit 1; }
  fi
fi
# Reuse the approved fresh archive for a supervised release. Automatic
# deployment still takes its own verified backup before installing or building.
if [[ "$MODE" == --pinned-fallback ]]; then
  verify_pin backup
elif [[ -z "$MODE" ]]; then
  BACKUP_SCRIPT="$(mktemp)"
  git show "$SHA:scripts/backup-vps.sh" > "$BACKUP_SCRIPT"
  bash "$BACKUP_SCRIPT" predeploy
fi
RELEASE="$ROOT/releases/$SHA"
STAMP="$ROOT/state/prepared-$SHA"
if [[ -n "$MODE" ]]; then
  [[ "$(readlink -e -- "$ROOT/releases")" == "$ROOT/releases" && ! -L "$RELEASE" && "$PRE_SWITCH" != "$RELEASE" ]] || {
    echo "Invalid or currently running candidate release path" >&2; exit 1;
  }
fi
if [[ ! -d "$RELEASE" ]]; then
  git worktree add --detach "$RELEASE" "$SHA"
fi
[[ "$(git -C "$RELEASE" rev-parse HEAD)" == "$SHA" ]] || { echo "Release SHA mismatch" >&2; exit 1; }
if [[ -n "$MODE" ]]; then
  status="$(git -C "$RELEASE" status --porcelain --untracked-files=all)"
  [[ -z "$status" ]] || { echo "Candidate worktree dirty" >&2; exit 1; }
  for layer in .env.local .env.production .env.production.local; do
    [[ ! -e "$RELEASE/$layer" && ! -L "$RELEASE/$layer" ]] || {
      echo "Unexpected candidate dotenv override" >&2; exit 1;
    }
  done
fi
cd "$RELEASE"
release_digest() { clean_env node "$VERIFIER" release-digest "$RELEASE"; }
if [[ -n "$PREPARED" || ( "$MODE" == --prepare && -e "$STAMP" ) ]]; then
  [[ -f "$STAMP" && ! -L "$STAMP" && -O "$STAMP" && "$(stat -c '%a' "$STAMP")" == 600 &&
     "$(<"$STAMP")" =~ ^[0-9a-f]{64}$ &&
     -L .env && "$(readlink -e .env)" == "$ENV_FILE" && "$(release_digest)" == "$(<"$STAMP")" ]] || {
    echo "Prepared release verification failed; leave the active release unchanged" >&2; exit 1;
  }
else
  if [[ "$MODE" == --prepare ]]; then
    [[ ! -e .next && ! -L .next && ! -e "$STAMP" && ! -L "$STAMP" ]] || {
      echo "An unverified build is present; preserve it and inspect before continuing" >&2; exit 1;
    }
  else
    rm -rf "$RELEASE/.next"
  fi
  ln -sfn "$ENV_FILE" "$RELEASE/.env"
  if [[ -n "$MODE" ]]; then
    clean_env env -u NODE_ENV npm ci --no-audit --no-fund
    clean_env env NODE_OPTIONS="--max-old-space-size=1536" NEXT_DEPLOY_VALIDATED_SHA="$SHA" npm run build ||
      { echo "Candidate build failed" >&2; exit 1; }
  else
    npm ci --no-audit --no-fund
    NODE_OPTIONS="--max-old-space-size=1536" NEXT_DEPLOY_VALIDATED_SHA="$SHA" npm run build
  fi
fi
[[ -s "$RELEASE/.next/BUILD_ID" ]] || { echo "Missing BUILD_ID" >&2; exit 1; }
[[ -s "$RELEASE/.next/server/pages/_error.js" ]] || { echo "Incomplete server bundle" >&2; exit 1; }
compgen -G "$RELEASE/.next/static/chunks/webpack-*.js" >/dev/null || { echo "Missing webpack chunks" >&2; exit 1; }
if [[ "$MODE" == --prepare ]]; then
  if [[ ! -e "$STAMP" ]]; then
    digest="$(release_digest)"
    [[ "$digest" =~ ^[0-9a-f]{64}$ ]] || exit 1
    (set -o noclobber; printf '%s\n' "$digest" > "$STAMP")
  fi
  echo "Prepared validated release $SHA; live application untouched"
  exit 0
fi
# WARNING: PM2 fork mode has a short restart interruption. This is not zero-downtime.
# First rollout uses the existing repository as the rollback target.
OLD="$CURRENT"
[[ -n "$OLD" ]] || OLD="$REPO"
if [[ "$MODE" == --pinned-fallback ]]; then
  OLD="$ROOT/rollback-artifacts/$PINNED_SHA"
fi
# Never activate without a separately usable rollback target.
[[ "$OLD" != "$RELEASE" ]] || { echo "Rollback target is the candidate release" >&2; exit 1; }
[[ -s "$OLD/.next/BUILD_ID" && -f "$OLD/ecosystem.config.cjs" && -f "$OLD/node_modules/next/dist/bin/next" ]] || {
  echo "Previous release cannot be used for rollback: $OLD" >&2; exit 1
}
OLD_SHA="$(cat "$ROOT/state/deployed" 2>/dev/null || true)"
restart_at() {
  local target="$1"
  if [[ "$MODE" == --pinned-fallback ]]; then
    clean_env pm2 delete kermanatari >/dev/null 2>&1 || true
    pm2_web absent || return 1
    clean_env env PORT="$PORT" HYBRID_CHECKOUT_ENABLED=false \
      pm2 start "$target/ecosystem.config.cjs" --only kermanatari --update-env >/dev/null 2>&1
    return
  fi
  pm2 delete kermanatari >/dev/null 2>&1 || true
  pm2 start "$target/ecosystem.config.cjs" --only kermanatari --update-env
}
health() {
  local target="$1"
  local i status chunk
  local -a curl_options=()
  if [[ "$MODE" == --pinned-fallback ]]; then curl_options=(-q --noproxy '*'); fi
  [[ -s "$target/.next/BUILD_ID" ]] || { echo "Missing build for health target: $target" >&2; return 1; }
  chunk="$(find "$target/.next/static/chunks" -maxdepth 1 -name 'webpack-*.js' -type f -printf '%f\n' -quit)"
  [[ -n "$chunk" ]] || { echo "Missing webpack chunk for health target: $target" >&2; return 1; }
  for i in {1..15}; do
    status="$(curl "${curl_options[@]}" -sS -L --max-time 8 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/auth/login" 2>/dev/null || true)"
    if [[ "$status" == 200 ]]; then
      status="$(curl "${curl_options[@]}" -sS --max-time 8 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/_next/static/chunks/$chunk" 2>/dev/null || true)"
      [[ "$status" == 200 ]] && return 0
    fi
    sleep 3
  done
  return 1
}
set_link() {
  ln -sfn -- "$2" "$ROOT/$1.next" && mv -Tf -- "$ROOT/$1.next" "$ROOT/$1"
}
record_running() {
  local running="$1" previous="$2" commit="$3"
  pm2_web "$running" configured &&
    set_link current "$running" &&
    set_link previous "$previous" &&
    printf '%s\n' "$commit" > "$ROOT/state/deployed.tmp" &&
    mv -fT -- "$ROOT/state/deployed.tmp" "$ROOT/state/deployed" &&
    clean_env pm2 save >/dev/null 2>&1 &&
    rm -- "$TRANSITION"
}
if [[ "$MODE" == --pinned-fallback ]]; then
  verify_pin candidate "$RELEASE"
  verify_pin verify
  pm2_web "$PRE_SWITCH" || { echo "Live PM2 process disagrees with the pre-switch release" >&2; exit 1; }
  if [[ -f "$ROOT/state/deployed" ]]; then
    [[ "$(cat "$ROOT/state/deployed")" == "$(git -C "$PRE_SWITCH" rev-parse HEAD)" ]] || {
      echo "Recorded deployment disagrees with the pre-switch release" >&2; exit 1;
    }
  fi
  printf 'candidate=%s\nfallback=%s\npreSwitch=%s\n' "$RELEASE" "$OLD" "$PRE_SWITCH" > "$TRANSITION.tmp"
  mv -fT -- "$TRANSITION.tmp" "$TRANSITION"
  echo "Activating validated candidate with pinned fallback"
  if restart_at "$RELEASE" && health "$RELEASE" && pm2_web "$RELEASE" configured; then
    if record_running "$RELEASE" "$OLD" "$SHA"; then echo "Healthy release: $SHA"; exit 0; fi
    echo "CRITICAL: Candidate healthy but release state persistence failed; keep traffic closed" >&2
    exit 1
  fi
  echo "Candidate unhealthy; restoring pinned fallback" >&2
  if restart_at "$OLD" && health "$OLD" && pm2_web "$OLD" configured; then
    if record_running "$OLD" "$PRE_SWITCH" "$PINNED_SHA"; then
      echo "Pinned fallback healthy: $PINNED_SHA" >&2
      exit 1
    fi
    echo "CRITICAL: Pinned fallback healthy but release state persistence failed; keep traffic closed" >&2
    exit 1
  fi
  echo "CRITICAL: Candidate and pinned fallback failed; keep traffic closed" >&2
  clean_env pm2 delete kermanatari >/dev/null 2>&1 || true
  if pm2_web absent; then
    rm -f -- "$ROOT/current" "$ROOT/state/deployed"
    set_link previous "$PRE_SWITCH"
    clean_env pm2 save --force >/dev/null 2>&1 || echo "CRITICAL: PM2 persistence failed" >&2
  else
    echo "CRITICAL: Unable to confirm the unhealthy PM2 web process stopped" >&2
  fi
  # Keep the transition marker to block unattended retries after an outage.
  exit 1
fi
echo "Activating $SHA"
if ! restart_at "$RELEASE" || ! health "$RELEASE"; then
  echo "Candidate unhealthy; restoring $OLD" >&2
  if restart_at "$OLD" && health "$OLD"; then
    pm2 save >/dev/null
    echo "Rollback healthy: $OLD" >&2
  else
    echo "CRITICAL: Rollback start or health check failed; investigate PM2 immediately" >&2
  fi
  exit 1
fi
ln -sfn "$RELEASE" "$ROOT/current.next"
mv -Tf "$ROOT/current.next" "$ROOT/current"
ln -sfn "$OLD" "$ROOT/previous.next"
mv -Tf "$ROOT/previous.next" "$ROOT/previous"
printf '%s\n' "$SHA" > "$ROOT/state/deployed.tmp"
mv "$ROOT/state/deployed.tmp" "$ROOT/state/deployed"
pm2 save >/dev/null
echo "Healthy release: $SHA; previous was ${OLD_SHA:-legacy}"

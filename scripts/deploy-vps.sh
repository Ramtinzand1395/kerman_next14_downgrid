#!/usr/bin/env bash
# Versioned VPS deployment, leaves the live .next untouched until the candidate is built.
set -Eeuo pipefail
umask 077
# Only explicit contention and superseded-release exits signal a deferred poll.
trap 'if [[ $? == 75 ]]; then exit 1; fi' ERR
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
flock -n 9 || { echo "Another deployment is running"; exit 75; }
APPROVAL="$HOME/.config/kermanatari/pinned-fallback.json"
PIN_REQUIRED="$ROOT/state/require-pinned-fallback"
TRANSITION="$ROOT/state/pinned-transition"
[[ ! -e "$TRANSITION" && ! -L "$TRANSITION" ]] || { echo "Interrupted pinned deployment requires operator review" >&2; exit 1; }
JOURNAL="$ROOT/state/auto-transition"
[[ ! -e "$JOURNAL" && ! -L "$JOURNAL" ]] || { echo "Interrupted automatic activation requires review" >&2; exit 1; }
if [[ -e "$APPROVAL" || -L "$APPROVAL" || -e "$PIN_REQUIRED" || -L "$PIN_REQUIRED" ]]; then
  [[ "$MODE" == --pinned-fallback || "$MODE" == --prepare ]] || { echo "Pinned fallback requires explicit manual deployment" >&2; exit 1; }
fi
[[ -r "$ENV_FILE" ]] || { echo "Missing production .env" >&2; exit 1; }
cd "$REPO"
export GIT_TERMINAL_PROMPT=0
SSH_GIT='ssh -o HostName=ssh.github.com -p 443 -o BatchMode=yes -o ConnectTimeout=15 -o StrictHostKeyChecking=yes'
git -c core.sshCommand="$SSH_GIT" fetch --quiet --no-tags origin refs/heads/main:refs/remotes/origin/main refs/heads/vps-release:refs/remotes/origin/vps-release
RELEASE_SHA="$(git rev-parse refs/remotes/origin/vps-release^{commit})"
[[ "$RELEASE_SHA" == "$SHA" ]] || { echo "Refusing deployment: SHA is not the published validated release" >&2; exit 75; }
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
trap '[[ -z "$BACKUP_SCRIPT" ]] || rm -f -- "$BACKUP_SCRIPT"; if [[ -n "$VERIFY_DIR" ]]; then rm -f -- "$VERIFIER" "$VERIFY_DIR/scripts/verify-auto-compatibility.mjs" "$VERIFY_DIR/lib/historical-payment-review.mjs"; rmdir -- "$VERIFY_DIR/scripts" "$VERIFY_DIR/lib" "$VERIFY_DIR"; fi' EXIT
clean_env() {
  env -i HOME="$HOME" PATH="$PATH" USER="$(id -un)" LOGNAME="$(id -un)" \
    PM2_HOME="${PM2_HOME:-$HOME/.pm2}" NODE_ENV=production "$@" 8>&- 9>&-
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
      if (process.argv[2]) {
        const env = fs.readFileSync("/proc/" + app.pid + "/environ", "utf8").split("\0");
        const hybrid = env.find(value => value.startsWith("HYBRID_CHECKOUT_ENABLED="));
        if (!env.includes("PORT=" + process.argv[3]) ||
            (hybrid !== "HYBRID_CHECKOUT_ENABLED=" + process.argv[2] &&
              (hybrid || process.argv[4] !== "dotenv"))) process.exit(1);
      }
    } catch { process.exit(1); }' "$1" "${2:-}" "$PORT" "${3:-}"
}
extract_verifier() {
  VERIFY_DIR="$(mktemp -d)"
  VERIFIER="$VERIFY_DIR/scripts/verify-pinned-fallback.mjs"
  mkdir -- "$VERIFY_DIR/scripts" "$VERIFY_DIR/lib"
  git show "$SHA:scripts/verify-pinned-fallback.mjs" > "$VERIFIER"
  git show "$SHA:lib/historical-payment-review.mjs" > "$VERIFY_DIR/lib/historical-payment-review.mjs"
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
  extract_verifier
  if [[ "$MODE" == --pinned-fallback ]]; then
    verify_pin verify
    [[ ! -e "$ROOT/previous" || -L "$ROOT/previous" ]] || { echo "Invalid previous release pointer" >&2; exit 1; }
    pm2_web "$PRE_SWITCH" || { echo "Live PM2 process disagrees with the pre-switch release" >&2; exit 1; }
  fi
fi
fail() { echo "$*" >&2; exit 1; }
auto_runtime() {
  clean_env node "$VERIFIER" auto-runtime "$ROOT" "$ENV_FILE" "$ACCEPTED_APPROVAL" "$SHA" "$PORT" "$1"
}
disk_headroom() {
  local directory available
  for directory in "$ROOT" "$HOME"; do
    available=$(df -Pk -- "$directory" | awk 'END {print $4}')
    [[ "$available" =~ ^[0-9]+$ && "$available" -ge "$1" ]] ||
      fail "Insufficient disk space for deployment at $directory"
  done
}
prune_auto_releases() {
  local stamp retired used old_sha tracked extra
  # Include configured CWDs of stopped services, such as a pinned worker.
  used=$(clean_env pm2 jlist | clean_env node -e '
    const fs = require("node:fs");
    const apps = JSON.parse(fs.readFileSync(0));
    for (const { pm2_env } of apps) {
      for (const target of [pm2_env.pm_cwd, pm2_env.pm_exec_path]) {
        if (target && fs.existsSync(target)) console.log(fs.realpathSync(target));
      }
    }
  ') || return 1
  for stamp in "$ROOT"/state/auto-built-*; do
    [[ -f "$stamp" && ! -L "$stamp" && -O "$stamp" ]] || continue
    old_sha=${stamp##*/auto-built-}
    [[ "$old_sha" =~ ^[a-f0-9]{40}$ && "$old_sha" != "$SHA" ]] || continue
    retired="$ROOT/releases/$old_sha"
    [[ "$retired" != "$CURRENT" && "$retired" != "$PREVIOUS" && "$retired" != "$ACCEPTED_RELEASE" ]] || continue
    [[ $'\n'$used$'\n' != *$'\n'"$retired"$'\n'* &&
       $'\n'$used != *$'\n'"$retired/"* ]] || continue
    [[ -d "$retired" && ! -L "$retired" &&
       "$(git -C "$retired" rev-parse --show-toplevel)" == "$retired" &&
       "$(git -C "$retired" rev-parse HEAD)" == "$old_sha" ]] || continue
    # Keep any release with unexpected local data.
    [[ ! -e "$retired/public/uploads" || -L "$retired/public/uploads" ]] || continue
    tracked=$(git -C "$retired" status --porcelain --untracked-files=no) || return 1
    extra=$(git -C "$retired" clean -ndx -- . ':(exclude).env' ':(exclude).next' \
      ':(exclude)node_modules' ':(exclude)next-env.d.ts' ':(exclude)tsconfig.tsbuildinfo' \
      ':(exclude)public/uploads') || return 1
    [[ -z "$tracked" && -z "$extra" ]] || continue
    git worktree remove --force -- "$retired" || return 1
    rm -- "$stamp" || return 1
  done
}
if [[ -z "$MODE" ]]; then
  ROOT="$(readlink -e -- "$ROOT")"
  ENV_FILE="$(readlink -e -- "$ENV_FILE")"
  AUTO="$ROOT/state/enable-auto-deploy"
  JOURNAL="$ROOT/state/auto-transition"
  [[ -f "$AUTO" && ! -L "$AUTO" && -O "$AUTO" && "$(stat -c '%a' "$AUTO")" == 600 ]] ||
    fail "Automatic deployment requires the approved acceptance handoff"
  [[ "$(readlink -e -- "$ROOT/state")" == "$ROOT/state" &&
     "$(readlink -e -- "$ROOT/releases")" == "$ROOT/releases" ]] || fail "Invalid deployment directory"
  mapfile -t HANDOFF < "$AUTO"
  [[ "${#HANDOFF[@]}" == 1 || "${#HANDOFF[@]}" == 2 ]] || fail "Invalid acceptance handoff"
  RECORD="${HANDOFF[0]}"
  POLICY_SHA="${HANDOFF[1]:-}"
  [[ "$(dirname -- "$RECORD")" == "$HOME/.config/kermanatari" &&
     "${RECORD##*/}" == profile-release.* && -d "$RECORD" && ! -L "$RECORD" &&
     -O "$RECORD" && "$(stat -c '%a' "$RECORD")" == 700 ]] || fail "Invalid acceptance record"
  ACCEPTED_APPROVAL="$RECORD/pinned-fallback.json"
  [[ -s "$RECORD/acceptance-ref" && -f "$RECORD/deployed" ]] || fail "Missing acceptance evidence"
  ACCEPTED_SHA=$(<"$RECORD/deployed")
  [[ "$ACCEPTED_SHA" =~ ^[a-f0-9]{40}$ ]] || fail "Invalid accepted baseline"
  ACCEPTED_RELEASE="$ROOT/releases/$ACCEPTED_SHA"
  OLD_SHA=$(<"$ROOT/state/deployed")
  [[ "$OLD_SHA" =~ ^[a-f0-9]{40}$ && "$CURRENT" == "$ROOT/releases/$OLD_SHA" &&
     "$(git -C "$CURRENT" rev-parse HEAD)" == "$OLD_SHA" &&
     -s "$CURRENT/.next/BUILD_ID" && -f "$CURRENT/ecosystem.config.cjs" &&
     -f "$CURRENT/node_modules/next/dist/bin/next" ]] || fail "Current release cannot be used for rollback"
  [[ -L "$ROOT/previous" ]] && PREVIOUS="$(readlink -e -- "$ROOT/previous")" ||
    fail "Previous release pointer requires review"
  [[ "$PREVIOUS" != "$ROOT/releases/$SHA" ]] || fail "Candidate is the retained rollback release"
  for scratch in "$ROOT/current.next" "$ROOT/previous.next" "$ROOT/state/deployed.tmp"; do
    [[ ! -e "$scratch" && ! -L "$scratch" ]] || fail "Unresolved deployment state at $scratch"
  done
  git merge-base --is-ancestor "$ACCEPTED_SHA" "$OLD_SHA" &&
    git merge-base --is-ancestor "$OLD_SHA" "$SHA" || fail "Candidate diverges from accepted release history"
  if (( ${#HANDOFF[@]} == 2 )); then
    [[ "$POLICY_SHA" =~ ^[a-f0-9]{40}$ ]] || fail "Invalid accepted compatibility policy"
    git merge-base --is-ancestor "$ACCEPTED_SHA" "$POLICY_SHA" ||
      fail "Compatibility policy diverges from accepted baseline"
    extract_verifier
    COMPATIBILITY="$VERIFY_DIR/scripts/verify-auto-compatibility.mjs"
    git show "$POLICY_SHA:scripts/verify-auto-compatibility.mjs" > "$COMPATIBILITY"
    clean_env node "$COMPATIBILITY" approval "$RECORD/auto-compatibility.json" "$ACCEPTED_RELEASE" "$ACCEPTED_SHA" "$(<"$RECORD/acceptance-ref")"
    clean_env node "$COMPATIBILITY" bootstrap "$REPO" "$ACCEPTED_SHA" "$POLICY_SHA" "$ACCEPTED_RELEASE"
    if [[ "$OLD_SHA" != "$ACCEPTED_SHA" ]]; then
      clean_env node "$COMPATIBILITY" release "$REPO" "$POLICY_SHA" "$OLD_SHA" "$ACCEPTED_RELEASE"
    fi
    clean_env node "$COMPATIBILITY" release "$REPO" "$POLICY_SHA" "$SHA" "$ACCEPTED_RELEASE"
  elif [[ -e "$RECORD/auto-compatibility.json" || -L "$RECORD/auto-compatibility.json" ]]; then
    fail "Compatibility acceptance must use its pinned deployment policy"
  fi
  git diff --quiet "$OLD_SHA" "$SHA" -- model lib/mongodb.ts lib/loyalty lib/pos \
    lib/historical-payment-review.mjs lib/checkout-pricing.ts lib/appointments \
    ':(glob)lib/hybrid-checkout*.ts' ':(glob)app/api/**/payment*/**' \
    app/api/wallet app/api/orders app/api/admin/loyalty app/api/admin/order app/api/admin/orders \
    ':(glob)scripts/migrate-*' ':(glob)scripts/reconcile-*' ':(glob)scripts/*payment*' \
    ops/vps-manual-approval ':(glob)ops/systemd/kermanatari-payment-cleanup*' ||
    fail "Candidate changes protected database or financial paths; explicit approval and supervised rollout required"
  pm2_web "$CURRENT" true dotenv || fail "Live PM2 process disagrees with the accepted release"
  [[ -n "$VERIFY_DIR" ]] || extract_verifier
  auto_runtime "$CURRENT"
  PROTECTED_BACKUP_ARCHIVE=$(clean_env node -e '
    const approval = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
    if (!/^mongo-\d{8}T\d{6}Z\.archive\.gz$/.test(approval.backupArchive)) process.exit(1);
    console.log(approval.backupArchive);
  ' "$ACCEPTED_APPROVAL")
  prune_auto_releases || fail "Release retention failed"
  disk_headroom 4194304
fi

# Reuse the approved fresh archive for a supervised release. Automatic
# deployment still takes its own verified backup before installing or building.
if [[ "$MODE" == --pinned-fallback ]]; then
  verify_pin backup
elif [[ -z "$MODE" ]]; then
  BACKUP_SCRIPT="$(mktemp)"
  git show "$SHA:scripts/backup-vps.sh" > "$BACKUP_SCRIPT"
  clean_env env DEPLOY_ROOT="$ROOT" PRODUCTION_ENV_FILE="$ENV_FILE" \
    PROTECTED_BACKUP_ARCHIVE="$PROTECTED_BACKUP_ARCHIVE" bash "$BACKUP_SCRIPT" predeploy
fi
RELEASE="$ROOT/releases/$SHA"
STAMP="$ROOT/state/prepared-$SHA"
if [[ -z "$MODE" ]]; then
  [[ ! -L "$RELEASE" && "$RELEASE" != "$CURRENT" ]] || fail "Invalid automatic release path"
  MANAGED="$ROOT/state/auto-built-$SHA"
  if [[ ! -e "$MANAGED" && ! -L "$MANAGED" ]]; then
    [[ ! -e "$RELEASE" ]] || fail "Existing unowned release requires review"
    (set -o noclobber; : > "$MANAGED")
  fi
  [[ -f "$MANAGED" && ! -L "$MANAGED" && -O "$MANAGED" ]] || fail "Invalid automatic release marker"
fi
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
if [[ -z "$MODE" ]]; then
  [[ -z "$(git status --porcelain --untracked-files=no)" ]] || fail "Candidate worktree has tracked changes"
  if [[ -e "$CURRENT/public/uploads" || -L "$CURRENT/public/uploads" ]]; then
    uploads=$(readlink -e -- "$CURRENT/public/uploads")
    [[ "$uploads" == "$ROOT/shared/uploads" && -d "$uploads" ]] ||
      fail "Local production uploads must be bound to the shared uploads directory"
    [[ ! -e public/uploads && ! -L public/uploads ]] ||
      [[ -L public/uploads && "$(readlink -e public/uploads)" == "$uploads" ]] ||
      fail "Candidate upload path conflicts with shared uploads"
    ln -sfnT -- "$uploads" public/uploads
  fi
fi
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
    [[ ! -L .next && ! -L node_modules ]] || fail "Invalid candidate build paths"
    rm -rf -- "$RELEASE/.next"
  fi
  ln -sfnT "$ENV_FILE" "$RELEASE/.env"
  if [[ -n "$MODE" ]]; then
    clean_env env -u NODE_ENV npm ci --no-audit --no-fund
    clean_env env NODE_OPTIONS="--max-old-space-size=1536" NEXT_DEPLOY_VALIDATED_SHA="$SHA" npm run build ||
      { echo "Candidate build failed" >&2; exit 1; }
  else
    for layer in .env.local .env.production .env.production.local; do
      [[ ! -e "$layer" && ! -L "$layer" ]] || fail "Unexpected production dotenv override"
    done
    clean_env env -u NODE_ENV npm ci --no-audit --no-fund
    auto_runtime "$RELEASE"
    clean_env env NODE_OPTIONS="--max-old-space-size=1536" NEXT_DEPLOY_VALIDATED_SHA="$SHA" npm run build
    disk_headroom 1048576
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
  local hybrid=true
  if [[ "$MODE" == --pinned-fallback ]]; then hybrid=false; fi
  clean_env pm2 delete kermanatari >/dev/null 2>&1 || true
  pm2_web absent || return 1
  clean_env env PORT="$PORT" HYBRID_CHECKOUT_ENABLED="$hybrid" \
    pm2 start "$target/ecosystem.config.cjs" --only kermanatari --update-env >/dev/null 2>&1
}
health() {
  local target="$1"
  local i status chunk
  local -a curl_options=(-q --noproxy '*')
  [[ -s "$target/.next/BUILD_ID" ]] || { echo "Missing build for health target: $target" >&2; return 1; }
  chunk="$(find "$target/.next/static/chunks" -maxdepth 1 -name 'webpack-*.js' -type f -printf '%f\n' -quit)"
  [[ -n "$chunk" ]] || { echo "Missing webpack chunk for health target: $target" >&2; return 1; }
  for i in {1..15}; do
    if status="$(curl "${curl_options[@]}" -sS --max-time 8 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/auth/login" 2>/dev/null)" &&
       [[ "$status" == 200 ]] &&
       status="$(curl "${curl_options[@]}" -sS --max-time 8 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/_next/static/chunks/$chunk" 2>/dev/null)" &&
       [[ "$status" == 200 ]]; then
      return 0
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
  pm2_web "$running" false &&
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
  if restart_at "$RELEASE" && health "$RELEASE" && pm2_web "$RELEASE" false; then
    if record_running "$RELEASE" "$OLD" "$SHA"; then echo "Healthy release: $SHA"; exit 0; fi
    echo "CRITICAL: Candidate healthy but release state persistence failed; keep traffic closed" >&2
    exit 1
  fi
  echo "Candidate unhealthy; restoring pinned fallback" >&2
  if restart_at "$OLD" && health "$OLD" && pm2_web "$OLD" false; then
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
public_health() {
  local path status
  for path in / /auth/login; do
    status=$(curl -q --noproxy '*' -fsS --max-time 10 -o /dev/null -w '%{http_code}' "https://kermanatari.ir$path") || return 1
    [[ "$status" == 200 ]] || return 1
  done
}
persist_auto() {
  local running="$1" previous="$2" commit="$3"
  clean_env pm2 save >/dev/null &&
    set_link current "$running" &&
    set_link previous "$previous" &&
    printf '%s\n' "$commit" > "$ROOT/state/deployed.tmp" &&
    mv -fT -- "$ROOT/state/deployed.tmp" "$ROOT/state/deployed" &&
    rm -- "$JOURNAL"
}
rollback_auto() {
  trap '' HUP INT TERM
  echo "Activation failed; restoring $OLD_SHA" >&2
  if restart_at "$OLD" && health "$OLD" && pm2_web "$OLD" true && persist_auto "$OLD" "$PREVIOUS" "$OLD_SHA"; then
    echo "Rollback healthy locally: $OLD_SHA" >&2
    public_health || echo "Production ingress still fails after rollback" >&2
  else
    echo "CRITICAL: Rollback or state recovery failed; further deployments blocked by $JOURNAL" >&2
  fi
  exit 1
}
# The web service and state must still match after the isolated build.
auto_runtime "$OLD"
auto_runtime "$RELEASE"
pm2_web "$OLD" true dotenv || fail "Production process changed during the build"
health "$OLD" || fail "Current release failed pre-switch health checks"
trap '[[ ! -f "$JOURNAL" ]] || rollback_auto; exit 1' HUP INT TERM
(set -o noclobber; printf 'candidate=%s\ncurrent=%s\nprevious=%s\n' "$SHA" "$OLD" "$PREVIOUS" > "$JOURNAL")
echo "Activating $SHA"
if restart_at "$RELEASE" && health "$RELEASE" && pm2_web "$RELEASE" true && public_health &&
   persist_auto "$RELEASE" "$OLD" "$SHA"; then
  echo "Healthy release: $SHA; previous was $OLD_SHA"
  exit 0
fi
rollback_auto

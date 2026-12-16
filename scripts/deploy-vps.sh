#!/usr/bin/env bash
# Run as the production PM2 owner from an operator-installed policy directory.
set -Eeuo pipefail
umask 077
fail() { echo "$*" >&2; exit 1; }
SHA="${1:-}"
MODE="${2:-}"
SUPERVISED="${3:-}"
[[ "$SHA" =~ ^[a-f0-9]{40}$ && "$#" -le 3 ]] || fail "Expected a full published commit SHA"
case "$MODE:$SUPERVISED" in
  --prepare:|--manual-prepared:|--manual-prepared:--supervised) ;;
  *) fail "Usage: deploy-vps.sh SHA {--prepare|--manual-prepared [--supervised]}" ;;
esac
SCRIPTS="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
REPO="${REPO_DIR:-$HOME/projects/kerman_next14_downgrid}"
ROOT="${DEPLOY_ROOT:-$HOME/projects/kermanatari-deploy}"
PORT="${PORT:-3000}"
[[ "$PORT" =~ ^[0-9]{2,5}$ ]] || fail "Invalid listener port"
export NVM_DIR="$HOME/.nvm"
[[ -s "$NVM_DIR/nvm.sh" ]] || fail "nvm missing"
source "$NVM_DIR/nvm.sh"
nvm use 24 >/dev/null
command -v pm2 >/dev/null || fail "PM2 missing"
mkdir -p "$ROOT/releases" "$ROOT/state"
ROOT="$(readlink -e -- "$ROOT")"
for dir in "$ROOT/state" "$ROOT/releases"; do
  [[ "$(readlink -e -- "$dir")" == "$dir" && -O "$dir" ]] || fail "Invalid deployment directory"
done
STATE="$ROOT/state"
[[ ! -L "$STATE/deploy.lock" ]] || fail "Invalid deployment lock path"
exec 9>>"$STATE/deploy.lock"
flock -n 9 || { echo "Another deployment is running"; exit 75; }
JOURNAL="$STATE/manual-transition"
for scratch in "$JOURNAL" "$STATE/auto-transition" "$STATE/pinned-transition" \
  "$STATE/enable-auto-deploy" "$ROOT/current.next" "$ROOT/previous.next" "$STATE/deployed.tmp"; do
  [[ ! -e "$scratch" && ! -L "$scratch" ]] || fail "Resolve deployment state at $scratch"
done
clean_env() {
  env -i HOME="$HOME" PATH="$PATH" USER="$(id -un)" LOGNAME="$(id -un)" \
    PM2_HOME="${PM2_HOME:-$HOME/.pm2}" NODE_ENV=production "$@" 8>&- 9>&-
}
verify() { clean_env node "$SCRIPTS/verify-pinned-fallback.mjs" "$@"; }
git_repo() { git -C "$REPO" "$@"; }
export GIT_TERMINAL_PROMPT=0
SSH_GIT='ssh -o HostName=ssh.github.com -p 443 -o BatchMode=yes -o ConnectTimeout=15 -o StrictHostKeyChecking=yes'
published() {
  git_repo -c core.sshCommand="$SSH_GIT" fetch --atomic --quiet --no-tags origin \
    refs/heads/main:refs/remotes/origin/main refs/heads/vps-release:refs/remotes/origin/vps-release
  [[ "$(git_repo rev-parse 'refs/remotes/origin/vps-release^{commit}')" == "$SHA" ]] ||
    fail "Candidate is no longer the published validated release"
  git_repo merge-base --is-ancestor "$SHA" refs/remotes/origin/main || fail "Candidate is outside main"
}
published
[[ -L "$ROOT/current" && -f "$STATE/deployed" && ! -L "$STATE/deployed" ]] || fail "Missing active release state"
OLD="$(readlink -e -- "$ROOT/current")"
OLD_SHA="$(<"$STATE/deployed")"
[[ "$OLD_SHA" =~ ^[a-f0-9]{40}$ && "$OLD" == "$ROOT/releases/$OLD_SHA" ]] || fail "Active release state disagrees"
RELEASE="$ROOT/releases/$SHA"
if [[ "$RELEASE" == "$OLD" ]]; then echo "Already active: $SHA"; exit 0; fi
git_repo merge-base --is-ancestor "$OLD_SHA" "$SHA" || fail "Candidate diverges from the current release"
PREVIOUS=""
if [[ -L "$ROOT/previous" ]]; then
  PREVIOUS="$(readlink -e -- "$ROOT/previous")" || fail "Broken rollback pointer"
elif [[ -e "$ROOT/previous" ]]; then
  fail "Invalid rollback pointer"
fi
[[ "$RELEASE" != "$PREVIOUS" && ! -L "$RELEASE" ]] || fail "Candidate conflicts with retained rollback"
[[ -L "$OLD/.env" ]] || fail "Active release lacks the shared environment binding"
ENV_FILE="$(readlink -e -- "${PRODUCTION_ENV_FILE:-$OLD/.env}")"
[[ "$ENV_FILE" == "$(readlink -e -- "$OLD/.env")" ]] || fail "Production environment disagrees with active release"
env_digest() { sha256sum -- "$ENV_FILE" | cut -d ' ' -f 1; }
ENV_DIGEST="$(env_digest)"
disk_headroom() {
  local dir available
  for dir in "$ROOT" "$HOME"; do
    available="$(df -Pk -- "$dir" | awk 'END {print $4}')"
    [[ "$available" =~ ^[0-9]+$ && "$available" -ge "$1" ]] || fail "Insufficient disk space at $dir"
  done
}
disk_headroom 1048576
STAMP="$STATE/prepared-$SHA"
if [[ "$MODE" == --prepare && ! -e "$STAMP" && ! -L "$STAMP" ]]; then
  disk_headroom 4194304
  if [[ ! -d "$RELEASE" ]]; then git_repo worktree add --detach "$RELEASE" "$SHA"; fi
  verify source "$RELEASE" "$SHA"
  [[ ! -e "$RELEASE/.next" && ! -L "$RELEASE/.next" &&
     ! -e "$RELEASE/node_modules" && ! -L "$RELEASE/node_modules" ]] || fail "Unverified build or dependencies already present"
  [[ ! -e "$RELEASE/.env" && ! -L "$RELEASE/.env" ]] || fail "Unexpected existing candidate environment"
  ln -sT -- "$ENV_FILE" "$RELEASE/.env"
  (
    cd -- "$RELEASE"
    clean_env env -u NODE_ENV npm ci --no-audit --no-fund
    clean_env env NODE_OPTIONS="--max-old-space-size=1536" NEXT_DEPLOY_VALIDATED_SHA="$SHA" npm run build
  )
  verify runtime "$RELEASE" "$SHA" "$ENV_FILE" "$PORT" >/dev/null
  [[ "$(env_digest)" == "$ENV_DIGEST" ]] || fail "Production environment changed during build"
  digest="$(verify release-digest "$RELEASE")"
  (set -o noclobber; printf '%s\n' "$digest" > "$STAMP")
fi
verify prepared "$RELEASE" "$SHA" "$STAMP"
HYBRID="$(verify runtime "$RELEASE" "$SHA" "$ENV_FILE" "$PORT")"
[[ "$HYBRID" == true || "$HYBRID" == false ]] || fail "Invalid Hybrid Checkout setting"
if [[ "$MODE" == --prepare ]]; then
  echo "Prepared validated release $SHA"
  exit 0
fi
verify prepared "$OLD" "$OLD_SHA" "$STATE/prepared-$OLD_SHA"
[[ "$(verify runtime "$OLD" "$OLD_SHA" "$ENV_FILE" "$PORT")" == "$HYBRID" ]] ||
  fail "Active release runtime disagrees with candidate"

pm2_web() {
  clean_env pm2 jlist 2>/dev/null | verify pm2 "$1" "$PORT" "$HYBRID" "$ENV_FILE"
}
health() {
  local target="$1" attempt chunk
  chunk="$(find "$target/.next/static/chunks" -maxdepth 1 -name 'webpack-*.js' -type f -printf '%f\n' -quit)"
  [[ -n "$chunk" ]] || return 1
  for attempt in {1..15}; do
    if health_url "http://127.0.0.1:$PORT/auth/login" &&
       health_url "http://127.0.0.1:$PORT/_next/static/chunks/$chunk"; then return 0; fi
    sleep 3
  done
  return 1
}
health_url() {
  local code
  code="$(curl -q --noproxy '*' -fsS --max-time 8 -o /dev/null -w '%{http_code}' "$1")" && [[ "$code" == 200 ]]
}
public_settings_health() {
  curl -q --noproxy '*' -fsS --max-time 20 -H "Host: kermanatari.ir" "http://127.0.0.1:$PORT/" |
    verify rendered-public-settings "$1" "$ENV_FILE" "$PORT"
}
public_health() { health_url https://kermanatari.ir/ && health_url https://kermanatari.ir/auth/login; }

CLASS="$(verify classify "$REPO" "$OLD_SHA" "$SHA")"
case "$CLASS" in
  ordinary) ;;
  financial)
    [[ "$SUPERVISED" == --supervised ]] || fail "Payment, financial pricing, or sensitive migration changes require supervised activation"
    verify supervision "$ROOT/shared/financial-release.json" "$OLD_SHA" "$SHA" "$RELEASE"
    ;;
  *) fail "Unrecognized deployment classification" ;;
esac
if ! verify fresh-backup "$ROOT"; then
  clean_env env DEPLOY_ROOT="$ROOT" PRODUCTION_ENV_FILE="$ENV_FILE" bash "$SCRIPTS/backup-vps.sh" predeploy
  verify fresh-backup "$ROOT"
fi
published
pm2_web "$OLD" && health "$OLD" && public_settings_health "$OLD" ||
  fail "Active process or pre-switch health verification failed"
[[ "$(env_digest)" == "$ENV_DIGEST" ]] || fail "Production environment changed during verification"
if [[ "$CLASS" == financial ]]; then
  clean_env node --env-file="$ROOT/shared/mongo-audit.env" "$SCRIPTS/audit-supervised-payment-drain.mjs" \
    --release "$RELEASE" "$ENV_FILE"
fi
restart_at() {
  local target="$1"
  clean_env pm2 delete kermanatari >/dev/null 2>&1 || true
  pm2_web absent || return 1
  clean_env env PORT="$PORT" HYBRID_CHECKOUT_ENABLED="$HYBRID" \
    pm2 start "$target/ecosystem.config.cjs" --only kermanatari --update-env >/dev/null 2>&1
}
set_link() {
  local name="$1" target="$2"
  if [[ -z "$target" ]]; then rm -f -- "$ROOT/$name"; return; fi
  ln -sfnT -- "$target" "$ROOT/$name.next" && mv -Tf -- "$ROOT/$name.next" "$ROOT/$name"
}
persist() {
  local running="$1" previous="$2" commit="$3"
  clean_env pm2 save >/dev/null &&
    set_link current "$running" &&
    set_link previous "$previous" &&
    printf '%s\n' "$commit" > "$STATE/deployed.tmp" &&
    mv -fT -- "$STATE/deployed.tmp" "$STATE/deployed"
}
rollback() {
  trap '' HUP INT TERM
  echo "Activation failed; restoring $OLD_SHA" >&2
  if restart_at "$OLD" && health "$OLD" && pm2_web "$OLD" && public_settings_health "$OLD" &&
     persist "$OLD" "$PREVIOUS" "$OLD_SHA"; then
    rm -- "$JOURNAL"
    echo "Rollback healthy locally: $OLD_SHA" >&2
    public_health || echo "Production ingress still fails after rollback" >&2
  else
    echo "CRITICAL: Rollback or state recovery failed; further deployments blocked by $JOURNAL" >&2
  fi
  exit 1
}
prune_releases() {
  local retired old_sha marker tracked extra used
  used="$(clean_env pm2 jlist | verify used-releases)" || return 1
  for retired in "$ROOT"/releases/*; do
    old_sha="${retired##*/}"
    [[ "$old_sha" =~ ^[a-f0-9]{40}$ && -d "$retired" && ! -L "$retired" && -O "$retired" ]] || continue
    [[ "$retired" != "$RELEASE" && "$retired" != "$OLD" && "$retired" != "$PREVIOUS" ]] || continue
    [[ $'\n'$used$'\n' != *$'\n'"$retired"$'\n'* && $'\n'$used != *$'\n'"$retired/"* ]] || continue
    marker="$STATE/prepared-$old_sha"
    if [[ ! -e "$marker" ]]; then marker="$STATE/auto-built-$old_sha"; fi
    [[ -f "$marker" && ! -L "$marker" && -O "$marker" ]] || continue
    [[ "$(git -C "$retired" rev-parse --show-toplevel)" == "$retired" &&
       "$(git -C "$retired" rev-parse HEAD)" == "$old_sha" ]] || continue
    [[ ! -e "$retired/public/uploads" || -L "$retired/public/uploads" ]] || continue
    tracked="$(git -C "$retired" status --porcelain --untracked-files=no)" || return 1
    extra="$(git -C "$retired" clean -ndx -- . ':(exclude).env' ':(exclude).next' \
      ':(exclude)node_modules' ':(exclude)next-env.d.ts' ':(exclude)tsconfig.tsbuildinfo' \
      ':(exclude)public/uploads')" || return 1
    [[ -z "$tracked" && -z "$extra" ]] || continue
    git_repo worktree remove --force -- "$retired" || return 1
    rm -- "$marker" || return 1
    echo "Removed retired release $old_sha"
  done
}
trap '[[ ! -f "$JOURNAL" ]] || rollback; exit 1' HUP INT TERM
(set -o noclobber; printf 'candidate=%s\ncurrent=%s\nprevious=%s\n' "$RELEASE" "$OLD" "$PREVIOUS" > "$JOURNAL")
echo "Activating prepared release $SHA"
if restart_at "$RELEASE" && health "$RELEASE" && pm2_web "$RELEASE" && public_settings_health "$RELEASE" && public_health &&
   [[ "$(env_digest)" == "$ENV_DIGEST" ]] && persist "$RELEASE" "$OLD" "$SHA"; then
  rm -- "$JOURNAL"
  trap - HUP INT TERM
  echo "Healthy release: $SHA; rollback: $OLD_SHA; Hybrid Checkout: $HYBRID"
  prune_releases || echo "Warning: release cleanup was incomplete" >&2
  exit 0
fi
rollback

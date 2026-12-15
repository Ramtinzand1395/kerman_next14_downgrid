#!/usr/bin/env bash
# Run on the production VPS as the existing PM2 owner.
# deploy INDEX_CHANGE APPROVED_ATLAS_SRV_HOST
# deploy-prepared-e02 RELEASE_APPROVAL_REFERENCE APPROVED_ATLAS_SRV_HOST
# enable-auto RELEASE_RECORD_DIR APPROVED_ACCEPTANCE_REFERENCE
# enable-auto-compatible RELEASE_RECORD_DIR APPROVED_ACCEPTANCE_REFERENCE
set +x
set -Eeuo pipefail
umask 077

candidate="${RELEASE_CANDIDATE_SHA:-}"
rollback=abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54
baseline=7a4c7cad89aff25b3a818cdb0fdc3b416e89ab20
reviewed_application=e02e53a39328cc636992dc375fec41b5114e387b
origin=https://kermanatari.ir
private="$HOME/.config/kermanatari"
repo="${REPO_DIR:-$HOME/projects/kerman_next14_downgrid}"
root="${DEPLOY_ROOT:-$HOME/projects/kermanatari-deploy}"
shared="${PRODUCTION_ENV_FILE:-$repo/.env}"
pm2_home="${PM2_HOME:-$HOME/.pm2}"
port="${PORT:-3000}"
approval="$private/pinned-fallback.json"
credentials="$private/mongo-profile-payment-index.env"
review_credentials="$private/mongo-audit.env"
audit="${AUDIT_CHECKOUT:-$HOME/projects/kermanatari-payment-audit}"
ssh_git='ssh -o HostName=ssh.github.com -p 443 -o BatchMode=yes -o ConnectTimeout=15 -o StrictHostKeyChecking=yes'

die() { printf '%s\n' "$*" >&2; exit 1; }
absent() { [[ ! -e "$1" && ! -L "$1" ]]; }
protected_file() {
  [[ -f "$1" && ! -L "$1" && -O "$1" && "$(stat -c '%a' -- "$1")" == 600 ]]
}
owned_file() { [[ -f "$1" && ! -L "$1" && -O "$1" ]]; }
ref() { git -C "$repo" -c core.sshCommand="$ssh_git" "$@"; }
clean() {
  env -i HOME="$HOME" PATH="$PATH" USER="$(id -un)" LOGNAME="$(id -un)" \
    PM2_HOME="$pm2_home" NODE_ENV=production "$@" 8>&- 9>&-
}
http_200() {
  [[ "$(curl -q --noproxy '*' -sS --max-time 10 -o /dev/null -w '%{http_code}' "$1")" == 200 ]]
}
pm2_view() {
  clean pm2 jlist 2>/dev/null | clean node -e '
    try {
      const fs = require("node:fs");
      const apps = JSON.parse(fs.readFileSync(0));
      const web = apps.filter(app => app.name === "kermanatari");
      const [app] = web;
      if (web.length !== 1 || app.pm2_env.status !== "online" ||
          app.pm2_env.exec_mode !== "fork_mode" || !Number.isSafeInteger(app.pid) || app.pid < 1) process.exit(1);
      const cwd = fs.realpathSync("/proc/" + app.pid + "/cwd");
      if (process.argv[1]) {
        const env = fs.readFileSync("/proc/" + app.pid + "/environ", "utf8").split("\0");
        const hybrid = env.find(value => value.startsWith("HYBRID_CHECKOUT_ENABLED="));
        if (!env.includes("PORT=" + process.argv[2]) ||
            (hybrid !== "HYBRID_CHECKOUT_ENABLED=" + process.argv[1] && (hybrid || process.argv[1] !== "true"))) process.exit(1);
      }
      console.log(cwd);
      console.log(JSON.stringify(apps.filter(entry => entry !== app)
        .sort((a, b) => a.pm_id - b.pm_id)
        .map(entry => [entry.name, entry.pm_id, entry.pid, entry.pm2_env.status])));
    } catch { process.exit(1); }' "${1:-}" "$port"
}
candidate_health() {
  local view chunk
  view=$(pm2_view "${1:-false}") || die 'Candidate PM2 process is unhealthy or misconfigured.'
  [[ "${view%%$'\n'*}" == "$release" && "$(git -C "$release" rev-parse HEAD)" == "$candidate" &&
     "$(readlink -e -- "$root/current")" == "$release" &&
     "$(readlink -e -- "$root/previous")" == "$artifact" &&
     "$(<"$state/deployed")" == "$candidate" ]] || die 'Candidate or rollback state does not match the release.'
  chunk=$(find "$release/.next/static/chunks" -maxdepth 1 -type f -name 'webpack-*.js' -printf '%f\n' -quit)
  [[ "$chunk" =~ ^webpack-[a-zA-Z0-9._-]+\.js$ ]] || die 'Candidate webpack chunk is missing.'
  http_200 "http://127.0.0.1:$port/auth/login" &&
    http_200 "http://127.0.0.1:$port/_next/static/chunks/$chunk" &&
    http_200 "$origin/" && http_200 "$origin/auth/login" || die 'Production HTTP acceptance checks failed.'
}

[[ "$#" == 3 && ( "$1" == deploy || "$1" == deploy-prepared-e02 || "$1" == enable-auto || "$1" == enable-auto-compatible ) ]] ||
  die 'Use deploy INDEX_CHANGE ATLAS_SRV_HOST, deploy-prepared-e02 RELEASE_APPROVAL_REFERENCE ATLAS_SRV_HOST, or enable-auto[-compatible] RELEASE_RECORD_DIR ACCEPTANCE_REFERENCE'
[[ "$candidate" =~ ^[0-9a-f]{40}$ ]] || die 'Set RELEASE_CANDIDATE_SHA to the full reviewed compatibility release SHA.'
[[ "$(uname -s)" == Linux ]] || die 'Run this script on the production Linux VPS.'
[[ "$port" =~ ^[0-9]{2,5}$ ]] || die 'Invalid production port.'
root=$(readlink -e -- "$root")
repo=$(readlink -e -- "$repo")
state="$root/state"
release="$root/releases/$candidate"
artifact="$root/rollback-artifacts/$rollback"
pin="$state/require-pinned-fallback"
auto="$state/enable-auto-deploy"
[[ "$(readlink -e -- "$state")" == "$state" && -O "$state" &&
   -d "$private" && ! -L "$private" && -O "$private" ]] || die 'Deployment state or private directory is invalid.'
private_mode=$(stat -c '%a' -- "$private")
(( (8#$private_mode & 8#022) == 0 )) || die 'The private configuration directory is writable by other users.'

export NVM_DIR="$HOME/.nvm" GIT_TERMINAL_PROMPT=0
source "$NVM_DIR/nvm.sh"
nvm use 24 >/dev/null
[[ -S "$pm2_home/rpc.sock" && -r "$pm2_home/pm2.pid" ]] || die 'Existing PM2 daemon is unavailable.'
daemon=$(<"$pm2_home/pm2.pid")
[[ "$daemon" =~ ^[1-9][0-9]*$ ]] && kill -0 "$daemon" || die 'Existing PM2 daemon is unavailable.'

[[ ! -L "$state/poll.lock" && ! -L "$state/deploy.lock" ]] || die 'Unexpected lock symlink.'
exec 8>>"$state/poll.lock"
flock -n 8 || die 'Release poller is busy. Retry when it finishes.'
exec 9>>"$state/deploy.lock"
flock -n 9 || die 'Another deployment is in progress.'
absent "$auto" || die 'Disable automatic deployment before starting the supervised release.'
absent "$state/pinned-transition" || die 'An interrupted pinned transition requires operator review.'
absent "$state/auto-transition" || die 'An interrupted automatic activation requires operator review.'

ref fetch --quiet --no-tags origin refs/heads/main:refs/remotes/origin/main \
  refs/heads/vps-release:refs/remotes/origin/vps-release
published=$(git -C "$repo" rev-parse refs/remotes/origin/vps-release)
git -C "$repo" merge-base --is-ancestor "$published" refs/remotes/origin/main ||
  die 'Published release must come from main.'

if [[ "$1" == enable-auto || "$1" == enable-auto-compatible ]]; then
  [[ "${AUTO_WORKFLOW_SHA:-}" == "$published" ]] &&
    git -C "$repo" merge-base --is-ancestor "$candidate" "$published" ||
    die 'Set AUTO_WORKFLOW_SHA to the reviewed, published main SHA descended from the accepted live release.'
  record=$(readlink -e -- "$2")
  [[ "$(dirname -- "$record")" == "$private" && "${record##*/}" == profile-release.* &&
     -d "$record" && -O "$record" && "$(stat -c '%a' -- "$record")" == 700 ]] ||
    die 'Use the private release record directory printed by the deploy command.'
  protected_file "$record/deployed" && [[ "$(<"$record/deployed")" == "$candidate" ]] ||
    die 'The release record does not show a successful deployment.'
  [[ "$3" =~ ^[A-Za-z0-9][A-Za-z0-9._/-]{2,119}$ ]] || die 'Supply the approved production acceptance record reference.'
  # This operator action attests that supervised production acceptance and the
  # approved return to polling have both completed. Never generate this evidence.
  candidate_health true
  approval_source="$record/pinned-fallback.json"
  if ! absent "$approval"; then
    absent "$approval_source" || die 'Pinned approval archival requires operator review.'
    approval_source="$approval"
  fi
  protected_file "$approval_source" || die 'Missing protected pinned approval.'
  clean node -e '
    const approval = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
    if (approval.candidateSha !== process.argv[2]) process.exit(1);
  ' "$approval_source" "$candidate" || die 'Pinned approval does not match the live acceptance record.'
  verifier="$(dirname -- "${BASH_SOURCE[0]}")/verify-pinned-fallback.mjs"
  clean node "$verifier" auto-runtime "$root" "$shared" "$approval_source" "$candidate" "$port" "$release" ||
    die 'Hybrid-enabled production runtime or historical review binding failed verification.'
  if [[ "$1" == enable-auto-compatible ]]; then
    compatibility="$(dirname -- "${BASH_SOURCE[0]}")/verify-auto-compatibility.mjs"
    clean node "$compatibility" approval "$record/auto-compatibility.json" "$release" "$candidate" "$3" &&
      clean node "$compatibility" bootstrap "$repo" "$candidate" "$published" "$release" ||
      die 'Linked-payment compatibility acceptance is incomplete.'
  else
    absent "$record/auto-compatibility.json" || die 'Use the reviewed compatibility handoff for this record.'
  fi
  [[ -s "$artifact/.next/BUILD_ID" && "$(git -C "$artifact" rev-parse HEAD)" == "$rollback" ]] ||
    die 'Retained pinned fallback artifact is missing or invalid.'
  systemctl --user is-active --quiet kermanatari-release-poll.timer
  if absent "$record/acceptance-ref"; then
    (set -o noclobber; printf '%s\n' "$3" > "$record/acceptance-ref")
  else
    protected_file "$record/acceptance-ref" && [[ "$(<"$record/acceptance-ref")" == "$3" ]] ||
      die 'Existing acceptance evidence requires operator review.'
  fi
  mkdir -p -- "$root/shared"
  [[ "$(readlink -e -- "$root/shared")" == "$root/shared" ]] || die 'Invalid shared scripts directory.'
  for script in poll-vps-release.sh backup-vps.sh; do
    temp=$(mktemp "$root/shared/.$script.XXXXXX")
    git -C "$repo" show "$published:scripts/$script" > "$temp"
    bash -n "$temp"
    mv -fT -- "$temp" "$root/shared/$script"
  done
  # Both controls require manual mode while active. Retain them with the evidence.
  if ! absent "$approval"; then
    protected_file "$approval" && absent "$record/pinned-fallback.json" ||
      die 'Pinned approval archival requires operator review.'
    mv -T -- "$approval" "$record/pinned-fallback.json"
  fi
  if ! absent "$pin"; then
    owned_file "$pin" && absent "$record/require-pinned-fallback" ||
      die 'Pinned marker archival requires operator review.'
    mv -T -- "$pin" "$record/require-pinned-fallback"
  fi
  protected_file "$record/pinned-fallback.json" && owned_file "$record/require-pinned-fallback" ||
    die 'Archived pin controls are missing.'
  temp=$(mktemp "$state/.enable-auto.XXXXXX")
  printf '%s\n' "$record" > "$temp"
  if [[ "$1" == enable-auto-compatible ]]; then
    printf '%s\n' "$published" >> "$temp"
  fi
  mv -fT -- "$temp" "$auto"
  printf 'Automatic deployment enabled for accepted release %s\n' "$candidate"
  exit 0
fi

[[ "$published" == "$candidate" ]] || die 'Wait for GitHub to publish this exact supervised release.'
change="$2"
atlas_host="$3"
if [[ "$1" == deploy-prepared-e02 ]]; then
  [[ "$change" =~ ^#[1-9][0-9]*$ || "$change" =~ ^[A-Za-z0-9][A-Za-z0-9._/-]{2,119}$ ]] ||
    die 'Supply the owner-approved release reference.'
  git -C "$repo" merge-base --is-ancestor "$reviewed_application" "$candidate" &&
    git -C "$repo" diff --quiet "$reviewed_application" "$candidate" -- . \
      ':(exclude)docs/supervised-release-e02e53a.md' ':(exclude)hybrid-checkout.test.mjs' \
      ':(exclude)ops/vps-manual-approval' ':(exclude)scripts/audit-supervised-payment-drain.mjs' \
      ':(exclude)scripts/release-profile-support-email-wallet.sh' ':(exclude)scripts/verify-pinned-fallback.mjs' ||
    die 'This procedure only accepts the reviewed e02e53a application with its release tooling.'
  git -C "$repo" show "$candidate:ops/vps-manual-approval" |
    grep -Fx -- "Approval-Reference: $change" >/dev/null ||
    die 'Published ops/vps-manual-approval does not record this owner approval.'
  baseline=768b24b5372a04d48e1a06156a5ad723787bd77c
else
  [[ "$change" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$ ]] || die 'Supply the approved additive-index change ID.'
  protected_file "$credentials" || die 'Scoped migration credential must be a private mode-0600 file.'
fi
[[ "$atlas_host" =~ ^[a-z0-9.-]+\.mongodb\.net$ ]] || die 'Supply the approved production Atlas SRV host.'
protected_file "$approval" || die 'Owner-approved pinned fallback and payment readiness evidence are required.'
if [[ "$1" == deploy-prepared-e02 ]]; then
  protected_file "$review_credentials" || die 'Use the protected read-only payment audit credential.'
  prepared_build=$(<"$release/.next/BUILD_ID")
  [[ "$prepared_build" =~ ^[A-Za-z0-9_-]+$ ]] || die 'The prepared BUILD_ID is missing or invalid.'
  audit="$release"
else
  [[ "$(git -C "$audit" rev-parse "HEAD:package-lock.json")" == "$(git -C "$repo" rev-parse "$candidate:package-lock.json")" &&
     -r "$audit/node_modules/mongodb/package.json" ]] || die 'The audit checkout needs the candidate lockfile and its installed MongoDB driver.'
  git -C "$audit" diff --quiet HEAD -- package-lock.json || die 'The audit checkout lockfile has local changes.'
fi
live=$(pm2_view) || die 'Cannot verify the running web process.'
running="${live%%$'\n'*}"
[[ "$(git -C "$running" rev-parse HEAD)" == "$baseline" ]] || die 'Live web SHA changed from the approved production baseline.'
if absent "$root/current"; then
  [[ "$running" == "$repo" ]] && absent "$state/deployed" || die 'Live web and release state disagree.'
else
  [[ -L "$root/current" && "$(readlink -e -- "$root/current")" == "$running" ]] ||
    die 'Live web and current release disagree.'
  if ! absent "$state/deployed"; then
    [[ "$(<"$state/deployed")" == "$baseline" ]] || die 'Recorded deployment differs from the baseline.'
  fi
fi
[[ -z "$(git -C "$repo" status --porcelain --untracked-files=no)" ]] ||
  die 'The production checkout contains tracked changes.'
[[ ! -e "$root/previous" || -L "$root/previous" ]] || die 'Previous release pointer is invalid.'
for path in "$root/current.next" "$root/previous.next" "$state/deployed.tmp" "$state/pinned-transition.tmp"; do
  absent "$path" || die 'Existing deployment scratch state requires operator review.'
done
http_200 "$origin/" && http_200 "$origin/auth/login" || die 'The existing production website failed its health check.'

record=$(mktemp -d "$private/profile-release.XXXXXXXX")
printf 'Private release record: %s\n' "$record"
git -C "$repo" show "$candidate:scripts/deploy-vps.sh" > "$record/deploy-vps.sh"
if [[ "$1" == deploy ]]; then
  for file in migrate-payment-readiness.mjs payment-readiness-indexes.mjs reconcile-owner-wallet-test-charges.mjs; do
    git -C "$repo" show "$candidate:scripts/$file" > "$record/$file"
  done
fi
mkdir -- "$record/scripts" "$record/lib"
for file in verify-pinned-fallback.mjs check-historical-payment-review.mjs reconcile-owner-wallet-test-charges.mjs; do
  git -C "$repo" show "$candidate:scripts/$file" > "$record/scripts/$file"
done
git -C "$repo" show "$candidate:lib/historical-payment-review.mjs" > "$record/lib/historical-payment-review.mjs"
ln -s -- "$(readlink -e -- "$audit/node_modules")" "$record/node_modules"
shared=$(readlink -e -- "$shared")
verify() { clean node "$record/scripts/verify-pinned-fallback.mjs" "$1" "$root" "$shared" "$approval" "$candidate" "$port"; }
verify verify ||
  die 'Pinned rollback verification failed. MongoDB was left untouched.'
protected_file "$state/prepared-$candidate" || die 'The validated prepared build stamp is required.'
clean node "$record/scripts/verify-pinned-fallback.mjs" candidate "$root" "$shared" "$approval" "$candidate" "$port" "$release" ||
  die 'Prepared candidate runtime verification failed. MongoDB was left untouched.'
verify backup || die 'The approved existing backup failed verification. MongoDB was left untouched.'
require_pin() {
  if absent "$pin"; then (set -o noclobber; : > "$pin"); fi
  owned_file "$pin" || die 'Pinned fallback requirement has an invalid marker.'
}
trap 'printf "Release stopped. Automatic deployment remains disabled. Review %s before retrying.\n" "$record" >&2' ERR
if [[ "$1" == deploy-prepared-e02 ]]; then
  [[ "$(clean node "$record/scripts/verify-pinned-fallback.mjs" release-digest "$release")" == "$(<"$state/prepared-$candidate")" ]] ||
    die 'The reviewed prepared artifact digest changed.'
  clean node --env-file="$shared" -e '
    try {
      const uri = new URL(process.env.MONGODB_URI);
      if (uri.protocol !== "mongodb+srv:" || uri.host !== process.argv[1] ||
          !["", "/", "/test"].includes(uri.pathname)) process.exit(1);
    } catch { process.exit(1); }' "$atlas_host" ||
    die 'Candidate runtime and audit must target the same approved Atlas database.'
  git -C "$repo" show "$candidate:scripts/audit-supervised-payment-drain.mjs" > "$record/scripts/audit-supervised-payment-drain.mjs"
  clean node --env-file="$review_credentials" "$record/scripts/audit-supervised-payment-drain.mjs" \
    "$atlas_host" --gate "$approval" "$change" "$candidate" "$prepared_build" > "$record/payment-drain.json" ||
    die 'Read-only payment drain or owner evidence failed. No activation was attempted.'
fi

if [[ "$1" == deploy ]]; then
  if clean node -e 'const { historicalPaymentReview } = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")); process.exitCode = historicalPaymentReview ? 0 : 1' "$approval"; then
    protected_file "$review_credentials" || die 'Historical review requires the existing protected read-only audit credential.'
    clean node --env-file="$review_credentials" "$record/scripts/check-historical-payment-review.mjs" "$approval" "$atlas_host" \
      > "$record/historical-review-preflight.json" || die 'Historical review scope failed validation. MongoDB was left untouched.'
  fi

  clean node --env-file="$credentials" -e '
    try {
      const uri = new URL(process.env.MONGODB_URI);
      if (uri.protocol !== "mongodb+srv:" || uri.host !== process.argv[1] || uri.pathname !== "/test") process.exit(1);
    } catch { process.exit(1); }' "$atlas_host" || die 'Scoped credential does not target the approved production Atlas host and database.'

  require_pin

  # The validated CLI rechecks current data and only creates Atlas M0 indexes.
  migrate() {
    clean node --env-file="$credentials" "$record/migrate-payment-readiness.mjs" \
      indexes --strategy atlas-m0 --database test "$@"
  }
  migrate --apply --approval "$change" > "$record/index-apply.log" 2>&1
  migrate > "$record/index-postflight.json" 2> "$record/index-postflight.err"
  clean node -e '
    const fs = require("node:fs");
    const report = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const entries = report.indexes;
    if (report.strategy !== "atlas-m0" || report.additiveSupport?.supported !== true ||
        entries.length !== 9 || entries.some(entry => entry.action !== "present") ||
        !entries.some(entry => entry.collection === "orders" && entry.name === "unique_payment_authority" &&
          entry.alongside === "paymentAuthority_1") ||
        !entries.some(entry => entry.collection === "couponusages" && entry.name === "unique_coupon_usage_order" &&
          entry.alongside === "order_1")) process.exit(1);
  ' "$record/index-postflight.json"
fi

require_pin

# The validated deploy script takes its own lock and rechecks the approved backup.
# Keep the polling lock and manual-only marker in place during the handoff.
flock -u 9
exec 9>&-
clean env REPO_DIR="$repo" DEPLOY_ROOT="$root" PRODUCTION_ENV_FILE="$shared" PORT="$port" \
  bash "$record/deploy-vps.sh" "$candidate" --pinned-fallback --prepared
candidate_health
after=$(pm2_view false)
[[ "${live#*$'\n'}" == "${after#*$'\n'}" ]] || die 'Non-web PM2 process state changed during the release.'
printf '%s\n' "$candidate" > "$record/deployed"
printf 'Candidate is healthy. Automatic deployment remains disabled pending supervised production acceptance.\n'

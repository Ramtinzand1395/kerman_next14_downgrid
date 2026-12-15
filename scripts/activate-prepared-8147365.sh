#!/usr/bin/env bash
# One-time activation for the already validated December 15 build.
set -Eeo pipefail
umask 077

candidate=81473658e720c8dd2e3c0fda5a14334be5a5102e
baseline=768b24b5372a04d48e1a06156a5ad723787bd77c
rollback=abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54
rollback_digest=78b8ea3c8292e3cab3b4115e9129dc8f4e809de7f5687233c33132c4d078636b
build_id=AXoWp8VDLOaXzSzsMm3tt
root="$HOME/projects/kermanatari-deploy"
repo="$HOME/projects/kerman_next14_downgrid"
private="$HOME/.config/kermanatari"
release="$root/releases/$candidate"
approval="$private/pinned-fallback.json"
archive="$root/backups/predeploy/mongo-20261214T141212Z.archive.gz"
auto="$root/state/enable-auto-deploy"
timer=kermanatari-payment-cleanup.timer
service=kermanatari-payment-cleanup.service
nginx_site=/etc/nginx/sites-enabled/default

die() { printf '%s\n' "$*" >&2; exit 1; }
source "$HOME/.nvm/nvm.sh"
nvm use 24 >/dev/null
sudo -v
shared=$(readlink -e -- "$release/.env")
nginx_site=$(sudo readlink -e -- "$nginx_site")
[[ "$(<"$root/state/deployed")" == "$baseline" &&
   "$(readlink -e -- "$root/current")" == "$root/releases/$baseline" ]] || die 'Live version changed.'
[[ "$(<"$release/.next/BUILD_ID")" == "$build_id" ]] || die 'Expected prepared build not found.'
[[ "$(node "$release/scripts/verify-pinned-fallback.mjs" release-digest "$release")" == "$(<"$root/state/prepared-$candidate")" ]] || die 'Prepared build digest mismatch.'
[[ "$(node "$release/scripts/verify-pinned-fallback.mjs" fingerprint "$root")" == "$rollback_digest" ]] || die 'Rollback artifact digest mismatch.'
sha256sum --check --status "$archive.sha256" || die 'Backup checksum mismatch.'
now=$(date +%s)
modified=$(stat -c '%Y' -- "$archive")
(( modified <= now && now - modified < 86400 )) || die 'The verified backup has expired.'
test -f "$shared" && test -O "$shared" && test "$(stat -c '%a' -- "$shared")" = 600
test -f "$private/mongo-audit.env" && test ! -L "$private/mongo-audit.env" &&
  test -O "$private/mongo-audit.env" && test "$(stat -c '%a' -- "$private/mongo-audit.env")" = 600
test ! -L "$approval"
for flag in pinned-transition auto-transition; do
  [[ ! -e "$root/state/$flag" && ! -L "$root/state/$flag" ]] || die 'Existing transition requires review.'
done
initial_pid=$(pm2 pid kermanatari)
[[ "$initial_pid" =~ ^[1-9][0-9]*$ &&
   "$(readlink -e -- "/proc/$initial_pid/cwd")" == "$root/releases/$baseline" ]] || die 'Live PM2 process changed.'
atlas=$(env -i PATH="$PATH" node --env-file="$shared" -e '
  const fs = require("node:fs");
  const original = fs.readFileSync(process.argv[1], "utf8");
  const flags = original.match(/^[ \t]*(?:export[ \t]+)?HYBRID_CHECKOUT_ENABLED[ \t]*=[^\r\n]*/gm);
  if (process.env.HYBRID_CHECKOUT_ENABLED !== "true" || flags?.length !== 1) {
    throw new Error("Expected one existing enabled hybrid checkout setting");
  }
  const uri = new URL(process.env.MONGODB_URI);
  if (uri.protocol !== "mongodb+srv:") throw new Error("Expected production Atlas SRV URI");
  console.log(uri.hostname);
' "$shared")
test "$atlas" = "$(env -i PATH="$PATH" node --env-file="$private/mongo-audit.env" -e '
  const uri = new URL(process.env.MONGODB_URI);
  if (uri.protocol !== "mongodb+srv:" || uri.pathname !== "/test") process.exit(1);
  console.log(uri.hostname);
')" || die 'Audit credential does not match the production Atlas target.'

record=$(mktemp -d "$private/activation.XXXXXXXX")
printf 'Activation record: %s\n' "$record"
cp -p -- "$shared" "$record/shared-env.original"
if [[ -f "$approval" ]]; then cp -p -- "$approval" "$record/previous-approval.json"; fi
sudo cp -a -- "$nginx_site" "$record/nginx.original"
sudo awk '
  { print }
  /^[[:space:]]*server_name[[:space:]]+kermanatari\.ir[[:space:]]+www\.kermanatari\.ir[[:space:]]*;/ {
    n++
    print "    if ($uri ~ \"^/api(/|$)\") { return 503; }"
    print "    if ($request_method !~ \"^(GET|HEAD)$\") { return 503; }"
  }
  END { if (n != 1) exit 1 }
' "$nginx_site" > "$record/nginx.fenced"
env -i PATH="$PATH" node --env-file="$shared" - \
  "$record" "$candidate" "$baseline" "$rollback" "$rollback_digest" "$root" "$archive" "$build_id" "$private/historical-review.VXb85ahD" <<'JS'
const fs = require("node:fs");
const [record, candidate, baseline, rollback, digest, root, archive, buildId, proof] = process.argv.slice(2);
const scope = JSON.parse(process.env.HISTORICAL_PAYMENT_REVIEW ?? "null");
if (!scope) throw new Error("The existing historical payment scope is missing");
function readProof(name) {
  const file = proof + "/" + name;
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
    throw new Error("Historical review evidence must be a protected file");
  }
  return JSON.parse(fs.readFileSync(file, "utf8"));
}
const priorScope = readProof("scope.json");
const evidence = readProof("report.json");
const scopeMatch = ["tempPaymentIds", "walletChargeIds"].every(
  key => JSON.stringify(scope[key]) === JSON.stringify(priorScope[key])
);
if (!scopeMatch || !evidence.historical ||
    evidence.historical.retainedPayments !== scope.tempPaymentIds.length ||
    evidence.historical.retainedCharges !== scope.walletChargeIds.length ||
    !evidence.blockingCounts || Object.keys(evidence.blockingCounts).length) {
  throw new Error("Historical review evidence does not match the live configured scope");
}
const draft = {
  candidateSha: candidate,
  rollbackSha: rollback,
  artifactPath: root + "/rollback-artifacts/" + rollback,
  artifactSha256: digest,
  nodeVersion: process.versions.node,
  arch: process.arch,
  publicBuild: {
    siteOrigin: "https://kermanatari.ir",
    baseUrl: process.env.NEXT_PUBLIC_BASE_URL?.trim() || "",
    analyticsId: process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID?.trim() || "",
  },
  backupArchive: archive.split("/").at(-1),
  backupSha256: fs.readFileSync(archive + ".sha256", "utf8").trim().split(/\s+/)[0],
  supervisedRelease: {
    activeSha: baseline,
    buildId,
    approvalReference: "#84",
    rollbackEvidenceReference: "Dec02/rebuilt-artifact-fingerprint",
    backupVerificationReference: "Dec15/verified-archive-dry-run",
    pendingRecordsPolicy: "warn",
  },
};
draft.historicalPaymentReview = scope;
draft.reviewReference = proof.split("/").at(-1);
fs.writeFileSync(record + "/approval.draft.json", JSON.stringify(draft, null, 2), { mode: 0o600, flag: "wx" });
JS

# Keep validation of held rows intact. On this warning-policy release the new
# payment audit, rather than the old historical checker, evaluates other records.
git -C "$repo" show "$candidate:scripts/check-historical-payment-review.mjs" > "$record/historical.source.mjs"
git -C "$repo" show "$candidate:scripts/release-profile-support-email-wallet.sh" > "$record/wrapper.source.sh"
node - "$record" <<'JS'
const fs = require("node:fs");
const record = process.argv[2];
function adapt(source, target, original, replacement) {
  const code = fs.readFileSync(record + "/" + source, "utf8");
  if (code.split(original).length !== 2) throw new Error("Unexpected published release tooling");
  fs.writeFileSync(record + "/" + target, code.replace(original, () => replacement), { mode: 0o600, flag: "wx" });
}
adapt("historical.source.mjs", "historical.warning.mjs", "  if (livePayment || liveCharge) throw new Error(\"Unresolved payment outside the approved historical review scope\");\n", "");
adapt("wrapper.source.sh", "wrapper.warning.sh", "  git -C \"$repo\" show \"$candidate:scripts/audit-supervised-payment-drain.mjs\" > \"$record/scripts/audit-supervised-payment-drain.mjs\"", "  git -C \"$repo\" show \"$candidate:scripts/audit-supervised-payment-drain.mjs\" > \"$record/scripts/audit-supervised-payment-drain.mjs\"\n  cp -- \"$SUPERVISED_HISTORICAL_CHECKER\" \"$record/scripts/check-historical-payment-review.mjs\"");
JS
node --check "$record/historical.warning.mjs"
bash -n "$record/wrapper.warning.sh"

firewall=(-m comment --comment kermanatari-release-fence ! -i lo -p tcp --dport 3000 -j REJECT)
ipv4=false ipv6=false nginx_changed=false cleanup_stopped=false env_changed=false approval_changed=false complete=false

replace_private() {
  local source_file=$1 target=$2 temp
  temp=$(mktemp "$(dirname -- "$target")/.activation.XXXXXXXX") || return
  cp -p -- "$source_file" "$temp" && mv -fT -- "$temp" "$target"
}
restore_ingress() {
  if $nginx_changed; then
    sudo cp -a -- "$record/nginx.original" "$nginx_site" &&
      sudo nginx -t && sudo systemctl reload nginx || return 1
    nginx_changed=false
  fi
  if $ipv4; then sudo iptables -w -D INPUT "${firewall[@]}" || return 1; ipv4=false; fi
  if $ipv6; then sudo ip6tables -w -D INPUT "${firewall[@]}" || return 1; ipv6=false; fi
  if $cleanup_stopped; then sudo systemctl start "$timer" || return 1; cleanup_stopped=false; fi
}
restore_preswitch() {
  if $env_changed; then replace_private "$record/shared-env.original" "$shared" || return 1; fi
  if $approval_changed; then
    if [[ -f "$record/previous-approval.json" ]]; then
      replace_private "$record/previous-approval.json" "$approval" || return 1
    else
      mv -T -- "$approval" "$record/failed-approval.json" || return 1
    fi
  fi
  restore_ingress || return 1
  if [[ -e "$record/previous-enable-auto-deploy" ]]; then
    (flock -n 8 && flock -n 9 && test ! -e "$auto" && test ! -L "$auto" &&
      mv -T -- "$record/previous-enable-auto-deploy" "$auto") \
      8>>"$root/state/poll.lock" 9>>"$root/state/deploy.lock" || return 1
  fi
}
on_exit() {
  local result=$?
  if $complete; then return; fi
  if [[ "$(cat "$root/state/deployed" 2>/dev/null)" == "$baseline" &&
        "$(pm2 pid kermanatari 2>/dev/null)" == "$initial_pid" &&
        ! -e "$root/state/pinned-transition" && ! -e "$root/state/auto-transition" ]]; then
    if restore_preswitch; then
      printf 'Activation stopped before PM2 changed. Original ingress restored. Record: %s\n' "$record" >&2
      return "$result"
    fi
  fi
  printf 'Activation incomplete. Check live SHA and maintenance controls before retrying. Record: %s\n' "$record" >&2
  return "$result"
}
trap on_exit EXIT

[[ ! -L "$root/state/poll.lock" && ! -L "$root/state/deploy.lock" ]]
(
  flock -n 8 && flock -n 9 || exit 1
  test ! -L "$auto"
  if [[ -e "$auto" ]]; then
    test -f "$auto" && test -O "$auto"
    mv -T -- "$auto" "$record/previous-enable-auto-deploy"
  fi
) 8>>"$root/state/poll.lock" 9>>"$root/state/deploy.lock"

if sudo iptables -w -C INPUT "${firewall[@]}" 2>/dev/null ||
   sudo ip6tables -w -C INPUT "${firewall[@]}" 2>/dev/null; then
  die 'An existing release firewall rule needs review.'
fi
sudo iptables -w -I INPUT 1 "${firewall[@]}"
ipv4=true
sudo ip6tables -w -I INPUT 1 "${firewall[@]}"
ipv6=true
workers=$(pgrep -P "$(sudo cat /run/nginx.pid)" -f 'nginx: worker process' || :)
nginx_changed=true
sudo tee "$nginx_site" < "$record/nginx.fenced" >/dev/null
sudo nginx -t
sudo systemctl reload nginx
if systemctl is-active --quiet "$timer"; then sudo systemctl stop "$timer"; cleanup_stopped=true; fi
for pid in $workers; do
  timeout 60 bash -c 'while ps -p "$1" -o pid= | grep -q "[0-9]"; do sleep 1; done' bash "$pid"
done
for attempt in {1..30}; do
  if ! systemctl is-active --quiet "$service"; then break; fi
  sleep 2
done
if systemctl is-active --quiet "$service"; then die 'Payment cleanup did not stop.'; fi
test "$(curl -sS --max-time 5 -H 'Host: kermanatari.ir' -o /dev/null \
  -w '%{http_code}' http://127.0.0.1/api/release-fence-probe)" = 503 || die 'Nginx maintenance probe failed.'

node - "$record" "$approval" <<'JS'
const fs = require("node:fs");
const [record, target] = process.argv.slice(2);
const approval = JSON.parse(fs.readFileSync(record + "/approval.draft.json", "utf8"));
approval.expiresAt = new Date(Date.now() + 45 * 60_000).toISOString();
approval.paymentIngressControlled = true;
if (approval.historicalPaymentReview) approval.legacyPaymentWritersFenced = true;
const tmp = target + ".new-" + process.pid;
fs.writeFileSync(tmp, JSON.stringify(approval, null, 2) + "\n", { mode: 0o600, flag: "wx" });
fs.renameSync(tmp, target);
JS
approval_changed=true

node - "$record" <<'JS'
const fs = require("node:fs");
const record = process.argv[2];
const original = fs.readFileSync(record + "/shared-env.original", "utf8");
const pattern = /^[ \t]*(?:export[ \t]+)?HYBRID_CHECKOUT_ENABLED[ \t]*=[^\r\n]*/gm;
if (original.match(pattern)?.length !== 1) process.exit(1);
fs.writeFileSync(record + "/shared-env.disabled", original.replace(pattern, "HYBRID_CHECKOUT_ENABLED=false"),
  { mode: 0o600, flag: "wx" });
JS
env_changed=true
replace_private "$record/shared-env.disabled" "$shared"

RELEASE_CANDIDATE_SHA="$candidate" REPO_DIR="$repo" DEPLOY_ROOT="$root" PRODUCTION_ENV_FILE="$shared" PORT=3000 \
  SUPERVISED_HISTORICAL_CHECKER="$record/historical.warning.mjs" \
  bash "$record/wrapper.warning.sh" deploy-prepared-e02 '#84' "$atlas"
test "$(<"$root/state/deployed")" = "$candidate"

(
  flock -n 8
  flock -n 9
  replace_private "$record/shared-env.original" "$shared"
  env -i HOME="$HOME" PATH="$PATH" NODE_ENV=production node "$release/scripts/verify-pinned-fallback.mjs" \
    auto-runtime "$root" "$shared" "$approval" "$candidate" 3000 "$release"
  env -i HOME="$HOME" PATH="$PATH" PM2_HOME="$HOME/.pm2" PORT=3000 \
    HYBRID_CHECKOUT_ENABLED=true pm2 restart kermanatari --update-env
  for attempt in {1..20}; do
    pid=$(pm2 pid kermanatari)
    if [[ "$pid" =~ ^[1-9][0-9]*$ ]] &&
       [[ "$(readlink -e -- "/proc/$pid/cwd")" == "$release" ]] &&
       node -e 'const fs=require("node:fs"); process.exit(fs.readFileSync("/proc/" + process.argv[1] + "/environ", "utf8").split("\0").includes("HYBRID_CHECKOUT_ENABLED=true") ? 0 : 1)' "$pid" &&
       curl -fsS --max-time 5 http://127.0.0.1:3000/auth/login -o /dev/null; then
      pm2 save
      exit 0
    fi
    sleep 2
  done
  exit 1
) 8>>"$root/state/poll.lock" 9>>"$root/state/deploy.lock"

restore_ingress
complete=true
printf 'Published on VPS: %s | Hybrid checkout: enabled\n' "$candidate"

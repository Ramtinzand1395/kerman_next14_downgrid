# Supervised release e02e53a

The application under review is `e02e53a39328cc636992dc375fec41b5114e387b`. The expected running SHA is `768b24b5372a04d48e1a06156a5ad723787bd77c`. The final candidate is a descendant that adds the reviewed release tooling, tests, this procedure and the owner's actual approval. The previous build ID `aesJHRogeEZ-2s5Zl5wzV` belongs to the original SHA. Prepare a build for the final published SHA once, then reuse it for activation.

## Record approval and publish the reviewed commit

Issue #84 records the owner's financial and database review of the e02e53a application. The same release commit records `Approval-Reference: #84` in `ops/vps-manual-approval`. The release wrapper compares this line from the published commit with the protected owner approval. Push, merge, explicit migration and production activation each require the applicable separate authorization. [Owner approval #84](https://github.com/Ramtinzand1395/kerman_next14_downgrid/issues/84) · [Project deployment policy](safe-vps-deployment.md#releases-requiring-owner-approval)

For owner review, the scope is service and mixed checkout, appointment payment records, wallet reservation and legacy callback handling, POS stock visibility, and the added MongoDB model/index definitions. Activation applies no explicit migration. The separate gaming category migration and any explicit index work require their own owner decision. Record the approved database procedure, rollback rehearsal and financial reconciliation references in the private evidence.

After separate authorization to Push and Merge, merge the reviewed change to `main`. Use the resulting **main SHA**, which may differ from the review branch SHA. The `Publish validated release` workflow validates that main revision, then requests publication on protected `vps-publisher-control`. Its GitHub App advances `vps-release` only for the exact successful validation attempt and current tip of `main`. Leave `vps-release` to the publisher. Wait until both refs point to the approved resulting SHA.

## Prepare the published SHA over SSH

Use the existing PM2 owner and the trusted VPS host key. This block fetches the published tooling, prepares the build and verifies its stamp while the old web process continues running.

```bash
set +x
set -eo pipefail
umask 077
read -r -p 'Reviewed SHA published to main and vps-release: ' sha
[[ "$sha" =~ ^[a-f0-9]{40}$ && "$sha" != e02e53a39328cc636992dc375fec41b5114e387b ]]
base=768b24b5372a04d48e1a06156a5ad723787bd77c
repo="${REPO_DIR:-$HOME/projects/kerman_next14_downgrid}"
root="${DEPLOY_ROOT:-$HOME/projects/kermanatari-deploy}"
shared="${PRODUCTION_ENV_FILE:-$repo/.env}"
port="${PORT:-3000}"
release="$root/releases/$sha"
private="$HOME/.config/kermanatari"
approval="$private/pinned-fallback.json"
credential="$private/mongo-audit.env"
read -r -p 'Approved production Atlas SRV host: ' atlas
[[ "$atlas" =~ ^[a-z0-9.-]+\.mongodb\.net$ ]]
export NVM_DIR="$HOME/.nvm" GIT_TERMINAL_PROMPT=0
source "$NVM_DIR/nvm.sh"
nvm use 24
ssh_git='ssh -o HostName=ssh.github.com -p 443 -o BatchMode=yes -o ConnectTimeout=15 -o StrictHostKeyChecking=yes'
git -C "$repo" -c core.sshCommand="$ssh_git" fetch --atomic --no-tags origin \
  refs/heads/main:refs/remotes/origin/main refs/heads/vps-release:refs/remotes/origin/vps-release
test "$(git -C "$repo" rev-parse refs/remotes/origin/main)" = "$sha"
test "$(git -C "$repo" rev-parse refs/remotes/origin/vps-release)" = "$sha"
read -r -p 'Genuine owner approval reference in the published file: ' change
[[ "$change" == '#84' ]]
git -C "$repo" show "$sha:ops/vps-manual-approval" | grep -Fx -- "Approval-Reference: $change" >/dev/null
stage=$(mktemp -d "$private/supervised-e02.XXXXXXXX")
git -C "$repo" show "$sha:scripts/deploy-vps.sh" > "$stage/deploy-vps.sh"
bash -n "$stage/deploy-vps.sh"
bash "$stage/deploy-vps.sh" "$sha" --prepare
test "$(git -C "$release" rev-parse HEAD)" = "$sha"
build_id=$(<"$release/.next/BUILD_ID")
[[ "$build_id" =~ ^[A-Za-z0-9_-]+$ ]]
printf 'Prepared SHA %s and BUILD_ID %s\n' "$sha" "$build_id"
test "$(readlink -e -- "$release/.env")" = "$(readlink -e -- "$shared")"
pid=$(pm2 pid kermanatari)
[[ "$pid" =~ ^[1-9][0-9]*$ ]]
running=$(readlink -e -- "/proc/$pid/cwd")
test "$(git -C "$running" rev-parse HEAD)" = "$base"
if [[ -e "$root/state/deployed" ]]; then test "$(<"$root/state/deployed")" = "$base"; fi
for flag in pinned-transition auto-transition; do
  [[ ! -e "$root/state/$flag" && ! -L "$root/state/$flag" ]]
done
stamp="$root/state/prepared-$sha"
[[ -f "$stamp" && ! -L "$stamp" && -O "$stamp" && "$(stat -c '%a' "$stamp")" == 600 ]]
test "$(env -i HOME="$HOME" PATH="$PATH" node "$release/scripts/verify-pinned-fallback.mjs" release-digest "$release")" = "$(<"$stamp")"
df -h -- "$root"
```

If the live build uses local uploads, confirm the candidate can read the same approved shared uploads before signing off. Changing the stamped artifact requires a new integrity review. Confirm the application database, runtime configuration, Node version and rollback build against an isolated copy. Review expected Mongoose index initialization on that copy, including the review collections and the User sparse index. Any explicit production index or category change needs its own approval.

## Read-only payment preflight

Run in the same SSH session after validating the stage and existing credential. The release gate reads `temppayments`, `wallettransactions`, `hybridcheckouts`, `walletpaymentattempts`, `appointments` and `orders`. Historical-scope validation also reads `wallets` and `walletlogs` and lists payment and wallet transaction indexes. Use the existing scoped read-only identity with these permissions. The reports contain aggregate counts and stay in the private directory. The broad audit covers wallet balances and ledger consistency.

```bash
[[ -f "$credential" && ! -L "$credential" && -O "$credential" && "$(stat -c '%a' "$credential")" == 600 ]]
report=$(mktemp "$private/payment-drain-e02.XXXXXXXX")
env -i HOME="$HOME" PATH="$PATH" node --env-file="$credential" \
  "$release/scripts/audit-supervised-payment-drain.mjs" "$atlas" > "$report"
cat -- "$report"
financial=$(mktemp "$private/financial-audit-e02.XXXXXXXX")
env -i HOME="$HOME" PATH="$PATH" node --env-file="$credential" \
  "$release/scripts/audit-financial-reconciliation.mjs" --database test > "$financial"
jq '{consistency,reliablePointInTime,gateway,reservations,opening:.wallets.opening,unexplained:.wallets.unexplained}' "$financial"
```

Match the approved Atlas host to the runtime and audit credential using the protected production configuration. Review open cases using independent merchant evidence. The first snapshot includes historical rows. The final audit reruns the snapshot after the payment fence and records the result in the private release directory. With the owner-approved warning policy, initiated gateway requests, pending wallet top-ups and pending appointment records are reported as warnings. Payment initiation still in progress for an appointment, gateway settlements and refunds in progress, wallet debits and processing attempts, hybrid attempts and pending order refunds still stop activation. [Financial audit procedures](production-financial-reconciliation.md)

## Verify or refresh the backup

First compare the existing archive against its protected checksum and age on the VPS. Reuse it only with genuine dry-run and production provenance evidence. If any check or the evidence fails, use the standard backup command below once, and register its new verification in the private approval. The command dumps data and runs a restore dry run. It does not restore production.

```bash
archive="$root/backups/predeploy/mongo-20261214T141212Z.archive.gz"
sidecar="$archive.sha256"
backup_fresh=false
if [[ -f "$archive" && ! -L "$archive" && -O "$archive" && -s "$archive" &&
      -f "$sidecar" && ! -L "$sidecar" && -O "$sidecar" &&
      "$(stat -c '%a' -- "$archive")" == 600 && "$(stat -c '%a' -- "$sidecar")" == 600 ]]; then
  read -r expected recorded_path < "$sidecar"
  mtime=$(stat -c '%Y' -- "$archive")
  now=$(date +%s)
  if [[ "$expected" =~ ^[a-f0-9]{64}$ && "$recorded_path" == "$archive" ]] &&
      ((mtime <= now && now - mtime < 86400)) &&
      [[ "$(sha256sum -- "$archive" | cut -d ' ' -f 1)" == "$expected" ]]; then
    backup_fresh=true
  fi
fi
printf 'Existing backup age and checksum valid: %s\n' "$backup_fresh"
if [[ "$backup_fresh" == true ]]; then
  read -r -p 'Do verified production provenance and restore dry-run evidence match this archive? [yes/no] ' evidence_matches
  if [[ "$evidence_matches" != yes ]]; then backup_fresh=false; fi
fi
if [[ "$backup_fresh" != true ]]; then
  DEPLOY_ROOT="$root" PRODUCTION_ENV_FILE="$shared" \
    PROTECTED_BACKUP_ARCHIVE="${archive##*/}" bash "$release/scripts/backup-vps.sh" predeploy
fi
```

## Owner-approved activation

Preserve the current Auto Deploy gate and the approved historical hold. Under both release locks, archive the enable file if present as shown below. Leave the user timer installed. In the approved window, fence new checkout, wallet, and service payment starts, gateway callbacks and all payment writers at the actual ingress and writer locations. Verify no pre-fence requests or jobs remain in flight. These controls must survive the web restart and a return to the pinned fallback. Follow the existing pinned-approval procedure using the real production/rollback data and a validity window of at most 60 minutes. [Pinned approval and drain](safe-vps-deployment.md#authorization-and-payment-drain) · [Historical payments](safe-vps-deployment.md#activate-with-unresolved-historical-payments)

In the owner-created `pinned-fallback.json` use the new published SHA as `candidateSha` and add `supervisedRelease` with `activeSha` equal to the full running SHA above, the new `buildId`, and actual `approvalReference`, `rollbackEvidenceReference` and `backupVerificationReference`. The latter two refer to the current database rollback rehearsal and backup provenance/restore dry run. To allow the pending-record warnings for this supervised release, set `"pendingRecordsPolicy": "warn"` inside `supervisedRelease` and omit both `unresolvedPayments` and `liveUnresolvedPayments` from the top-level approval. Preserve any approved historical review scope, its review reference and its writer-fence evidence. Existing approvals without this setting still require a complete drain. The signed-off backup fields `backupArchive` and `backupSha256` belong to the existing top-level approval. Reuse `mongo-20261214T141212Z.archive.gz` if it is still protected, matches the recorded SHA-256, targets this production database, passed the dry run and is less than 24 hours old. If expired, obtain a fresh verified predeploy backup and owner evidence before retrying.

Run only after explicit production authorization and the fence. Stop if the installed scheduler is different from the system unit shown here and fence the actual scheduler through its existing controls.

```bash
read -r -p 'Owner-approved supervised release reference: ' change
[[ "$change" == '#84' ]]
[[ -f "$approval" && ! -L "$approval" && -O "$approval" && "$(stat -c '%a' "$approval")" == 600 ]]
sudo systemctl stop kermanatari-payment-cleanup.timer
if sudo systemctl is-active --quiet kermanatari-payment-cleanup.timer; then exit 1; fi
for attempt in {1..30}; do
  if ! sudo systemctl is-active --quiet kermanatari-payment-cleanup.service; then break; fi
  sleep 2
done
if sudo systemctl is-active --quiet kermanatari-payment-cleanup.service; then exit 1; fi
(
  [[ ! -L "$root/state/poll.lock" && ! -L "$root/state/deploy.lock" ]]
  exec 8>>"$root/state/poll.lock" 9>>"$root/state/deploy.lock"
  flock -n 8
  flock -n 9
  for flag in pinned-transition auto-transition; do
    [[ ! -e "$root/state/$flag" && ! -L "$root/state/$flag" ]]
  done
  auto="$root/state/enable-auto-deploy"
  [[ ! -L "$auto" ]]
  if [[ -e "$auto" ]]; then
    [[ -f "$auto" && -O "$auto" && ! -e "$stage/previous-enable-auto-deploy" && ! -L "$stage/previous-enable-auto-deploy" ]]
    mv -T -- "$auto" "$stage/previous-enable-auto-deploy"
  fi
)
RELEASE_CANDIDATE_SHA="$sha" bash "$release/scripts/release-profile-support-email-wallet.sh" \
  deploy-prepared-e02 "$change" "$atlas"
```

Keep the printed private `profile-release.*` path. The wrapper records success only after the prepared artifact starts with hybrid off and local login, candidate asset, and public home/login checks pass. The validated deployer automatically starts the approved pinned fallback when candidate local activation fails. A failed command keeps payment ingress fenced. Inspect PM2 working directory, `current`, `previous`, `state/deployed` and any transition marker. Keep ingress fenced on a pinned fallback pending payment compatibility review. A failed public probe following successful local activation requires diagnosis with the fence in place. Do not retry a half-finished switch or remove a transition marker to force it through. [Pinned recovery](safe-vps-deployment.md#establish-the-actual-fallback-in-the-approved-release-window)

## Health, hybrid acceptance and auto-deploy

Run this health block after activation and again after the approved hybrid restart. Use an existing authorized session for safe UI reads of wallet, orders, game catalog and courier status. Use an isolated replica set with the payment gateway stub for operations that submit payments, settle bookings, or sell through POS. The real POS authentication path can write rate limits and device activity.

```bash
read -r -p 'Private profile-release directory printed by the wrapper: ' record
[[ "$record" == "$private"/profile-release.* && -d "$record" && ! -L "$record" && -O "$record" ]]
test "$(<"$record/deployed")" = "$sha"
test "$(<"$root/state/deployed")" = "$sha"
pid=$(pm2 pid kermanatari)
[[ "$pid" =~ ^[1-9][0-9]*$ ]]
test "$(readlink -e -- "/proc/$pid/cwd")" = "$(readlink -e -- "$release")"
test "$(readlink -e -- "$root/current")" = "$(readlink -e -- "$release")"
test "$(readlink -e -- "$root/previous")" = "$root/rollback-artifacts/abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54"
test "$(<"$release/.next/BUILD_ID")" = "$build_id"
chunk=$(find "$release/.next/static/chunks" -maxdepth 1 -type f -name 'webpack-*.js' -printf '%f\n' -quit)
[[ "$chunk" =~ ^webpack-[a-zA-Z0-9._-]+\.js$ ]]
for url in "http://127.0.0.1:$port/auth/login" "http://127.0.0.1:$port/_next/static/chunks/$chunk" \
  https://kermanatari.ir/ https://kermanatari.ir/auth/login https://kermanatari.ir/sitemap.xml; do
  test "$(curl -q --noproxy '*' -sS --max-time 10 -o /dev/null -w '%{http_code}' "$url")" = 200
done
redirect=$(curl -q --noproxy '*' -sS --max-time 10 -o /dev/null -w '%{http_code} %{redirect_url}' \
  https://kermanatari.ir/category/gaming-accessories)
test "$redirect" = '301 https://kermanatari.ir/category/accessories'
```

With the fence still in effect, have the authorized owner securely retain the original dotenv and set just `HYBRID_CHECKOUT_ENABLED=true` in the protected shared dotenv. Verify the configuration, then restart the same PM2 target under the deployment locks. If restart or health fails, keep the fence, restore the retained dotenv and restart the same target with hybrid false. If this also fails, use the pinned recovery procedure. After healthy restart, restore the approved ingress and normal cleanup scheduler under supervision. Merchant production acceptance must be real and separately authorized if it would make a payment or change financial records.

```bash
(
  [[ ! -L "$root/state/poll.lock" && ! -L "$root/state/deploy.lock" ]]
  exec 8>>"$root/state/poll.lock" 9>>"$root/state/deploy.lock"
  flock -n 8
  flock -n 9
  for flag in enable-auto-deploy pinned-transition auto-transition; do
    [[ ! -e "$root/state/$flag" && ! -L "$root/state/$flag" ]]
  done
  test "$(<"$root/state/deployed")" = "$sha"
  old_pid=$(pm2 pid kermanatari)
  [[ "$old_pid" =~ ^[1-9][0-9]*$ ]]
  test "$(readlink -e -- "/proc/$old_pid/cwd")" = "$(readlink -e -- "$release")"
  env -i HOME="$HOME" PATH="$PATH" NODE_ENV=production node "$release/scripts/verify-pinned-fallback.mjs" \
    auto-runtime "$root" "$shared" "$approval" "$sha" "$port" "$release"
  env -i HOME="$HOME" PATH="$PATH" PM2_HOME="${PM2_HOME:-$HOME/.pm2}" PORT="$port" \
    HYBRID_CHECKOUT_ENABLED=true pm2 restart kermanatari --update-env
  healthy=false
  for attempt in {1..15}; do
    new_pid=$(pm2 pid kermanatari)
    if [[ "$new_pid" =~ ^[1-9][0-9]*$ && "$new_pid" != "$old_pid" ]] &&
      [[ "$(readlink -e -- "/proc/$new_pid/cwd")" == "$(readlink -e -- "$release")" ]] &&
      tr '\0' '\n' < "/proc/$new_pid/environ" | grep -Fx 'HYBRID_CHECKOUT_ENABLED=true' >/dev/null &&
      [[ "$(curl -q --noproxy '*' -s --max-time 8 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/auth/login")" == 200 ]]; then
      healthy=true
      break
    fi
    sleep 2
  done
  test "$healthy" = true
  pm2 save
)
```

After repeating the health block and restoring ingress to the accepted new build, resume the existing system cleanup timer if it was active before the window, using `sudo systemctl start kermanatari-payment-cleanup.timer`. Retain the pinned artifact, reviewed historical scope and the prior Auto Deploy file as evidence. Auto Deploy uses the genuine new release record and the repository's published handoff. Follow the isolated restart procedure and have the owner record merchant acceptance and restart evidence in the existing format. The accepted new SHA becomes the baseline for subsequent compatible releases. [Compatibility acceptance and evidence](safe-vps-deployment.md#compatibility-handoff-with-linked-payments-still-open)

```bash
read -r -p 'Owner-approved hybrid production acceptance reference: ' acceptance
refs=$(git -C "$repo" -c core.sshCommand="$ssh_git" ls-remote --refs origin refs/heads/vps-release)
workflow=$(awk '$2=="refs/heads/vps-release" { print $1 }' <<<"$refs")
test "$workflow" = "$sha"
test "$(<"$record/deployed")" = "$sha"
read -r -p 'Reviewed handoff (enable-auto-compatible for open linked cases, otherwise enable-auto): ' handoff
case "$handoff" in
  enable-auto-compatible) test -f "$record/auto-compatibility.json" ;;
  enable-auto) test ! -e "$record/auto-compatibility.json" ;;
  *) exit 1 ;;
esac
systemctl --user is-active kermanatari-release-poll.timer
RELEASE_CANDIDATE_SHA="$sha" AUTO_WORKFLOW_SHA="$workflow" \
  bash "$release/scripts/release-profile-support-email-wallet.sh" "$handoff" "$record" "$acceptance"
test "$(<"$root/state/deployed")" = "$sha"
test -f "$root/state/enable-auto-deploy"
systemctl --user is-active kermanatari-release-poll.timer
journalctl --user -u kermanatari-release-poll.service -n 25 --no-pager
```

If the published pointer changes before handoff, review the new policy and follow the project's checked handoff with that revision. Review the first scheduled poll result before declaring automation operational. The old failed-attempt marker can remain in place because a poll seeing this SHA already deployed exits before considering that marker.

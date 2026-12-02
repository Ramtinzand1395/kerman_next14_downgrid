# Profile and support release

This release starts at verified production commit `7a4c7cad89aff25b3a818cdb0fdc3b416e89ab20`. It adds support conversations, profile email verification and newsletter consent. It uses the same checkout, wallet, payment, callback, financial settlement and cleanup implementations as that commit. Leave the unresolved gateway requests and wallet test attempts unchanged. Keep automatic deployment and hybrid checkout disabled.

## Database compatibility

Existing users, legacy emails, newsletter flags, contacts and support messages require no backfill. Support reuses the established support conversation and message indexes. The optional contact Order link only reads an owned Order. The only required additions to enable email linking are:

| Collection | Index | Options |
| --- | --- | --- |
| `users` | `unique_verified_email_key` on `verifiedEmailKey: 1` | Unique, partial on string `verifiedEmailKey` |
| `users` | `unique_google_subject` on `googleSubject: 1` | Unique, partial on string `googleSubject` |
| `emaillinkchallenges` | `expiresAt_1` on `expiresAt: 1` | TTL of zero seconds |

Provision these only if enabling email linking, after verified backup and separate index approval. The production web process leaves provisioning to the operator. Support and OTP remain usable with Google linking disabled. Unknown or differently configured indexes stop the plan.

As the approved operator, from the reviewed checkout with Node 24 and its locked dependencies installed, verify each database credential targets the approved production Atlas host and explicit `/test` before invoking the script. Keep the two files private and use separate identities for inspection and DDL.

```bash
set +x
set -euo pipefail
private="$HOME/.config/kermanatari"
read -r -p 'Approved production Atlas SRV host: ' atlas_host
[[ "$atlas_host" =~ ^[a-z0-9.-]+\.mongodb\.net$ ]]
profile_indexes() {
  local credential="$1"
  shift
  env -u MONGODB_URI -u NODE_OPTIONS node --env-file="$credential" -e '
    try {
      const uri = new URL(process.env.MONGODB_URI);
      if (uri.protocol !== "mongodb+srv:" || uri.host !== process.argv[1] ||
          uri.pathname !== "/test") process.exit(1);
    } catch { process.exit(1); }' "$atlas_host"
  env -u MONGODB_URI -u NODE_OPTIONS node --env-file="$credential" \
    scripts/audit-email-identities.mjs --database test "$@"
}
profile_indexes "$private/mongo-audit.env"
# After separate index approval and verified backup only:
read -r -p 'Approved profile index change ID: ' profile_change
profile_indexes "$private/mongo-profile-index.env" --apply --approval "$profile_change"
profile_indexes "$private/mongo-audit.env"
```

The write identity needs index inspection and creation only on the two named collections and permission to create the challenge collection if absent. It needs no update or delete privileges. Postflight must show all three indexes present. Configure the Google web client and authorized origin, and set `NEXTAUTH_URL` to the canonical production origin. Configure SMTP only if independent mailbox proof is enabled for third-party addresses. Leave linking disabled if these inputs are pending. [Google and SMTP setup](profile-email-linking.md)

## Required restart compatibility indexes

The production inspection found the exact non-unique legacy indexes `orders.paymentAuthority_1` and `couponusages.order_1`. Reuse the rehearsed Atlas M0 additive migration for just those collections. It retains both legacy indexes and provisions `orders.unique_payment_authority` as unique and sparse, and `couponusages.unique_coupon_usage_order` as unique and non-sparse. The production auto-index guards on both models match validated rollback commit `abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54`. Keep the other existing indexes in place. No wallet, checkout, callback, cleanup, charge reconciliation or document migration is included.

Before any writes, verify the approved production Atlas host, a current checksummed archive and a successful isolated restore, and a usable, approved compatible rollback path. Quiesce conflicting index activity during the approved DDL window. Run from the reviewed checkout with the existing Node 24 dependencies. Use a dedicated read-only identity for preflight and an identity with index inspection, reads and `createIndex` on these two collections for apply. The plan stops on unexpected index definitions, duplicate keys, non-scalar indexed values or an index-count limit. Reruns preserve a successfully created index and verify both legacy index definitions again.

```bash
set +x
set -euo pipefail
umask 077
cd "$HOME/projects/kermanatari-audit"
private="$HOME/.config/kermanatari"
read -r -p 'Approved production Atlas SRV host: ' atlas_host
payment_indexes() {
  local credential="$1"
  shift
  env -u MONGODB_URI -u NODE_OPTIONS node --env-file="$credential" \
    scripts/profile-payment-indexes.mjs --atlas-host "$atlas_host" "$@"
}
baseline=$(mktemp "$private/profile-payment-indexes-before.XXXXXXXX")
payment_indexes "$private/mongo-audit.env" > "$baseline"
jq -e '(.indexes | length) == 2 and
  all(.indexes[]; (.action == "create" or .action == "present") and .alongside != null)' "$baseline"
# In the separately approved index-write window only:
read -r -p 'Approved two-index change ID: ' index_change
payment_indexes "$private/mongo-profile-payment-index.env" --apply --approval "$index_change"
payment_indexes "$private/mongo-audit.env" |
  jq -e '(.indexes | length) == 2 and all(.indexes[]; .action == "present" and .alongside != null)'
```

## Approved deployment

The feature branch and this review branch cannot be deployed directly. The existing workflow must publish the approved candidate to `vps-release` from validated main. The unchanged deploy script captures the running `current` release as fallback. The original `7a4c7ca` build is not suitable for that restart while the legacy names remain non-unique. Use an approved rollout procedure that actually selects the validated compatible artifact before any candidate switch. One option is a separately approved compatible cutover after which the validated artifact is already the healthy live release and `current` resolves to it. Placing the artifact on disk or editing `previous` does not select it. Do not repoint `current` ahead of PM2. If a pinned-fallback requirement or interrupted transition exists, stop and use the approved pinned or recovery procedure, including its payment-drain requirement where applicable. Keep auto-deploy disabled and confirm restore readiness separately from the archive dry run.

```bash
set +x
set -euo pipefail
umask 077
export NVM_DIR="$HOME/.nvm"
. "$NVM_DIR/nvm.sh"
nvm use 24 >/dev/null
root=/home/ramtin/projects/kermanatari-deploy
repo="$HOME/projects/kerman_next14_downgrid"
cd "$repo"
for gate in "$root/state/enable-auto-deploy" "$root/state/require-pinned-fallback" \
  "$root/state/pinned-transition" "$HOME/.config/kermanatari/pinned-fallback.json"; do
  [[ ! -e "$gate" && ! -L "$gate" ]]
done
read -r -p 'Reviewed reduced-scope commit SHA: ' reviewed
[[ "$reviewed" =~ ^[a-f0-9]{40}$ ]]
git fetch --no-tags origin refs/heads/codex/release-profile-support-email \
  refs/heads/main:refs/remotes/origin/main refs/heads/vps-release:refs/remotes/origin/vps-release
candidate=$(git rev-parse 'refs/remotes/origin/vps-release^{commit}')
git cat-file -e "$reviewed^{commit}"
git merge-base --is-ancestor "$candidate" refs/remotes/origin/main
git diff --quiet "$reviewed" "$candidate" --
pid=$(pm2 pid kermanatari)
[[ "$pid" =~ ^[1-9][0-9]*$ ]]
live=$(readlink -e -- "/proc/$pid/cwd")
test "$(git -C "$live" rev-parse HEAD)" = abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54
test "$live" = "$root/rollback-artifacts/abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54"
fallback="$repo"
if [[ -L "$root/current" ]]; then fallback=$(readlink -e -- "$root/current"); fi
test "$(readlink -e -- "$fallback")" = "$live"
test -s "$live/.next/BUILD_ID"
test -f "$live/ecosystem.config.cjs"
test -f "$live/node_modules/next/dist/bin/next"
shared="${PRODUCTION_ENV_FILE:-$repo/.env}"
env -u NODE_OPTIONS -u HYBRID_CHECKOUT_ENABLED node --env-file="$shared" -e '
  if ((process.env.HYBRID_CHECKOUT_ENABLED ?? "false") !== "false") process.exit(1);'
runner=$(mktemp)
trap 'rm -f -- "$runner"' EXIT
git show "$candidate:scripts/deploy-vps.sh" > "$runner"
HYBRID_CHECKOUT_ENABLED=false bash "$runner" "$candidate"
```

Verify the PM2 working directory, `current` and `previous`. Check homepage and login HTTP 200 and a static chunk from the running build. Use an authorized synthetic interaction for support and profile/email. Leave the live payment and cleanup jobs in their pre-release configuration.

## Rollback

A failed candidate health check triggers the normal automatic restart of the captured compatible live build. Verify the resumed PM2 working directory, login and static asset. For a later rollback, use the approved maintenance window and hold `$root/state/deploy.lock`. Verify the retained healthy build at `abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54`, with its runtime and protected environment intact. Restart only the `kermanatari` web app from that physical target with hybrid disabled. Require the previous build's login and asset HTTP 200 and actual PM2 working directory before updating `current`, `previous`, and `state/deployed` to reflect the rollback and running `pm2 save`. If health or state persistence fails, stop and resolve the real PM2 state before reopening traffic.

Retain both legacy indexes, both additive payment indexes, and any additive email indexes and records. Suspend newsletter sends during rollback because the old application accepts unverified consent. Before activating email linking or any marketing after rollback, review email changes made while the old profile endpoint was active. Leave all wallet and gateway records intact. Keep the validated rollback artifact and the existing final VPS cleanup checklist.

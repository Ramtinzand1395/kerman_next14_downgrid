# Profile and support release

This release starts at verified production commit `7a4c7cad89aff25b3a818cdb0fdc3b416e89ab20`. It adds support conversations, profile email verification and newsletter consent. It uses the same checkout, wallet, payment, callback, financial settlement and cleanup implementations as that commit. Leave the unresolved gateway requests and wallet test attempts unchanged. Keep automatic deployment and hybrid checkout disabled.

## Database compatibility

Existing users, legacy emails, newsletter flags, contacts and support messages require no backfill. Support reuses the established support conversation and message indexes. The optional contact Order link only reads an owned Order. The only required additions to enable email linking are:

| Collection | Index | Options |
| --- | --- | --- |
| `users` | `unique_verified_email_key` on `verifiedEmailKey: 1` | Unique, partial on string `verifiedEmailKey` |
| `users` | `unique_google_subject` on `googleSubject: 1` | Unique, partial on string `googleSubject` |
| `emaillinkchallenges` | `expiresAt_1` on `expiresAt: 1` | TTL of zero seconds |

Provision these after verified backup and separate index approval. The production web process leaves provisioning to the operator. Support and OTP remain usable with Google linking disabled. Unknown or differently configured indexes stop the plan. No payment index changes, new cleanup timer or document migration belong in this release. Confirm the pre-existing financial indexes against the live baseline and investigate any incompatible catalog change independently.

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

## Approved deployment

The feature branch and this review branch cannot be deployed directly. The existing workflow must publish the approved candidate to `vps-release` from validated main. This runbook leaves all authorization controls in place. Stop if a pinned-fallback requirement or interrupted transition exists, and use the separately approved recovery or release procedure. Preserve the running production build as the normal fallback and take a verified predeploy backup. Confirm restore readiness separately from the archive dry run.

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
test "$(git -C "$live" rev-parse HEAD)" = 7a4c7cad89aff25b3a818cdb0fdc3b416e89ab20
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

A failed candidate health check triggers the normal automatic restart of the captured live build. Verify the resumed PM2 working directory, login and static asset. For a later rollback, use the approved maintenance window and hold `$root/state/deploy.lock`. Verify `previous` resolves to the retained healthy build at `7a4c7cad89aff25b3a818cdb0fdc3b416e89ab20`, with its runtime and protected environment intact. Restart only the `kermanatari` web app from that physical target with hybrid disabled. Require the previous build's login and asset HTTP 200 and actual PM2 working directory before updating `current`, `previous`, and `state/deployed` to reflect the rollback and running `pm2 save`. If health or state persistence fails, stop and resolve the real PM2 state before reopening traffic.

Retain the additive email indexes and records. Suspend newsletter sends during rollback because the old application accepts unverified consent. Before activating email linking or any marketing after rollback, review email changes made while the old profile endpoint was active. Leave all wallet and gateway records intact. Retain the validated full-feature rollback artifact for its separate release.

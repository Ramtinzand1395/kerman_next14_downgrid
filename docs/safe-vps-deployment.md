# VPS release process

GitHub validates pushes to `main` with tests, TypeScript, and a Next.js production build. The protected `vps-publisher-control` workflow advances `vps-release` only after verifying the successful validation run and the source commit. The VPS polls GitHub outbound and reports the available release. Production activation is manual.

## Install the policy

Use the existing VPS PM2 owner. Copy these files from a reviewed policy revision to `~/projects/kermanatari-deploy/shared/deploy-policy/`, preserving the paths shown here.

- `scripts/deploy-vps.sh`
- `scripts/verify-pinned-fallback.mjs`
- `scripts/audit-supervised-payment-drain.mjs`
- `scripts/backup-vps.sh`
- `lib/historical-payment-review.mjs`

Install the repository's `scripts/poll-vps-release.sh` as `~/projects/kermanatari-deploy/shared/poll-vps-release.sh`. Keep `state/enable-auto-deploy` absent. The poller reports validated SHAs even if an old marker is present.

## Prepare and activate a release

Set `sha` to the full Git SHA currently published as `vps-release`. Run these commands on the VPS.

```bash
policy="$HOME/projects/kermanatari-deploy/shared/deploy-policy/scripts"
bash "$policy/deploy-vps.sh" "$sha" --prepare
bash "$policy/deploy-vps.sh" "$sha" --manual-prepared
```

Preparation builds in an isolated worktree and records a protected fingerprint. For an existing prepared release, run only the second command. It verifies the published SHA, Deploy Lock, disk space, the candidate and active rollback fingerprints, and the protected shared production environment. It reuses a fresh checksummed predeploy backup or creates one with a MongoDB restore dry run.

For a prerendered homepage, verification checks the compiled HTML, canonical URL, and Analytics ID. For a dynamically rendered homepage, verification uses the prerender manifest and checks the configured Analytics ID in the client bundle. Activation requests the rendered homepage directly from the production origin with the public Host header. Its HTML must contain the homepage canonical URL and the configured Analytics ID, or no Analytics tag if disabled. Deployment also checks local login and webpack assets, public ingress, the PM2 process, and the effective Hybrid Checkout setting. A failed candidate check restores the previous active release. Successful activation retains that rollback target and removes eligible old release worktrees.

## Supervised financial releases

Ordinary site releases do not query or wait for payments. Direct changes to payment logic, settlement pricing, financial schemas, or sensitive migration operations use `--manual-prepared --supervised`. Review migration and rollback compatibility, fence financial writers for the maintenance window, and provide the protected supervision evidence and read-only database credential described in the [manual release policy](../ops/vps-manual-approval). Pending and initiated records are warnings. Active settlement, debits, reservations, processing, and refunds can block activation.

## Provision the GitHub release publisher

- Register **KermanAtari Release Publisher** as a private GitHub App. Give it repository **Contents: Read and write** and the automatic **Metadata: Read** permission. Disable webhooks and leave other permissions unset. Install it on **only** the Kerman Atari repository.
- Protect `refs/heads/vps-publisher-control` from updates, deletion, and force pushes with no bypass actors. Seed it from the reviewed PR commit. Keep this branch limited to reviewed publisher changes. If a reviewed publishing or validation workflow definition changes, advance the protected branch to the reviewed revision through an explicit owner-managed ruleset update. Ordinary application releases do not change this branch.
- Configure the `vps-release-publisher` Actions environment with a single exact **branch** policy for `vps-publisher-control` and no tag policies. Put the App client ID in the environment variable `RELEASE_PUBLISHER_CLIENT_ID` and put its private key in the environment secret `RELEASE_PUBLISHER_PRIVATE_KEY`. The validation job and other branches use GitHub's built-in token without access to the App key.
- Use a separate `vps-release` ruleset for **Restrict updates** with the publisher App as the sole bypass actor. Keep deletion and force-push protection in the existing no-bypass integrity ruleset. Scope these rulesets to their exact branches so direct pushes to `main` remain available.

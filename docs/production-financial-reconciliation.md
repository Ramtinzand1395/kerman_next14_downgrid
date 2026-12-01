# Production financial reconciliation

The Atlas M0 migration rehearsal and rollback application smoke passed separately. This audit covers retained financial evidence in one MongoDB snapshot. It uses only projected reads and does not check or call the merchant, mutate a record, trigger cleanup, or issue DDL. It prints aggregate counts and exact decimal strings in whole toman. Pending records and amounts of unknown direction are separate from completed movements.

## Run on the VPS

Use the existing `~/projects/kermanatari-audit` worktree and Node 24. Confirm the approved cluster in Atlas before using the protected file at `~/.config/kermanatari/mongo-audit.env`. The file should contain only `MONGODB_URI` with an explicit `/test` database path. Use the dedicated database identity with read access scoped to the audit collections. A database named `test` can exist on more than one cluster. Never substitute application, migration, or staging credentials. Keep the report private and share only its aggregates.

```bash
set -eu
set +x
umask 077
cd "$HOME/projects/kermanatari-audit"
test -z "$(git status --porcelain)"
git fetch --no-tags origin refs/heads/feature/profile-support-email-wallet
printf 'Reviewed full financial audit commit SHA: '
read -r audit_sha
test "$(git rev-parse FETCH_HEAD)" = "$audit_sha"
prior=$(git rev-parse HEAD)
git switch --detach "$audit_sha"
if ! test -f node_modules/mongodb/package.json || ! git diff --quiet "$prior" "$audit_sha" -- package-lock.json; then
  npm ci --ignore-scripts
fi

private="$HOME/.config/kermanatari"
test -r "$private/mongo-audit.env"
report=$(mktemp "$private/financial-audit.XXXXXX")
printf 'Private aggregate report: %s\n' "$report"
env -u MONGODB_URI -u NODE_OPTIONS node --env-file="$private/mongo-audit.env" \
  scripts/audit-financial-reconciliation.mjs --database test > "$report"
jq '{consistency, reliablePointInTime, rows, opening: .wallets.opening,
  unexplained: .wallets.unexplained, incomplete: .wallets.incomplete,
  orders, reservations, expiringCredits, idempotency, ownerTestCharges}' "$report"
```

For exact identification of the four owner charges, repeat the read with `--owner-manifest "$private/owner-charge-manifest.json"`. This accepts the owner-confirmed private `ownerId` and four distinct `charges[].transactionId` values used by the earlier procedure. The audit needs no merchant evidence or approval number in that manifest. Keep the file protected and never commit it. The report shows only the count and aggregate value of matching pending or previously marked records, conflicting evidence, and missing or wrongly owned records. Without the manifest, a candidate count is only a comparison by amount, status, age, wallet evidence, and known local payment links. Four matches by amount do not establish ownership. Merchant confirmation remains required regardless of either count.

MongoDB 5.0 and later can serve a shared point-in-time snapshot for these reads outside a transaction. The tool fails closed if the snapshot cannot complete. Only for explicit diagnosis of a deployment that reports snapshot as unsupported, append `--allow-inconsistent`. Independent majority reads produce `reliablePointInTime: false` and exit code 2. Treat that output as preliminary. Errors such as permission denial, lost connectivity, and expired snapshots remain failures. The tool caps its input at 100,000 projected records and fails instead of returning partial totals. If necessary, arrange an approved isolated snapshot or a bounded audit for larger datasets. [MongoDB snapshot reads](https://www.mongodb.com/docs/manual/reference/read-concern-snapshot/)

## Interpret the aggregates

- **Wallets.** The opening figure is the earliest usable retained before-balance checkpoint with an ordered, matched mutation log. It does not establish a wallet's balance at inception. A missing checkpoint is unknown, even when the current balance is zero. The non-negative current amounts and invalid or negative rows are reported separately. An anchored wallet can still be incomplete because of uncertain directions, mismatched evidence, key collisions, or unsupported standalone markers.
- **Ledger and logs.** Completed payments and expirations are debits. Adjustments need matching before/after evidence for direction. An active reservation is already deducted from the wallet. A completed reservation uses the completed ledger debit once. A cancelled reservation uses its original debit and the actual release credit, allowing for expired promotional amounts. Hold and refund counters may overlap with ledger counters. Sum them only when their categories are disjoint.
- **Orders and refunds.** Checkout price components, recorded tender splits, independently retained wallet or gateway evidence, and cancellations are distinct checks. A historical gateway receipt may be absent because the settling handler removed `TempPayment`. Historical orders without sufficient allocation or refund evidence remain unverified. A manually reported external refund reference is still unverified. Compare external captures and refunds with the merchant statements separately. The audit's daily-time classification uses the run start as its date reference.
- **Expiring credit.** The audit matches wallet buckets and retained allocations to original ledger sources, checks ownership and expiry, compares outstanding allocations against original credits, and reports missing, incompatible, or underdocumented sources. Historical allocations can reference the same source over time. Only current wallet buckets and active holds count toward the outstanding capacity check.
- **Balance gaps.** Unexplained differences are current balance minus opening checkpoint and provable movements. Signed totals and absolute totals are both reported so positive and negative discrepancies cannot cancel out unseen. The output also reports intermediate checkpoint discontinuities. A difference among incomplete or unknown-opening wallets cannot be calculated reliably. Keep those wallets in review even if the unexplained total for anchored wallets is zero.

The existing production owner report lists four pending test attempts at 100,000 toman each, totaling 400,000 toman. This is prior evidence. The new production snapshot has not been run from the workstation. The synthetic replica-set fixture verified an opening checkpoint total of 1,250 toman, one unexplained difference of minus 10 toman, one 100-toman hold, and four exact manifest matches totaling 400,000 toman. These are test outcomes.

## Loyalty reversal decisions for the owner

| Decision | Proposed business rule |
| --- | --- |
| Cashback earned on a cancelled purchase | Recover only the cashback awarded for that order. Keep the existing offset against the refundable amount and record it once. Decide whether restoring a limited promotion's usage slot is desirable. |
| Purchase XP, order count, and VIP benefits | Reverse the exact XP and qualifying spend actually credited for that purchase, including any multiplier that applied at the time. Recalculate affected lifetime and period totals and the member's current tier. Decide whether tier benefits already consumed should be grandfathered. Keep earlier unaffected rewards. |
| Referral bonus | Reverse only when the cancelled order was the referred buyer's qualifying purchase and the award can be traced to it. Decide whether the next qualifying purchase may earn the bonus once after reversal. Leave unrelated referrals intact. |
| Mission reward | Remove the cancelled order's evidenced contribution from the original mission period. Reverse the reward only if the remaining qualifying activity falls below the threshold. Incomplete historical attribution goes to manual review. |
| Expired, spent, or unknown-source rewards | Restore eligible promotional balances with their original source and expiry. Do not revive expired credit. Record any unrecovered amount for review or approved write-off. A reversal must leave the customer balance and XP non-negative and preserve unrelated funds. |

This phase records the proposed policy for approval. Changes to loyalty behavior and historical adjustments require separate authorization.

## Provision the rollback artifact without activation

The validated rollback is `abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54`. The existing deploy script selects its fallback from the active `current` symlink at deployment start. It uses the repository checkout when there is no symlink. Merely storing an artifact or editing `previous` does not select it. Changing `current` early would make the release pointer disagree with PM2.

After separate VPS provisioning approval, check disk and use a separate Linux worktree. Keep any existing artifact intact until reviewed. Read the actual running PID directory and `current` first. The commands below do not alter deployment pointers or start PM2.

```bash
set -eu
set +x
umask 077
root="$HOME/projects/kermanatari-deploy"
cd "$HOME/projects/kermanatari-audit"
pid=$(pm2 pid kermanatari)
case "$pid" in ''|*[!0-9]*) exit 1 ;; esac
test "$pid" -gt 0
running=$(readlink -e "/proc/$pid/cwd")
git -C "$running" rev-parse HEAD
readlink -e "$root/current"
test ! -e "$root/state/enable-auto-deploy"
df -h "$root"

rollback_sha=abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54
git fetch --no-tags origin refs/heads/codex/payment-index-rollback-compat
test "$(git rev-parse FETCH_HEAD)" = "$rollback_sha"
rollback="$root/rollback-artifacts/$rollback_sha"
test ! -e "$rollback"
mkdir -p "$root/rollback-artifacts"
git worktree add --detach "$rollback" "$rollback_sha"
cd "$rollback"
export NVM_DIR="$HOME/.nvm"
. "$NVM_DIR/nvm.sh"
nvm use 24
node --version
test ! -e .env
test ! -e .env.local
test ! -e .env.production
test ! -e .env.production.local
npm ci --no-audit --no-fund
npx --no-install tsc --noEmit
env -i HOME="$HOME" PATH="$PATH" CI=1 NEXT_TELEMETRY_DISABLED=1 \
  SITE_URL=https://kermanatari.ir NEXTAUTH_URL=https://kermanatari.ir \
  MONGODB_URI='mongodb://127.0.0.1:1/rollback_build?serverSelectionTimeoutMS=200' \
  HYBRID_CHECKOUT_ENABLED=false PRINT_DEPLOYMENT_TARGET=local npm run build
test -s .next/BUILD_ID
test -s .next/server/pages/_error.js
test -f ecosystem.config.cjs
test -f node_modules/next/dist/bin/next
git rev-parse HEAD
```

Review all public build-time settings against the active release before accepting the artifact. Verify startup and the built asset health probe only under an isolated runtime with mocked providers. Keep production credentials outside the artifact. In the later approved release window, explicitly plan how the validated fallback becomes the actual healthy live release before the feature activates, or separately audit a release procedure that accepts an explicit fallback path. The current deploy script checks the candidate against `vps-release` and `main`. Do not bypass that gate to run the rollback branch. Before any approved candidate rollout, verify the fallback SHA, working directory, actual systemd and PM2 behavior, health probes, and handling of live payment attempts. Rollback still requires safely draining feature-era authorities and reservations.

[Production gates](phase-3-production-readiness.md) · [Final VPS disk cleanup checklist](payment-readiness-migration.md#post-deployment-maintenance-checklist)

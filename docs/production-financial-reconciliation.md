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

For aggregate cross-checks of the four exact owner charges, repeat the read with `--owner-manifest "$case_dir/owner-charge-manifest.json"` using the draft produced by the owner-charge runbook. This accepts the verified owner's private `ownerId` and four distinct `charges[].transactionId` values. The audit needs no merchant evidence or approval number in that file. Keep the file protected and never commit it. The report shows only the count and aggregate value of matching pending or previously marked records, conflicting evidence, and missing or wrongly owned records. Four matches by amount do not establish ownership. Merchant confirmation remains required regardless of either count. [Prepare the exact owner-charge draft](payment-readiness-migration.md#identify-the-exact-four-and-prepare-the-private-draft)

MongoDB 5.0 and later can serve a shared point-in-time snapshot for these reads outside a transaction. The tool fails closed if the snapshot cannot complete. Only for explicit diagnosis of a deployment that reports snapshot as unsupported, append `--allow-inconsistent`. Independent majority reads produce `reliablePointInTime: false` and exit code 2. Treat that output as preliminary. Errors such as permission denial, lost connectivity, and expired snapshots remain failures. The tool caps its input at 100,000 projected records and fails instead of returning partial totals. If necessary, arrange an approved isolated snapshot or a bounded audit for larger datasets. [MongoDB snapshot reads](https://www.mongodb.com/docs/manual/reference/read-concern-snapshot/)

## Production snapshot result

The owner reported a successful read-only snapshot with `reliablePointInTime: true`. The 17 wallets had a total recorded balance of zero toman, zero completed wallet credits and debits, zero wallet logs, and zero active holds. All 17 opening checkpoints are unknown and no wallet could be fully reconciled.

Five paid orders totalled 12,520,000 toman. The owner confirmed that all five appear in Zarinpal. Independent reference and amount matching for each order remains pending, so historical tender remains unverified. The five initiated gateway requests totalled 26,639,000 toman and require a separate settlement review. The owner confirmed that the four personal test attempts totalled 400,000 toman and that no payment was made. Independent proof that each attempt is neither successful nor still settleable remains pending. The audit identified no confirmed discrepancies in the retained evidence. It could not establish historical opening balances, tender, or merchant settlement. [Exact identification and reconciliation commands](payment-readiness-migration.md#the-four-owner-test-charges)

## Interpret the aggregates

- **Wallets.** The opening figure is the earliest usable retained before-balance checkpoint with an ordered, matched mutation log. It does not establish a wallet's balance at inception. A missing checkpoint is unknown, even when the current balance is zero. The non-negative current amounts and invalid or negative rows are reported separately. An anchored wallet can still be incomplete because of uncertain directions, mismatched evidence, key collisions, or unsupported standalone markers.
- **Ledger and logs.** Completed payments and expirations are debits. Adjustments need matching before/after evidence for direction. An active reservation is already deducted from the wallet. A completed reservation uses the completed ledger debit once. A cancelled reservation uses its original debit and the actual release credit, allowing for expired promotional amounts. Hold and refund counters may overlap with ledger counters. Sum them only when their categories are disjoint.
- **Orders and refunds.** Checkout price components, recorded tender splits, independently retained wallet or gateway evidence, and cancellations are distinct checks. A historical gateway receipt may be absent because the settling handler removed `TempPayment`. Historical orders without sufficient allocation or refund evidence remain unverified. A manually reported external refund reference is still unverified. Compare external captures and refunds with the merchant statements separately. The audit's daily-time classification uses the run start as its date reference.
- **Expiring credit.** The audit matches wallet buckets and retained allocations to original ledger sources, checks ownership and expiry, compares outstanding allocations against original credits, and reports missing, incompatible, or underdocumented sources. Historical allocations can reference the same source over time. Only current wallet buckets and active holds count toward the outstanding capacity check.
- **Balance gaps.** Unexplained differences are current balance minus opening checkpoint and provable movements. Signed totals and absolute totals are both reported so positive and negative discrepancies cannot cancel out unseen. The output also reports intermediate checkpoint discontinuities. A difference among incomplete or unknown-opening wallets cannot be calculated reliably. Keep those wallets in review even if the unexplained total for anchored wallets is zero.

The synthetic replica-set fixture verified an opening checkpoint total of 1,250 toman, one unexplained difference of minus 10 toman, one 100-toman hold, and four exact manifest matches totaling 400,000 toman.

## Approved loyalty reversal

The owner approved all nine policies for new cancellations. The implementation uses original purchase evidence and places unrecoverable or ambiguous cases into administrator review. Historical adjustments still require separate authorization. [Approved policy and operational behavior](loyalty-cancellation-policy.md)

## Rollback artifact provisioned without activation

The owner built and checked `abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54` on Ubuntu at `~/projects/kermanatari-deploy/rollback-artifacts/abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54`. The artifact is staged for an approved manual pinned rollout. Verify the payment drain, artifact integrity, public build settings and protected runtime inputs. Leave the existing production pointers and PM2 process in place until the authorized window. [Read-only fallback checks](safe-vps-deployment.md#read-only-verifier-for-the-pinned-path)

[Production gates](phase-3-production-readiness.md) · [Final VPS disk cleanup checklist](payment-readiness-migration.md#post-deployment-maintenance-checklist)

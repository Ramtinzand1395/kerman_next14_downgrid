# Payment readiness migration

The owner-provided read-only audit reported replica-set database `test`, 1,049 users, 5 orders, and 17 wallets. The audited financial inconsistency and email duplicate counters were zero. Four pending owner test charges of 100,000 toman each lacked a local gateway authority. Their aggregate face value is 400,000 toman. Gateway settlement still requires independent confirmation.

The migration has separate `indexes` and `charges` operations. Both default to dry-run. Each production apply requires a separately approved change ID, an explicit `--apply`, the expected database in `--database`, and a dedicated write credential. The change ID is for the audit trail. Approval itself must be obtained through the owner's change process. Keep `HYBRID_CHECKOUT_ENABLED=false` throughout. This procedure does not release an application version.

## Index scope

| Collection | Index name | Required options |
| --- | --- | --- |
| `temppayments` | `userId_1_idempotencyKey_1` | Ascending compound, unique, partial on string `idempotencyKey` |
| `orders` | `paymentAuthority_1` | Ascending, unique, sparse |
| `couponusages` | `order_1` | Ascending, unique |
| `hybridcheckouts` | `refundReference_1` | Ascending, unique, partial on string `refundReference` |
| `hybridcheckouts` | `status_1_expiresAt_1` | Ascending compound |
| `hybridcheckouts` | `status_1_nextEffectsAt_1` | Ascending compound |
| `users` | `unique_verified_email_key` | Ascending `verifiedEmailKey`, unique, partial on strings |
| `users` | `unique_google_subject` | Ascending `googleSubject`, unique, partial on strings |
| `emaillinkchallenges` | `expiresAt_1` | Ascending TTL on `expiresAt`, `expireAfterSeconds: 0` |

The first six and the TTL definitions match the Mongoose models. The identity indexes match the User string paths, the existing email index migration, and the exact names checked by the Google linking route. The migration checks key order, options, and name collisions, and checks qualifying rows for duplicates before building new unique indexes. A blocked item prevents all builds for that run. Non-simple target collection collations and unexpected multikey values require review. MongoDB enforces uniqueness again during each index build. DDL builds are separate operations, so an interrupted apply can leave a subset installed. Re-run dry-run before retrying. Repeated apply skips compatible existing indexes. The TTL can expire existing email verification challenges once built. It applies only to that challenge collection.

## VPS preparation and dry run

Run as the approved repository operator with Node 24. Use a detached audit worktree and the full, reviewed feature-branch SHA containing this migration. Use the private credential files below with mode `0600`. Configure each with an explicit `/test` database component in `MONGODB_URI` and verify the cluster in the provider console. Database name alone cannot distinguish production from staging.

```bash
set -eu
set +x
umask 077
repo="$HOME/projects/kerman_next14_downgrid"
audit_checkout="$HOME/projects/kermanatari-payment-audit"
private="$HOME/.config/kermanatari"
cd "$repo"
git fetch origin refs/heads/feature/profile-support-email-wallet
printf 'Reviewed full migration SHA: '
read -r migration_sha
test "$(git rev-parse FETCH_HEAD)" = "$migration_sha"
git worktree add --detach "$audit_checkout" "$migration_sha"
cd "$audit_checkout"
npm ci --ignore-scripts

env -u MONGODB_URI -u NODE_OPTIONS node --env-file="$private/mongo-audit.env" \
  scripts/migrate-payment-readiness.mjs indexes --database test \
  > "$private/payment-indexes-before.json"
cat "$private/payment-indexes-before.json"
```

Review the preflight with the database owner. A same-key or same-name index with different options requires a separate decision. Conflicting keys and records stay in place. The `mongo-audit.env` identity needs database-level read and index listing access. `mongo-index.env` uses a separate identity with those reads and scoped creation permissions on the target collections. When a target collection is absent, the approved scope must allow its implicit creation. `mongo-charge-maintenance.env` uses a third identity with reads on `wallets`, `temppayments` and `wallettransactions` and update permission only on `wallettransactions`.

### Index apply after explicit approval

Verify a current restorable backup and review the existing challenge TTL exposure. Serialize this index operation with other schema work. Capture the dry-run baseline before applying. Run this block only with the owner's approved index change ID.

```bash
cd "$HOME/projects/kermanatari-payment-audit"
private="$HOME/.config/kermanatari"
printf 'Approved index change ID: '
read -r index_change
env -u MONGODB_URI -u NODE_OPTIONS node --env-file="$private/mongo-index.env" \
  scripts/migrate-payment-readiness.mjs indexes --database test --apply --approval "$index_change"
env -u MONGODB_URI -u NODE_OPTIONS node --env-file="$private/mongo-audit.env" \
  scripts/migrate-payment-readiness.mjs indexes --database test
```

The final dry run must show all nine as `present` before the index change is accepted. Preserve the original baseline and the change log to distinguish newly built indexes from pre-existing ones.

## The four owner test charges

1. In the approved private read-only session, identify the exact four ledger `_id` values under the confirmed owner's `user` and record each current `updatedAt` in UTC ISO format. Confirm each is a `charge`, `pending`, exactly 100,000 toman, at least 24 hours old, and has no gateway authority, gateway reference, or linked TempPayment. Keep the identifiers in the private manifest.
2. The owner verifies in the merchant records, including the merchant previously used if it changed, that each attempt has no successful or still-settleable payment. Check amount and time window against financial records. Missing local authority alone is insufficient. Any ambiguity leaves all four pending. Record an internal evidence reference and verification timestamp per entry. The script checks the attestation and local data. Merchant verification itself is performed by the owner.
3. Create `$HOME/.config/kermanatari/owner-charge-manifest.json` with mode `0600`. Its top-level `ownerId` is the confirmed owner's 24-character lowercase ObjectId. Its `charges` array must contain exactly four distinct objects shaped as follows, using privately verified data instead of the example values.

```json
{
  "transactionId": "000000000000000000000001",
  "expectedUpdatedAt": "2026-11-25T08:00:00.000Z",
  "checkedAt": "2026-11-30T08:00:00.000Z",
  "gatewayFinding": "no_successful_or_settleable_payment",
  "evidenceRef": "CHANGE-RECORD-ITEM-1"
}
```

```bash
cd "$HOME/projects/kermanatari-payment-audit"
private="$HOME/.config/kermanatari"
env -u MONGODB_URI -u NODE_OPTIONS node --env-file="$private/mongo-audit.env" \
  scripts/migrate-payment-readiness.mjs charges --database test \
  --manifest "$private/owner-charge-manifest.json"
```

An initial dry run should show `eligible: 4`, `eligibleToman: 400000`, and `updated: 0`. If approved, recheck the gateway evidence just before applying. During the approved change window, ensure no legacy or out-of-band writer can attach a payment to these rows independently of the ledger update. The application version with atomic authority binding updates the same ledger row inside a transaction. If the active writer behavior cannot be established and isolated, defer this change.

```bash
cd "$HOME/projects/kermanatari-payment-audit"
private="$HOME/.config/kermanatari"
printf 'Approved charge reconciliation change ID: '
read -r charge_change
env -u MONGODB_URI -u NODE_OPTIONS node --env-file="$private/mongo-charge-maintenance.env" \
  scripts/migrate-payment-readiness.mjs charges --database test \
  --manifest "$private/owner-charge-manifest.json" --apply --approval "$charge_change"
env -u MONGODB_URI -u NODE_OPTIONS node --env-file="$private/mongo-audit.env" \
  scripts/migrate-payment-readiness.mjs charges --database test \
  --manifest "$private/owner-charge-manifest.json"
```

The operation marks the four ledger rows `failed` in one transaction and records the incident reason, approval, verification timestamp, and a hash of each evidence entry in metadata. It retains the original ledger records, amounts, existing metadata, and wallet balances. It does not initiate, verify, or refund a gateway payment. The final dry run should report `alreadyReconciled: 4` and `updated: 0`. Retain the evidence-to-hash mapping in the approved incident record. Share only the aggregate result.

## Rollback

- Leave compatible additive indexes in place during normal application rollback. If a particular index must be removed, obtain separate approval. Compare the saved preflight and the execution log and confirm that the exact name and definition were created by this change and are unused by the running version. Remove only that named index with the DBA's scoped credential and `db.getCollection("<reviewed collection>").dropIndex("<reviewed exact name>")` in the verified database. A pre-existing or concurrently created index requires its own review. Then run the read-only dry run again. Removing the TTL index does not restore already expired challenges.
- An aborted charge apply leaves the batch unchanged. If evidence changes after a successful apply, preserve the historical markers and confirm the merchant outcome independently. Route any captured payment to an approved reconciliation. Reopening failed ledger rows or restoring a whole backup in place can create duplicate payment or overwrite unrelated activity and requires a separately reviewed recovery procedure.

## Post-deployment maintenance checklist

- [ ] Archive approved audit evidence in the private change record. Revoke the temporary DB identities, remove the private credential and manifest files through the owner's secrets process, and remove the detached audit worktree with `git worktree remove "$HOME/projects/kermanatari-payment-audit"` from the repository after confirming it contains no unarchived work.
- [ ] Identify obsolete failed Next.js builds. Check the active release symlink and PM2 working directory before removing old build artifacts. Preserve current and rollback builds.
- [ ] Review old release directories and associated predeploy backups. Retain the active version and all required rollback versions, including any release needed to handle outstanding payment callbacks.
- [ ] Review npm cache usage and oversized application, PM2, and scheduler logs. Apply the existing cache and log-retention policy after checking for ongoing investigations.
- [ ] Review Ubuntu security updates in a separate maintenance window, including reboot requirements.
- [ ] Re-enable automatic deployment only after production acceptance, with an approved rollback version and policy for outstanding callbacks.

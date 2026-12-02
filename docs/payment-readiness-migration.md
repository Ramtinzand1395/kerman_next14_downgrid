# Payment readiness migration

The owner-provided read-only audit reported replica-set database `test`, 1,049 users, 5 orders, and 17 wallets. The audited financial inconsistency and email duplicate counters were zero. Four pending owner test charges of 100,000 toman each lacked a local gateway authority. Read-only inspection identified two transactions on each of two owner-confirmed accounts. Their aggregate face value is 400,000 toman. Gateway settlement still requires independent confirmation.

The migration has separate `indexes` and `charges` operations. Both default to dry-run. Each production apply requires a separately approved change ID, an explicit `--apply`, the expected database in `--database`, and a dedicated write credential. The change ID is for the audit trail. Approval itself must be obtained through the owner's change process. Keep `HYBRID_CHECKOUT_ENABLED=false` throughout. This procedure does not release an application version.

## Index scope

| Collection | Index name | Required options |
| --- | --- | --- |
| `temppayments` | `userId_1_idempotencyKey_1` | Ascending compound, unique, partial on string `idempotencyKey` |
| `orders` | `unique_payment_authority` | Ascending on `paymentAuthority`, unique, sparse |
| `couponusages` | `unique_coupon_usage_order` | Ascending on `order`, unique, non-sparse |
| `hybridcheckouts` | `refundReference_1` | Ascending, unique, partial on string `refundReference` |
| `hybridcheckouts` | `status_1_expiresAt_1` | Ascending compound |
| `hybridcheckouts` | `status_1_nextEffectsAt_1` | Ascending compound |
| `users` | `unique_verified_email_key` | Ascending `verifiedEmailKey`, unique, partial on strings |
| `users` | `unique_google_subject` | Ascending `googleSubject`, unique, partial on strings |
| `emaillinkchallenges` | `expiresAt_1` | Ascending TTL on `expiresAt`, `expireAfterSeconds: 0` |

The first six and the TTL definitions match the Mongoose models. The identity indexes match the User string paths, the existing email index migration, and the exact names checked by the Google linking route. The migration checks key order, options, and name collisions, and checks qualifying rows for duplicates before any DDL. A blocked item prevents all mutations for that run. Non-simple target collection collations and unexpected multikey values require review. The TTL applies only to the email verification challenge collection.

The production preflight identified seven missing indexes and two legacy non-unique indexes. `orders.paymentAuthority_1` is ascending and sparse. `couponusages.order_1` is ascending and non-sparse. The owner reported 5 order rows and 0 coupon usage rows with no duplicate, missing, null, or array keys. Recheck against current data before applying.

### Select a strategy

- **Atlas Free / M0** uses `--strategy atlas-m0`. The owner confirmed MongoDB 8.0, wire version 25, and a three-node replica set. FCV inspection returned Atlas code `8000`. This strategy uses ordinary replicated `createIndexes` on a writable replica-set primary with MongoDB 5.0 or later. It does not request FCV or issue `collMod`. It creates the exact named unique indexes in the table alongside the exact legacy indexes, and leaves both legacy definitions unchanged. A prepared legacy index or an already-converted legacy unique index requires review before switching strategies. [Same-key basic and unique indexes](https://www.mongodb.com/docs/manual/core/index-unique/#basic-and-unique-indexes-with-duplicate-key-patterns) · [Atlas command restrictions](https://www.mongodb.com/docs/atlas/unsupported-commands/) · [`createIndexes`](https://www.mongodb.com/docs/manual/reference/command/createindexes/)
- **In-place** remains the default. It requires MongoDB 6.0 or later and a readable, stable FCV of 6.0 or later. Its dry run reports `convert` and whether the index is prepared. Approved apply sets `prepareUnique`, runs the server uniqueness dry run, and finalizes uniqueness under the original names. An unavailable FCV blocks this strategy. No automatic fallback occurs. [MongoDB in-place conversion](https://www.mongodb.com/docs/manual/core/index-unique/convert-to-unique/)

Both CLI dry runs use only catalog and data reads. Apply rechecks duplicates immediately before each unique build. MongoDB checks again during the build. Index changes are separate, sequential operations. After an interruption or ambiguous reply, capture a fresh dry run, verify the recorded progress, and resume under explicit approval. Matching completed indexes are skipped.

Application queries and callbacks use field names. The checkout and coupon paths have no name-based hints or dependencies on either legacy index name. Mongoose declares the named unique definitions and disables automatic index builds on `Order` and `CouponUsage` in production. Review the existing Order and CouponUsage indexes against both schemas before release, including order identifiers, reporting indexes, and the active coupon slot index. The nine-target migration does not provision any unrelated missing index. The general financial audit reports the canonical name and whether it is present, and can also recognize an exact legacy index finalized by the in-place strategy.

### Atlas limits and validation

MongoDB permits 64 indexes per collection, including `_id`. The M0 plan counts the current indexes and projects the total, including an implicit `_id` for a new collection. It blocks builds that would exceed the limit. Atlas Free also limits a cluster to 100 databases, 500 collections, and 0.5 GB including index storage. Check current cluster-wide headroom in Atlas before production apply, particularly if the plan creates collections. The CLI checks per-collection index capacity and builds one index at a time with majority acknowledgment and the server's default commit quorum. Rolling index builds are unavailable on M0. [MongoDB 8.0 index limits](https://www.mongodb.com/docs/v8.0/reference/limits/#indexes) · [Atlas Free limits](https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/) · [Atlas storage reporting](https://www.mongodb.com/docs/atlas/free-tier-commands/)

The owner completed the isolated M0 migration rehearsal from `ae5f816` using synthetic data. Atlas reported wire version 25 and `additiveSupport.supported: true`. All nine indexes were created and verified, both basic indexes remained, duplicate enforcement passed for payment authority, coupon order, verified email, and Google subject, the challenge TTL expired its fixture, and replay built zero indexes. The rollback application smoke later passed against the already rehearsed cluster. Preserve both sets of evidence. Production storage headroom and verification of the deployed fallback path remain separate gates. [Production readiness report](phase-3-production-readiness.md)

## VPS preparation and dry run

Run as the approved repository operator with Node 24. Update the existing detached audit worktree to the full, reviewed feature-branch SHA. Use the private credential files below with mode `0600`. Configure each with an explicit `/test` database component in `MONGODB_URI` and verify the cluster in the provider console. Database name alone cannot distinguish production from staging.

```bash
set -eu
set +x
umask 077
audit_checkout="$HOME/projects/kermanatari-payment-audit"
private="$HOME/.config/kermanatari"
cd "$audit_checkout"
test -z "$(git status --porcelain)"
git fetch origin refs/heads/feature/profile-support-email-wallet
printf 'Reviewed full migration SHA: '
read -r migration_sha
test "$(git rev-parse FETCH_HEAD)" = "$migration_sha"
previous_sha=$(git rev-parse HEAD)
git switch --detach "$migration_sha"
if ! test -f node_modules/mongodb/package.json || ! git diff --quiet "$previous_sha" "$migration_sha" -- package-lock.json; then
  npm ci --ignore-scripts
fi

baseline=$(mktemp "$private/payment-indexes-before.XXXXXX")
printf 'Preflight report: %s\n' "$baseline"
env -u MONGODB_URI -u NODE_OPTIONS node --env-file="$private/mongo-audit.env" \
  scripts/migrate-payment-readiness.mjs indexes --strategy atlas-m0 --database test \
  > "$baseline"
cat "$baseline"
```

Review the preflight with the database owner. Before the first Atlas apply, expect nine `create` entries, two with `alongside`, zero `blocked`, and `additiveSupport.supported: true`. Any different state needs review or an explanation from recorded progress.

| Credential | Minimum access for this procedure |
| --- | --- |
| `mongo-audit.env` | `listCollections` on `test`, and `listIndexes` and `find` on target collections. Use a read-only account. |
| `mongo-index.env` | The same inspection access plus `createIndex` on target collections. Allow collection creation within that scope if a target does not exist. Document updates, document deletion, index removal, and `collMod` are unnecessary for Atlas. |
| `mongo-charge-maintenance.env` | Reads on `wallets`, `temppayments` and `wallettransactions`, plus `update` on `wallettransactions`. Used only for the separately approved charge procedure. |

The separate in-place strategy also requires cluster `getParameter` for the FCV query and scoped `collMod` privileges on `orders` and `couponusages`. Atlas M0 uses the permissions in the table. [MongoDB privilege actions](https://www.mongodb.com/docs/manual/reference/privilege-actions/)

### Index apply after explicit approval

Verify a current restorable backup, the isolated M0 rehearsal, storage headroom, and existing challenge TTL exposure. Schedule a quiet window and serialize with other DDL, including application startup that could build indexes. Capture the dry-run baseline before applying. Run this block only with the owner's approved change ID covering the nine additive builds.

```bash
cd "$HOME/projects/kermanatari-payment-audit"
set -eu
set +x
umask 077
private="$HOME/.config/kermanatari"
printf 'Approved index change ID: '
read -r index_change
env -u MONGODB_URI -u NODE_OPTIONS node --env-file="$private/mongo-index.env" \
  scripts/migrate-payment-readiness.mjs indexes --strategy atlas-m0 --database test --apply --approval "$index_change" \
  >> "$private/payment-index-apply.log" 2>&1
env -u MONGODB_URI -u NODE_OPTIONS node --env-file="$private/mongo-audit.env" \
  scripts/migrate-payment-readiness.mjs indexes --strategy atlas-m0 --database test
```

The apply checks all nine indexes are `present`. Confirm the same in the final read-only run, including both exact canonical names, and compare the two unchanged legacy definitions with the baseline. Preserve the baseline and the change log. Review partial completion or any provider error before requesting approval to resume.

## The four owner test charges

The owner confirmed both accounts belong to the same person, with two personal attempts of 100,000 toman on each account and no payment made. Owner confirmation establishes scope. Independent merchant evidence must still rule out a successful or still-settleable payment for each attempt. A missing local authority, an old pending status, or a zero wallet balance is insufficient.

### Identify the exact four and prepare the private draft

Run on the VPS from the existing reviewed audit checkout. Use Node 24 with the already installed MongoDB driver. Verify the approved production Atlas SRV host in the Atlas console for Cluster0 and use the read-only identity for database `test`. Keep the incident directory and its reports private. Resolve both User ObjectIds from the owner's authenticated accounts or an authorized administrator lookup. Enter only the verified ObjectIds. Do not select by amount alone.

```bash
set +x
set -euo pipefail
umask 077
cd "$HOME/projects/kermanatari-audit"
test -r node_modules/mongodb/package.json
private="$HOME/.config/kermanatari"
audit="$private/mongo-audit.env"
test -r "$audit"
case_dir=$(mktemp -d "$private/owner-charge-case.XXXXXXXX")
printf 'Private case directory: %s\n' "$case_dir"
read -r -p 'Approved production Atlas SRV host: ' atlas_host
[[ "$atlas_host" =~ ^[a-z0-9.-]+\.mongodb\.net$ ]]
owner_ids=()
for n in 1 2; do
  read -rs -p "Verified User ObjectId for account $n: " owner_id
  printf '\n'
  [[ "$owner_id" =~ ^[a-f0-9]{24}$ ]]
  owner_ids+=("$owner_id")
done
[[ "${owner_ids[0]}" != "${owner_ids[1]}" ]]
printf '%s\n' "${owner_ids[@]}" | jq -Rn '{ownerIds:[inputs]}' > "$case_dir/owners.json"
unset owner_id

env -u MONGODB_URI -u NODE_OPTIONS node --env-file="$audit" \
  scripts/inspect-payment-reconciliation.mjs owner --atlas-host "$atlas_host" \
  --selection "$case_dir/owners.json" --output "$case_dir/candidates.json"
```

Open `candidates.json` privately. Match the four exact transaction IDs to the owner's records, `charge` type, `pending` status, amount, creation and last update timestamps in UTC, and wallet ownership. Review local evidence flags for each entry. Exclude unrelated or ambiguous attempts even if they have the same amount. If the owner cannot establish which four IDs are in scope, stop. Enter the four privately identified IDs to refresh them in a single read-only snapshot and create the draft:

```bash
charge_ids=()
for account in 1 2; do
  for n in 1 2; do
    read -rs -p "Reviewed transaction ID $n for account $account: " charge_id
    printf '\n'
    [[ "$charge_id" =~ ^[a-f0-9]{24}$ ]]
    charge_ids+=("$charge_id")
  done
done
printf '%s\n' "${owner_ids[@]}" "${charge_ids[@]}" |
  jq -Rn '[inputs] | {ownerIds:.[0:2],charges:[
    {ownerId:.[0],transactionId:.[2]}, {ownerId:.[0],transactionId:.[3]},
    {ownerId:.[1],transactionId:.[4]}, {ownerId:.[1],transactionId:.[5]}
  ]}' > "$case_dir/exact-four.json"
unset charge_id charge_ids owner_ids
manifest="$case_dir/owner-charge-manifest.json"
env -u MONGODB_URI -u NODE_OPTIONS node --env-file="$audit" \
  scripts/inspect-payment-reconciliation.mjs owner --atlas-host "$atlas_host" \
  --selection "$case_dir/exact-four.json" --output "$manifest"
```

Regenerate any single-account draft with this procedure. The draft requires four distinct rows and exactly two per confirmed account. Each row pins its transaction, User and wallet ObjectIds, 100,000 toman amount, and both timestamps. Wallet ownership is verified independently for each row. Each row must remain unchanged in scope, at least 24 hours since its last update, and free of detected authority, reference, live lease, linked TempPayment, and wallet settlement evidence. It leaves `checkedAt`, `gatewayFinding` and `evidenceRef` empty on purpose. The migration will reject the draft until those fields have been populated with reviewed evidence.

### Merchant evidence, dry run and separately approved apply

For each of the four rows, look up **1,000,000 rial** in the independent Zarinpal records or obtain a provider statement for the account used at the time. Review the attempt's UTC creation and update timestamps and the surrounding request, settlement and late-payment window. Check retired merchant accounts if relevant. Retain the report or support case privately and record the per-attempt decision, evidence reference, and verification time. An ambiguous same-amount match or any paid, settleable, or unclassified result blocks the whole batch. A verified negative finding allows the operator to fill the three empty fields on that row:

- `gatewayFinding` is `no_successful_or_settleable_payment`.
- `checkedAt` is the actual verification time in UTC ISO format with milliseconds and a trailing `Z`.
- `evidenceRef` is the internal incident evidence reference for that finding. Keep statements and any gateway authorities outside Git and the manifest.

Preserve each generated transaction, user and wallet ID, amount and both timestamps. Use the same reviewed manifest for dry-run, apply and postflight. In the same Bash session, validate each credential file without connecting before using it. The URI should use the exact approved SRV host and `/test`.

```bash
check_atlas_env() {
  env -u MONGODB_URI -u NODE_OPTIONS node --env-file="$1" -e '
    try {
      const uri = new URL(process.env.MONGODB_URI);
      if (uri.protocol !== "mongodb+srv:" || uri.host !== process.argv[1] || uri.pathname !== "/test") process.exit(1);
    } catch { process.exit(1); }' "$atlas_host"
}
check_atlas_env "$audit"
env -u MONGODB_URI -u NODE_OPTIONS node --env-file="$audit" \
  scripts/migrate-payment-readiness.mjs charges --database test --manifest "$manifest" \
  > "$case_dir/charge-dry-run.json"
jq -e '.eligible == 4 and .eligibleToman == 400000 and .alreadyReconciled == 0 and .updated == 0' \
  "$case_dir/charge-dry-run.json" >/dev/null
```

The next block is for a **separately approved production write window only**. Recheck the independent evidence and the dry-run immediately before applying. Isolate any legacy or out-of-band writer that can attach a payment without updating the ledger row. Defer if the active behavior or isolation cannot be verified. Use the temporary maintenance identity with reads on `wallets`, `temppayments`, `walletlogs` and `wallettransactions`, and update permission scoped to `wallettransactions`. It needs no update permission on orders or wallets. Record the approved change ID. If an earlier apply result is uncertain, go directly to the read-only postflight.

```bash
maintenance="$private/mongo-charge-maintenance.env"
check_atlas_env "$maintenance"
read -r -p 'Separately approved charge change ID: ' charge_change
[[ "$charge_change" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$ ]]
env -u MONGODB_URI -u NODE_OPTIONS node --env-file="$maintenance" \
  scripts/migrate-payment-readiness.mjs charges --database test \
  --manifest "$manifest" --apply --approval "$charge_change" \
  >> "$case_dir/charge-apply.log" 2>&1
```

Read-only postflight using the same evidence:

```bash
check_atlas_env "$audit"
env -u MONGODB_URI -u NODE_OPTIONS node --env-file="$audit" \
  scripts/migrate-payment-readiness.mjs charges --database test --manifest "$manifest" \
  > "$case_dir/charge-postflight.json"
jq -e '.eligible == 0 and .alreadyReconciled == 4 and .updated == 0' "$case_dir/charge-postflight.json" >/dev/null
```

Apply marks the ledger rows `failed` in one transaction. It retains all four records, their amounts, idempotency keys, and existing metadata. It adds the approval, per-entry evidence hash, original timestamps, verification time and reconciliation time. Wallet balances and orders stay intact. Retrying with the same evidence is idempotent. Preserve the manifest and evidence-to-hash mapping privately. Share only aggregate results.

## Reconcile the initiated gateway requests separately

The prior snapshot reported five initiated requests totaling 26,639,000 toman. The owner confirmed five paid website orders are recorded in Zarinpal. Those two populations require separate matching. The reported aggregate paid order value was 12,520,000 toman. Take a fresh read-only snapshot so a status change is visible. The private report lists exact request and order IDs, times, amounts and authority/reference hashes. It emits no full authorities, merchant identifiers or contact information.

```bash
env -u MONGODB_URI -u NODE_OPTIONS node --env-file="$audit" \
  scripts/inspect-payment-reconciliation.mjs gateway --atlas-host "$atlas_host" \
  --output "$case_dir/gateway-and-paid-orders.json"
```

- Compare each initiated request with merchant records using the exact authority when retained by the merchant, the request time window, and the original rial amount. A local authority hash can be checked against the SHA-256 of the exact merchant authority string without a trailing newline. An amount and a timestamp alone cannot resolve a collision.
- For each initiated request, record the merchant account and evidence reference privately. Classify it as settled and linked to the exact paid order, settled with no or conflicting local order, still settleable, terminal unpaid, or unknown. Check refunds, duplicates and later settlements explicitly. Keep unresolved requests unchanged and route them to merchant review.
- Verify each of the five paid orders independently against the merchant amount, reference, status and settlement date. Track missing or conflicting evidence as an exception. Leave stored tender fields and genuine orders intact.
- Compare merchant rial amounts with the private report's rial field. Divide by 10 once for toman. Preserve the five-request and five-order totals separately and record any difference from the prior snapshot. This checklist provides no authorization to alter those records.

## Rollback

- For an Atlas application rollback, leave the additive indexes and their legacy counterparts in place. Before applying the migration, validate the rollback build against both index pairs in the isolated rehearsal. Older binaries can attempt to create a unique index under the occupied legacy name. In particular, checkout awaits `CouponUsage.init()`, which can fail on that conflict. Use a rollback build that retains the production auto-index guard on both models and verify coupon checkout and payment callback startup before accepting it. If only a pre-guard binary is available, prepare and validate a rollback build separately before applying. If migration stopped partway, keep the completed indexes and rerun the read-only plan. Any change to remove or relax a uniqueness guarantee requires its own approved recovery plan. The TTL can expire existing verification challenges. An application rollback does not restore expired challenges.
- If an index is only prepared, the preferred recovery is to leave the duplicate guard in place, investigate the failure, and resume after approval. If the DBA must revert the guard, first verify the exact name, key and sparse option with `listIndexes`, confirm that `prepareUnique: true` is present and `unique: true` is absent, and obtain a separate rollback approval. On the verified `test` database, run **only** the applicable command below with the scoped `collMod` identity. Then re-run the read-only plan.
- Once finalized, MongoDB does not support reverting `unique` to `false` with `collMod`. Keep the converted index during an application rollback. A downgrade that actually requires removal of the uniqueness constraint needs a separately approved replacement and restore rehearsal. [MongoDB `collMod` limitations](https://www.mongodb.com/docs/manual/reference/command/collmod/)
- An aborted charge apply leaves the batch unchanged. If evidence changes after a successful apply, preserve the historical markers and confirm the merchant outcome independently. Route any captured payment to an approved reconciliation. Reopening failed ledger rows or restoring a whole backup in place can create duplicate payment or overwrite unrelated activity and requires a separately reviewed recovery procedure.

```javascript
// Approved rollback of preparation only. Select only the affected index.
db.getSiblingDB("test").runCommand({ collMod: "orders",
  index: { name: "paymentAuthority_1", prepareUnique: false }, writeConcern: { w: "majority" } });
db.getSiblingDB("test").runCommand({ collMod: "couponusages",
  index: { name: "order_1", prepareUnique: false }, writeConcern: { w: "majority" } });
```

### Isolated Atlas application smoke

The 2026-12-01 loopback smoke passed at rollback SHA `abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54`. Login returned HTTP 200, checkout and callback replay settled one synthetic order, cancellation left settlement counts unchanged, and the index definitions matched before and after. The test intercepted the known invalid `TempPayment` index attempt and preserved the provisioned partial unique index.

Build the rollback commit `abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54` in the rollback worktree. Run the application smoke against synthetic fixtures in the already rehearsed, isolated M0 cluster. Reuse its existing index pairs. Keep the staging URI and a freshly generated staging-only NextAuth secret in a mode-0600 env file. Use a fake merchant ID and remove all real SMS, SMTP, GA4, and notification-provider configuration. Do not start workers. Allow app egress only to the isolated Atlas hosts and required DNS. Bind the app to loopback. Use a dedicated test runtime and do not load production env files.

Use the isolated `KermanAtari-Staging` project, `KermanAtari-Test` cluster, and `staging` database. Verify the owner-supplied SRV URI locally before opening a database connection. The check below prints only the verification result. It rejects alternate hosts, database paths, and options that can change routing or TLS validation. If the protected file is absent, obtain it through the owner's secure credential channel. Keep the completed migration rehearsal as evidence.

```bash
private="$HOME/.config/kermanatari"
test -r "$private/rollback-smoke.env"
env -u MONGODB_URI -u NODE_OPTIONS \
  node --env-file="$private/rollback-smoke.env" --input-type=module - <<'NODE'
try {
  const uri = new URL(process.env.MONGODB_URI);
  const validOptions = [...uri.searchParams].every(([key, value]) =>
    (key === "appName" && value.length <= 100) ||
    (key === "authSource" && value === "admin") ||
    (key === "retryWrites" && ["true", "false"].includes(value)) ||
    (key === "w" && value === "majority"));
  if (uri.protocol !== "mongodb+srv:" || uri.hostname !== "kermanatari-test.e8erozf.mongodb.net" ||
      uri.pathname !== "/staging" || uri.port || uri.hash ||
      !uri.username || !uri.password || !validOptions) throw new Error();
  console.log("Isolated Atlas hostname and database verified");
} catch {
  console.error("Missing credentials or staging URI failed verification");
  process.exitCode = 1;
}
NODE
```

```bash
test "$(git rev-parse HEAD)" = abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54
npm ci --ignore-scripts
npx tsc --noEmit
npm run lint
ROLLBACK_INDEX_LOCAL_TESTS=true MONGOMS_VERSION=8.0.30 node --test \
  payment-index-rollback-compat.test.mjs checkout-order-flow.test.mjs \
  coupon-management.test.mjs shipping-policy.test.mjs

private="$HOME/.config/kermanatari"
env -u MONGODB_URI -u NODE_OPTIONS \
  node --env-file="$private/rollback-smoke.env" \
  --require "$private/rollback-mock-providers.cjs" \
  ./node_modules/next/dist/bin/next build
env -u MONGODB_URI -u NODE_OPTIONS \
  node --env-file="$private/rollback-smoke.env" \
  --require "$private/rollback-mock-providers.cjs" \
  ./node_modules/next/dist/bin/next start -H 127.0.0.1 -p 3100
```

In the private env file set `SITE_URL` and `NEXTAUTH_URL` to `http://127.0.0.1:3100`. Use a private test preload that intercepts both Zarinpal endpoints and fails closed on other external requests. Example for the documented synthetic purchase amount:

```javascript
const originalFetch = globalThis.fetch;
const loopback = "http://127.0.0.1:3100";
const gateway = "https://payment.zarinpal.com";
const authorities = ["A" + "1".repeat(35), "A" + "2".repeat(35)];
let nextAuthority = 0;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin === loopback) return originalFetch(input, init);
  if (url.origin !== gateway || init?.method !== "POST") throw new Error("External fetch blocked");
  const payload = JSON.parse(init.body);
  if (payload.amount !== 1_800_000) throw new Error("Unexpected synthetic checkout amount");
  if (url.pathname === "/pg/v4/payment/request.json" && nextAuthority < authorities.length) {
    return Response.json({ data: { code: 100, authority: authorities[nextAuthority++] } });
  }
  if (url.pathname === "/pg/v4/payment/verify.json" && payload.authority === authorities[0]) {
    return Response.json({ data: { code: 100, ref_id: 55555 } });
  }
  throw new Error("Unexpected gateway request");
};
```

1. Seed a synthetic buyer, a published digital product priced at 200,000 toman with stock 5, and a public fixed coupon for 20,000 toman with capacity for two uses. Use fresh fixtures without those synthetic authorities from prior smoke runs. Sign a short-lived NextAuth session using only the staging secret and the synthetic buyer's `id`, `mobile`, `username`, and `role`. Use the session cookie privately. This avoids sending an OTP.
2. Verify startup and `GET /auth/login` returns 200. With the synthetic session, post the product and coupon to `/api/payment-zarinpal/request`. Call `/api/payment-zarinpal/verify?Authority=<synthetic-authority>&Status=OK` locally and repeat it. Both calls should redirect to the same payment success URL, with one paid order, one coupon usage, and one stock decrement. Use a second checkout to exercise the `NOK` callback. It should leave those totals unchanged. Never follow the gateway StartPay URL.
3. Use a read-only account to compare both legacy and named unique indexes before and after. Confirm one coupon increment and no unexpected outbound calls. Check logs for automatic index errors. The verified base has an existing `TempPayment` schema index combining `sparse` with a partial filter. MongoDB rejects that declaration when its model initialization is explicitly awaited. The tested checkout and callbacks do not await it and passed with the correct partial index provisioned in the additive layout. Keep this baseline issue separate from the two-model patch. Treat any staging startup or checkout failure as a release blocker.
4. Stop the loopback app and retain only sanitized test evidence and the rollback commit SHA. Recheck the deployed PM2 SHA at the production release window. Do not activate a candidate whose automatic fallback would start the pre-guard build against the additive indexes.

## Post-deployment maintenance checklist

- [ ] Archive approved audit evidence in the private change record. Revoke the temporary DB identities, remove the private credential and manifest files through the owner's secrets process, and remove the detached audit worktree with `git worktree remove "$HOME/projects/kermanatari-payment-audit"` from the repository after confirming it contains no unarchived work.
- [ ] Identify obsolete failed Next.js builds. Check the active release symlink and PM2 working directory before removing old build artifacts. Preserve current and rollback builds.
- [ ] Review old release directories and associated predeploy backups. Retain the active version and all required rollback versions, including any release needed to handle outstanding payment callbacks.
- [ ] Review npm cache usage and oversized application, PM2, and scheduler logs. Apply the existing cache and log-retention policy after checking for ongoing investigations.
- [ ] Review Ubuntu security updates in a separate maintenance window, including reboot requirements.
- [ ] After retaining acceptance evidence, retire the isolated Atlas staging cluster through the approved staging cleanup process and revoke its temporary database users and allow-list entries.
- [ ] Re-enable automatic deployment only after production acceptance, with an approved rollback version and policy for outstanding callbacks.

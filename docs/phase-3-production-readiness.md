# Kerman Atari production readiness

## Release decision

**NO-GO for production activation pending approval, an infrastructure and MongoDB readiness check, and supervised merchant acceptance.** Audit base is origin/main at 7a4c7ca. The repository documents Ubuntu, a single PM2 web process under ramtin, Nginx in front of port 3000, and outbound polling of the validated vps-release ref. The live VPS, its Nginx rules, and its MongoDB contents require an approved inspection. The feature branch remains isolated from main and vps-release.

## Atlas rehearsal and rollback readiness

The VPS owner verified the running PM2 application checkout at `7a4c7cad89aff25b3a818cdb0fdc3b416e89ab20` on 2026-12-01. The rollback compatibility commit `abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54` has that exact parent. Its application changes disable automatic production index builds on `Order` and `CouponUsage`. It retains the production payment, wallet, email, and support behavior.

The owner completed the `atlas-m0` migration rehearsal from `ae5f816` on isolated Atlas Free with MongoDB 8.0 and synthetic data. All nine indexes were created and verified, both legacy non-unique indexes were preserved, and a repeated apply completed without new builds. Duplicate payment authorities, coupon usage, verified email keys, and Google subjects were rejected. Email challenge expiration passed. `additiveSupport.supported` was `true` and `maxWireVersion` was `25`. Production was unchanged.

The rollback build passed TypeScript, ESLint, a production Next.js build, and 34 targeted tests. ESLint reported the pre-existing `PaymentForm.tsx` exhaustive-deps warning. Local MongoDB 8.0.30 replica-set tests exercised production model initialization, coupon checkout, mocked payment verification, replay, and cancellation against both a legacy unique layout and the additive layout.

On 2026-12-01 the exact rollback build passed the application smoke against isolated Atlas M0 at `kermanatari-test.e8erozf.mongodb.net/staging` in the `KermanAtari-Staging` project. The Next.js application ran locally on loopback with a synthetic session. Login returned HTTP 200. Coupon checkout, successful callback replay, and cancellation passed with mocked providers. The synthetic rows showed one paid order, one coupon use, and one stock decrement. Catalog snapshots for the nine required indexes and both legacy indexes matched before and after the smoke. The test blocked index writes and external provider calls. No real payment, SMS, or email was sent. The migration rehearsal was not repeated.

A separate local MongoDB 8.0.30 probe reproduced `CannotCreateIndex` (code 67) for the legacy `TempPayment` declaration combining `sparse: true` and `partialFilterExpression`. MongoDB rejected the declaration and left the correctly provisioned partial unique index unchanged. The Atlas smoke observed and intercepted the same invalid auto-index attempt. The pre-provisioned partial unique index stayed intact, and checkout and callbacks passed. Preserve that valid index and review startup logs during any approved rollout.

On 2026-12-02 the owner verified the rollback artifact on the Ubuntu VPS at `~/projects/kermanatari-deploy/rollback-artifacts/abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54`. Node.js 24.21.0 installed 541 packages with `npm ci`. TypeScript and the production build passed with a 2,048 MB Node heap limit for the build. Next.js generated all 97 static pages. The owner verified `BUILD_ID`, the error page, the PM2 configuration and the Next.js runtime. The isolated localhost process on port 3100 returned HTTP 200 for login and a static asset and was stopped. Production homepage and login returned HTTP 200 and production PM2 processes stayed unchanged. The artifact used about 1.1 GB and about 7 GB of disk remained. Automatic deployment stayed disabled.

The owner reported that all **11 native Linux deployment tests** passed on the Ubuntu VPS. The verified rollback artifact SHA-256 was `2625411076a3106bd20287958b5b02719e79e59b7bef196de798e6348306b2f2` for rollback commit `abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54`. The artifact was not rebuilt or activated during this reconciliation review.

| Remaining gate | Evidence required before approval |
| --- | --- |
| Rollback artifact | VPS build, isolated startup, native Linux deployment tests and artifact fingerprint verification passed. Verify public build inputs, protected runtime binding and payment drain before separately authorizing a pinned release. Recheck the approved fingerprint during the final preflight. [Fallback verification](safe-vps-deployment.md#read-only-verifier-for-the-pinned-path) |
| Full ledger reconciliation | The read-only snapshot confirmed no discrepancies in retained evidence. Resolve or formally accept 17 missing opening checkpoints. The owner confirmed the five paid orders are recorded in Zarinpal. Read-only inspection identified four personal pending test charges spread across two accounts, with two charges per account. The owner confirmed both accounts belong to the same person and that no payment was made. Generate and verify the exact two-account manifest, independently match each paid order and each initiated request, and keep the four charges pending until independent negative merchant evidence and separate apply approval are complete. [Owner-charge reconciliation and gateway checklist](payment-readiness-migration.md#the-four-owner-test-charges) |
| Loyalty reversal | The owner approved all nine policies. Verify the approved implementation in the supervised release procedure and review historical cases separately when they lack original attribution. [Loyalty cancellation policy](loyalty-cancellation-policy.md) |
| Backup restore | Restore a current archive into an isolated database and compare wallet, order, reservation, and coupon totals. |
| Cleanup | Verify authenticated loopback scheduling, non-overlap, and safe logs on Ubuntu for payment cleanup and credit expiration. |
| Google linking | Verify the authorized origin, verified-email indexes, nonce handling, and optional SMTP sender on staging with mocked delivery. |
| Credentials and approval | Verify restricted read-only and index-build identities scoped to the intended collections and check Atlas storage headroom. Keep separate approvals for index apply, charge reconciliation, deployment, and acceptance payments. |
| Merchant acceptance | Complete supervised acceptance through the approved gateway account after separate authorization. Keep hybrid checkout disabled until its own acceptance gate passes. |

The latest loyalty verification used local MongoDB 8.0.30 replica sets and mocked providers. It covered order-specific cashback, exact XP and VIP recalculation, attributable referral and mission rewards, coupon validity, expiry, concurrent cancellation, callback replay, and atomic rollback. Legacy attribution and spent rewards stay in the administrator review queue. The earlier Atlas migration and rollback application rehearsals remain the release evidence for the validated fallback.

The pinned deployment tests exercise candidate success, fallback recovery, both releases unhealthy, invalid artifact and runtime inputs, interrupted state persistence, and legacy behavior. The owner completed the native Linux suite on the VPS. The pinned artifact and protected runtime must still pass the preflight against the approved production inputs.

[Atlas migration, rollback smoke, and VPS cleanup runbook](payment-readiness-migration.md)

## Findings

| Severity | Finding and disposition |
|---|---|
| Critical | No critical issue confirmed in local review. |
| High | Feature-off wallet checkout could commit a debit before stock or order finalization, and could replay an unpaid order as success. New full-wallet orders use the atomic checkout engine even with hybrid disabled. Old unpaid and standalone ledger records require read-only reconciliation before activation. |
| High | A typed external refund reference could mark a gateway refund complete. The admin endpoint now stores an unverified report, keeps the attempt and payment in refund review, and preserves an audit record. External settlement requires merchant evidence. |
| High | Admin gifts and adjustments created a fresh server key for every retry. The admin UI retains its request key, the server binds it to the actor and payload, and wallet and ledger writes share one transaction. Standalone credit and debit are disabled. |
| High | Cancellation could complete before the wallet refund and coupon release. Cancellation now serializes against reward issuance, restores evidenced tender, records the cashback recovery, and commits the applicable coupon and loyalty changes with the cancelled status. Historical orders with missing evidence and consumed or expired rewards require administrator review. |
| High | Unverified callback errors could fail gateway-only attempts and their TTL could erase late-payment evidence. Gateway-only verification now checks authoritative status and the exact stored rial amount, keeps exposed authorities, and serializes final settlement with inventory and the POS outbox. Verified late or expired cases remain available for manual reconciliation. Merchant real-payment verification remains a release gate. |
| Medium | Cleanup previously had no VPS scheduler or cross-request lease. The supplied systemd unit, loopback endpoint, and database lease serialize scheduler runs. Failures return a non-success status. |
| Medium | Legacy expiring buckets could lack source IDs. New expiring credits record the credit ledger ID. Historical underallocated buckets remain a data-review item. |
| Medium | Support submission lacked a same-origin check. Added an origin check alongside session ownership, order ownership and request deduplication. |
| Low | Google linking has a process-local action budget. The documented single PM2 web instance is the supported starting topology. Reassess distributed abuse protection before scaling web instances. |
| Low | External analytics and SMS delivery depend on provider behavior after transport ambiguity. Purchase exports reuse one transaction ID and in-app events use unique deduplication keys. |

## Environment checklist

Edit the existing private production env file only after approval. The repo's deploy script defaults to `/home/ramtin/projects/kerman_next14_downgrid/.env` and symlinks it into each release. A configured `PRODUCTION_ENV_FILE` takes precedence. Keep it owner-readable only. Set configuration using a protected editor or the host secret manager.

| Variable | Required value or action |
|---|---|
| `NEXTAUTH_URL` / `SITE_URL` | `https://kermanatari.ir` for the canonical production origin and merchant callback. Use the actual isolated staging origin in staging. |
| `NEXTAUTH_SECRET` | Keep the existing strong session secret. Rotate only as a separate controlled session-reset operation. |
| `MONGODB_URI` | Approved app-role URI to the correct replica-set database. Maintain separate audit, index migration, and backup roles. |
| `ZARINPAL_MERCHANT_ID` | Merchant UUID from the approved merchant account. Preserve old merchant availability through the payment reconciliation window. |
| `ZARINPAL_CHECKOUT_MIN_TOMAN` | Merchant-confirmed integer minimum in toman. The example `100` represents 1,000 rial. |
| `HYBRID_CHECKOUT_ENABLED` | `false` during initial rollout and rollback. Enable only after the acceptance gate. |
| `CRON_SECRET` | The same 64-hex credential stored in the root-only systemd credential file below. |
| `GOOGLE_EMAIL_CLIENT_ID` | Optional web client ID for this origin. Leave blank to keep linking disabled. |
| `EMAIL_VERIFICATION_SMTP_URL` | Optional authenticated TLS SMTP URL, such as `smtps://USER:PERCENT_ENCODED_PASSWORD@SMTP_HOST:465`. |
| `EMAIL_VERIFICATION_FROM` | Verified sender mailbox on the configured SMTP service. Enable the sender domain's SPF, DKIM and DMARC according to that service. |
| Existing application settings | Preserve current POS, printing, notification, SMS, upload, GA4 and Tel settings. Treat their existing secrets as separate credentials. |

### Google Cloud

In Google Auth Platform, complete Branding and Audience. Add the release test accounts while the OAuth app is in testing. Under Clients, create a separate **Web application** client per environment and register the exact HTTPS JavaScript origin. Local development may add `http://localhost` and the explicit localhost port. This app uses the JavaScript callback and needs the client ID. If the site applies CSP or a cross-origin opener policy, test the GIS button and popup against Google's documented requirements. Confirm Gmail or Workspace linking, independent SMTP code delivery for a third-party address, nonce replay rejection, and normal mobile OTP login with both integrations disabled. [Google Identity Services setup](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid) · [Google token verification](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token)

## MongoDB audit, backup and index ordering

1. On staging first, verify a replica set and take a provider point-in-time snapshot. A regular `mongodump` app-database archive requires a quiesced write window for cross-collection consistency. An archive dry run checks readability and is separate from a restore drill.
2. Run the following after authorization, using a separate env file with a database-specific read-only URI. The scripts print counts and index names. Resolve invalid balances, orphan charge attempts, legacy unpaid wallet orders, and refund-review items with wallet ledger and merchant evidence. Keep ambiguous data intact during review.

```bash
cd "$HOME/projects/kerman_next14_downgrid"
env -u MONGODB_URI node --env-file="$HOME/.config/kermanatari/mongo-audit.env" scripts/audit-payment-readiness.mjs
env -u MONGODB_URI node --env-file="$HOME/.config/kermanatari/mongo-audit.env" scripts/audit-email-identities.mjs
env -u MONGODB_URI node --env-file="$HOME/.config/kermanatari/mongo-audit.env" scripts/reconcile-wallet-charge-orphans.mjs
```

3. Compare the exact existing indexes with the Mongoose schemas. Required groups include unique wallet owner and ledger idempotency key, TempPayment authority and user/request partial key, Order authority/client key/tracking/invoice identifiers, CouponUsage order and active user slot, POS outbox idempotency, notification and support deduplication, HybridCheckout recovery and refund-reference indexes, Google identities, and the EmailLinkChallenge TTL. Preserve the existing WalletPaymentAttempt TTL for old recovery records. HybridCheckout and exposed payment attempts require retained evidence. Check for duplicate keys before creating unique indexes. Review any existing TempPayment index with incompatible options before replacing it in an approved maintenance window. Avoid blanket `syncIndexes` and historical amount backfills.
4. With a separately approved index-role URI, run the narrowly scoped Google index migration after duplicate review. Build other missing indexes using reviewed definitions from the release schemas. Re-run the read-only audits before enabling features.

```bash
env -u MONGODB_URI node --env-file="$HOME/.config/kermanatari/mongo-index.env" scripts/audit-email-identities.mjs --apply
```

5. Run a verified predeploy backup and practice restoring an encrypted copy into a separate sandbox. Ubuntu release script automatically takes a verified archive before activation. For the manual backup below, use the approved backup identity in the env file or an approved isolated copy. The script passes the URI to MongoDB tools in a temporary 0600 config file.

```bash
export NVM_DIR="$HOME/.nvm"
. "$NVM_DIR/nvm.sh"
nvm use 24
env -u MONGODB_URI bash scripts/backup-vps.sh predeploy
archive=$(find "$HOME/projects/kermanatari-deploy/backups/predeploy" -maxdepth 1 -name '*.archive.gz' -type f | sort | tail -1)
test -n "$archive"
sha256sum --check "$archive.sha256"
```

Restore the archive with `mongorestore --config=/secure/path/sandbox-tools.yml --archive="$archive" --gzip` only on the isolated restore host. Verify paid orders, wallet and ledger totals, reservations, and coupons against the snapshot. Keep an encrypted copy off-host.

## VPS commands after approval

The existing GitHub workflow publishes only a validated main SHA to `vps-release`. Execute the following as `ramtin` after approval to release a validated SHA through the existing architecture. Keep the automatic release gate disabled during the supervised rollout. Nginx must proxy the public application to `127.0.0.1:3000` and the origin app port must be unreachable from the internet. Confirm this with `ss -ltnp` and the host firewall. Inventory existing cron callers before adding the Nginx rules. Move any scheduled credit-expiry call to authenticated loopback before blocking public requests, and disable duplicate payment cleanup jobs once the new timer is verified. In the existing TLS server block, add exact-match locations to block public requests to the internal cron endpoints. Keep the public Zarinpal callback reachable.

```nginx
location = /api/payments/cleanup-pending { return 404; }
location = /api/loyalty/cron/expire-credits { return 404; }
```

```bash
sudo nginx -t
sudo systemctl reload nginx

cd "$HOME/projects/kerman_next14_downgrid"
GIT_SSH_COMMAND='ssh -o HostName=ssh.github.com -p 443 -o BatchMode=yes -o StrictHostKeyChecking=yes'   git fetch origin refs/heads/vps-release:refs/remotes/origin/vps-release
install -d -m 0700 "$HOME/projects/kermanatari-deploy/shared"
release_sha=$(git rev-parse 'refs/remotes/origin/vps-release^{commit}')
git show "$release_sha:scripts/deploy-vps.sh" > "$HOME/projects/kermanatari-deploy/shared/deploy-reviewed.sh"
bash "$HOME/projects/kermanatari-deploy/shared/deploy-reviewed.sh" "$release_sha" --pinned-fallback
readlink -e "$HOME/projects/kermanatari-deploy/current"
pm2 status
curl --fail --silent --output /dev/null https://kermanatari.ir/auth/login
```

The script validates the exact published candidate and main ancestry, checks the protected pinned approval, takes a verified backup, builds the candidate separately, and restarts only the web app. Run the commands above only in the approved maintenance window after the independent payment drain and read-only pin checks pass. [VPS release architecture and fallback verification](safe-vps-deployment.md#read-only-verifier-for-the-pinned-path)

### Install and verify the cleanup scheduler

Install the approved release files with a systemd version that supports `LoadCredential`. Keep the credential root-only. Provision a fresh secret once or retain the matching existing credential. The following Python command atomically updates the actual production env file from that credential without printing it. Run only after approval and with the correct private env path. Back up that file through the existing secrets process first.

```bash
release=$(readlink -e "$HOME/projects/kermanatari-deploy/current")
env_file=$(readlink -e "$HOME/projects/kerman_next14_downgrid/.env")
test -n "$release" && test -n "$env_file"
sudo install -d -m 0700 -o root -g root /etc/kermanatari
sudo sh -c 'umask 077; if [ ! -e /etc/kermanatari/payment-cleanup.token ]; then openssl rand -hex 32 > /etc/kermanatari/payment-cleanup.token; fi'
sudo python3 - "$env_file" /etc/kermanatari/payment-cleanup.token <<'PY'
import os, pathlib, re, sys, tempfile
path, key = map(pathlib.Path, sys.argv[1:])
token = key.read_text().strip()
if not re.fullmatch(r"[A-Fa-f0-9]{64}", token):
    raise SystemExit("Invalid cleanup credential")
owner = path.stat()
lines = [line for line in path.read_text().splitlines() if not re.match(r"^\s*(export\s+)?CRON_SECRET\s*=", line)]
lines.append("CRON_SECRET=" + token)
with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as temp:
    os.fchmod(temp.fileno(), 0o600)
    os.fchown(temp.fileno(), owner.st_uid, owner.st_gid)
    temp.write("\n".join(lines) + "\n")
    tmp = temp.name
os.replace(tmp, path)
PY
pm2 restart kermanatari --update-env
sudo install -d -m 0755 /usr/local/libexec
sudo install -m 0755 "$release/ops/systemd/kermanatari-payment-cleanup.sh" /usr/local/libexec/kermanatari-payment-cleanup
sudo install -m 0644 "$release/ops/systemd/kermanatari-payment-cleanup.service" /etc/systemd/system/
sudo install -m 0644 "$release/ops/systemd/kermanatari-payment-cleanup.timer" /etc/systemd/system/
sudo systemd-analyze verify /etc/systemd/system/kermanatari-payment-cleanup.service /etc/systemd/system/kermanatari-payment-cleanup.timer
sudo systemctl daemon-reload
curl --silent --output /dev/null --write-out '%{http_code}\n' -X POST http://127.0.0.1:3000/api/payments/cleanup-pending
sudo systemctl start kermanatari-payment-cleanup.service
sudo journalctl -u kermanatari-payment-cleanup.service -n 12 --no-pager
sudo systemctl enable --now kermanatari-payment-cleanup.timer
systemctl list-timers --all kermanatari-payment-cleanup.timer
```

The unauthenticated loopback probe should return 401. A successful authenticated run logs only HTTP 200. HTTP 409 indicates the database lease is held. Systemd serializes the unit, the local flock serializes invocation, and MongoDB holds the lease if the HTTP client times out while the server is still working. A crashed worker's lease expires in ten minutes. Use one scheduler and keep any overlapping legacy job disabled. Preserve the separate daily credit-expiry job if one already exists and keep its endpoint restricted to authorized loopback requests. [systemd credential documentation](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html)

## Acceptance and rollback

Begin with hybrid disabled. Verify mobile OTP and support, full-wallet checkout through the feature-off path, gateway checkout, callback domain, receipt totals, cancellation, and cleanup health. After separate payment approval, use an authorized test customer and low permitted transaction amounts. Record only merchant references, amounts, and order IDs in the reconciliation sheet.

1. Top up the wallet. Verify the ledger credits once, the reference survives callback replay, and the purchase reports and loyalty totals are unaffected.
2. Purchase one digital item through the gateway. Check the exact rial amount, order, invoice and analytics transaction ID. Use an eligible physical item to check shipping and coupon totals.
3. Use full wallet coverage and cancel the settled order. Compare inventory, tender totals, actual wallet refund, original credit expiry, cashback offset and ledger reference.
4. In approved staging or controlled production activation, enable hybrid for the supervised window. Exercise a partial split, an adjusted-minimum split, gateway cancellation, and a late callback. Verify the provider directly before any external refund operation. Record the receipt in the review queue, then independently reconcile it. A reported reference stays pending in the application.
5. Compare merchant, wallet ledger, orders, stock and POS totals. Confirm one purchase analytics ID, one paid notification event per recipient, and no retries that create a second financial effect.

Rollback starts by keeping `HYBRID_CHECKOUT_ENABLED=false` and stopping new payment initiation. Keep the current callback and cleanup version running while any attempt can settle or require review. After that drain, verify the pinned path, release health and deployment state, and take a fresh backup. Use the separately approved fallback procedure. Keep MongoDB fields and indexes additive. A data restore requires a separate recovery decision and reconciliation of payments received after the backup.

## Local audit verification

- TypeScript, ESLint and the Next.js production build passed.
- The Windows regression run passed 351 tests, with all opt-in local MongoDB integration groups enabled. A focused run of 73 payment, profile, admin access and shipping tests also passed. The product-profit fixture now waits for tag collection initialization before its aggregate queries.
- Chromium browser checks on the production build passed at 320px and 1440px with hybrid enabled and disabled. They covered support receipt, optional Google configuration, full-wallet checkout, and an explicitly confirmed mixed split against a mocked gateway. Paid orders had an invoice and a tender sum equal to the final total.
- The cleanup shell script passed `bash -n`. Native Linux deployment test evidence is recorded above. The real systemd timer, deployed Nginx rules, production MongoDB readiness and merchant acceptance remain release gates.

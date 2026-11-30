# Wallet charge and recovery

Set ZARINPAL_MERCHANT_ID to the merchant UUID and SITE_URL to the HTTPS origin registered with that merchant. The callback is /api/payment-zarinpal/verify. Local development accepts a loopback HTTP origin for mocked gateway tests. Wallet amounts are stored in toman. Both the Zarinpal request and verification use the same persisted rial amount.

The wallet ledger records a pending charge before the gateway call. An expiring lease permits one request at a time for the customer and client request ID. TempPayment still requires a gateway authority and enforces its uniqueness. A MongoDB replica-set transaction saves the authority in the ledger and TempPayment together. The route returns StartPay only after that transaction commits. A retry after an ambiguous request may receive a new authority if the first authority was never persisted or returned to the customer.

Zarinpal verification code 100 or 101 permits settlement. A separate replica-set transaction marks the charge complete and credits the wallet exactly once. A cancelled or initially unsuccessful payment can still settle if Zarinpal subsequently confirms it. Completed wallet payment records are retained for repeated callbacks and authority binding. Keep the original merchant configuration available while charges initiated with it can still settle.

## Read-only orphan review

Set MONGODB_URI to an isolated test database and run **node scripts/reconcile-wallet-charge-orphans.mjs**. It counts pending charges older than 24 hours without a matching TempPayment and reports legacy charges without an authority, newer unfulfilled initiations, and records with an authority that require gateway review. It performs no writes. An authority-bearing orphan requires independent gateway and ledger review before remediation. Never infer payment or credit a wallet from the dry-run report alone.

import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { MongoClient } from "mongodb";
import { chargeLedgerEvidence, ownerChargeAmountToman, ownerChargeEvidenceHash, validateChargeScope } from "./reconcile-owner-wallet-test-charges.mjs";

const credits = new Set(["charge", "refund", "cashback", "gift", "referral_reward", "spin_reward", "mission_reward"]);
const debits = new Set(["payment", "expire", "reward_reversal"]);
const live = new Set(["reserved", "awaiting_gateway"]);
const money = (value) => Number.isSafeInteger(value) && value >= 0;
const date = (value) => value instanceof Date && Number.isFinite(value.getTime());
const id = (value) => value?._bsontype === "ObjectId" ? value.toHexString() : undefined;
const same = (left, right) => Boolean(id(left)) && id(left) === id(right);
const keyPresent = (value) => typeof value === "string" && value.trim().length > 0;
const sum = (rows, field) => rows.reduce((total, row) => total + (money(row?.[field]) ? BigInt(row[field]) : 0n), 0n);
const tally = () => ({ count: 0, amountToman: 0n });
const add = (counter, amount) => { counter.count++; counter.amountToman += money(amount) ? BigInt(amount) : 0n; };

function groupBy(rows, keyOf) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    if (key == null) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
}

function summarizeKeys(rows, keyOf, amountField) {
  const result = { missing: tally(), duplicateGroups: 0, rowsInDuplicates: tally() };
  for (const row of rows) if (!keyOf(row)) add(result.missing, row[amountField]);
  for (const members of groupBy(rows, keyOf).values()) {
    if (members.length < 2) continue;
    result.duplicateGroups++;
    for (const row of members) add(result.rowsInDuplicates, row[amountField]);
  }
  return result;
}

function validLog(log, row, signedDelta) {
  return same(log.wallet, row.wallet) && same(log.user, row.user) && date(log.createdAt)
    && money(log.balanceBefore) && money(log.balanceAfter)
    && money(log.amount) && log.amount === Math.abs(signedDelta)
    && log.balanceAfter - log.balanceBefore === signedDelta;
}

function auditWallets(wallets, transactions, logs) {
  const report = {
    current: { wallets: wallets.length, recordedToman: 0n, invalidBalances: 0, negativeBalanceAbsoluteToman: 0n },
    opening: { anchoredWallets: 0, checkpointToman: 0n, unknownWallets: 0, unknownCurrentToman: 0n },
    completed: { credits: tally(), debits: tally(), directionOrAmountUnknown: tally(), byType: {} },
    logs: { linkedBalanceEvents: 0, missing: tally(), inconsistent: tally(), unlinkedBalanceEvents: tally(),
      checkpointDiscontinuities: 0, checkpointDifferenceAbsoluteToman: 0n },
    incomplete: { wallets: 0, currentToman: 0n, legacyStandaloneWallets: 0 },
    unexplained: { wallets: 0, signedDifferenceToman: 0n, absoluteDifferenceToman: 0n },
    reconciledWallets: 0, mismatchedLedgerOwnerOrWallet: tally(), unclassifiedLedger: tally(),
  };
  const walletById = new Map(wallets.map((row) => [id(row._id), row]));
  const ledgerById = new Map(transactions.map((row) => [id(row._id), row]));
  const changingLogs = logs.filter((log) => log.success === true
    && (log.balanceBefore != null || log.balanceAfter != null || log.transaction != null));
  const logGroups = groupBy(changingLogs, (row) => id(row.transaction));
  const movements = new Map();
  const uncertain = new Set();
  for (const log of changingLogs) {
    const row = ledgerById.get(id(log.transaction));
    if (!row || !same(log.wallet, row.wallet) || !same(log.user, row.user)) {
      add(report.logs.unlinkedBalanceEvents, log.amount);
      uncertain.add(id(log.wallet));
      if (row) uncertain.add(id(row.wallet));
    }
  }

  function movement(row, matchingLogs, delta, expectedAfter = row.balanceAfter, time = row.createdAt) {
    const walletId = id(row.wallet);
    const [log] = matchingLogs;
    let checkpoint;
    if (!log) {
      add(report.logs.missing, Number.isSafeInteger(delta) ? Math.abs(delta) : undefined);
    } else if (matchingLogs.length !== 1 || !validLog(log, row, delta)
      || (expectedAfter != null && log.balanceAfter !== expectedAfter)) {
      add(report.logs.inconsistent, row.amount);
      uncertain.add(walletId);
    } else {
      report.logs.linkedBalanceEvents++;
      checkpoint = log;
    }
    if (!Number.isSafeInteger(delta) || (!checkpoint && !date(time))) {
      uncertain.add(walletId);
      return;
    }
    if (!movements.has(walletId)) movements.set(walletId, []);
    movements.get(walletId).push({
      at: (checkpoint?.createdAt ?? time).getTime(), delta, checkpoint,
      after: checkpoint?.balanceAfter ?? expectedAfter,
    });
  }

  for (const row of transactions) {
    const walletId = id(row.wallet);
    const related = logGroups.get(id(row._id)) ?? [];
    if (!same(walletById.get(walletId)?.user, row.user)) {
      add(report.mismatchedLedgerOwnerOrWallet, row.amount);
      uncertain.add(walletId);
    }
    const reservation = row.type === "payment" && Boolean(id(row.reservationId));
    if (row.status === "completed") {
      const direction = credits.has(row.type) ? 1 : debits.has(row.type) ? -1
        : row.type === "admin_adjust" && related.length === 1
          ? Math.sign(related[0].balanceAfter - related[0].balanceBefore) : 0;
      const delta = money(row.amount) && direction ? direction * row.amount : NaN;
      if (!Number.isSafeInteger(delta) || (row.type === "admin_adjust" && !validLog(related[0], row, delta))) {
        add(report.completed.directionOrAmountUnknown, row.amount);
        uncertain.add(walletId);
        continue;
      }
      add(direction > 0 ? report.completed.credits : report.completed.debits, row.amount);
      report.completed.byType[row.type] ??= { credits: tally(), debits: tally() };
      add(direction > 0 ? report.completed.byType[row.type].credits : report.completed.byType[row.type].debits, row.amount);
      movement(row, related, delta, row.balanceAfter, row.type === "charge" ? row.updatedAt : row.createdAt);
    } else if (reservation && (row.status === "pending" || row.status === "cancelled")) {
      const reserve = related.filter((log) => log.action === "reserve_checkout");
      const release = related.filter((log) => log.action === "release_checkout");
      if (related.length !== reserve.length + release.length || (row.status === "pending" && release.length)) {
        uncertain.add(walletId);
        add(report.unclassifiedLedger, row.amount);
      }
      movement(row, reserve, money(row.amount) ? -row.amount : NaN,
        row.status === "pending" ? row.balanceAfter : null);
      if (row.status === "cancelled") {
        const restored = release[0]?.amount;
        if (release.length !== 1 || !money(restored) || !money(row.amount) || restored > row.amount) uncertain.add(walletId);
        movement(row, release, money(restored) ? restored : NaN);
      }
    } else if (related.length || !["pending", "failed", "cancelled"].includes(row.status)) {
      add(report.unclassifiedLedger, row.amount);
      uncertain.add(walletId);
    }
  }

  const ledgerKeys = groupBy(transactions, (row) => keyPresent(row.idempotencyKey) ? row.idempotencyKey : undefined);
  for (const rows of ledgerKeys.values()) if (rows.length > 1) for (const row of rows) uncertain.add(id(row.wallet));
  for (const row of transactions) {
    if (!keyPresent(row.idempotencyKey) && (row.status === "completed" || row.reservationId)) uncertain.add(id(row.wallet));
  }
  for (const wallet of wallets) {
    const walletId = id(wallet._id);
    if (money(wallet.balance)) report.current.recordedToman += BigInt(wallet.balance);
    else {
      report.current.invalidBalances++;
      if (Number.isSafeInteger(wallet.balance) && wallet.balance < 0) report.current.negativeBalanceAbsoluteToman -= BigInt(wallet.balance);
    }
    if (Array.isArray(wallet.appliedCreditKeys) && wallet.appliedCreditKeys.length) {
      report.incomplete.legacyStandaloneWallets++;
      if (!wallet.appliedCreditKeys.every((key) => ledgerKeys.get(key)?.some((row) =>
        same(row.wallet, wallet._id) && row.status === "completed"))) uncertain.add(walletId);
    }
    const ordered = (movements.get(walletId) ?? []).sort((a, b) => a.at - b.at);
    const first = ordered[0];
    const opening = first?.checkpoint && same(first.checkpoint.user, wallet.user) && ordered[1]?.at !== first.at
      ? first.checkpoint.balanceBefore : null;
    if (opening == null || !money(opening)) {
      report.opening.unknownWallets++;
      if (money(wallet.balance)) report.opening.unknownCurrentToman += BigInt(wallet.balance);
    } else {
      report.opening.anchoredWallets++;
      report.opening.checkpointToman += BigInt(opening);
    }
    if (opening == null || !money(wallet.balance) || uncertain.has(walletId)) {
      report.incomplete.wallets++;
      if (money(wallet.balance)) report.incomplete.currentToman += BigInt(wallet.balance);
      continue;
    }
    let expected = BigInt(opening);
    let checkpointMismatch = false;
    for (let i = 0; i < ordered.length; i++) {
      const event = ordered[i];
      expected += BigInt(event.delta);
      // Same-millisecond events can have an ambiguous order. Compare only
      // individually ordered checkpoints and always reconcile the final sum.
      if (money(event.after) && ordered[i - 1]?.at !== event.at && ordered[i + 1]?.at !== event.at
        && expected !== BigInt(event.after)) {
        const difference = expected - BigInt(event.after);
        report.logs.checkpointDiscontinuities++;
        report.logs.checkpointDifferenceAbsoluteToman += difference < 0n ? -difference : difference;
        checkpointMismatch = true;
      }
    }
    const difference = BigInt(wallet.balance) - expected;
    if (difference) {
      report.unexplained.wallets++;
      report.unexplained.signedDifferenceToman += difference;
      report.unexplained.absoluteDifferenceToman += difference < 0n ? -difference : difference;
    } else if (!checkpointMismatch) report.reconciledWallets++;
  }
  return report;
}

function auditOrders(orders, transactions, attempts, payments) {
  const report = {
    paid: tally(), pendingRefund: tally(), unpaidWallet: tally(), invalidFinalPrice: 0,
    priceComponentsUnverified: tally(), priceComponentsMismatch: tally(),
    recordedTender: { orders: tally(), walletToman: 0n, gatewayToman: 0n, mismatched: tally() },
    historicalTender: { matchingWalletEvidence: tally(), matchingGatewayEvidence: tally(), unverified: tally() },
    walletDebitMismatch: tally(), gatewayEvidenceMismatch: tally(), orphanOrderDebits: tally(),
    cancelledPaid: tally(), cancelledRefundUnverified: tally(), refundLedgerMismatch: tally(),
    refundAllocationUnverified: tally(), refundAllocationMismatch: tally(),
    walletRefundsRecorded: tally(), walletRefundsCredited: tally(), orphanRefunds: tally(),
    cashbackIssued: tally(), cashbackRecovered: tally(), cashbackEvidenceMissing: tally(),
  };
  const byOrder = groupBy(transactions.filter((row) => row.status === "completed" && row.ref?.kind === "Order"),
    (row) => id(row.ref.item));
  const byAttempt = new Map(attempts.map((row) => [id(row._id), row]));
  const byAuthority = groupBy(payments, (row) => keyPresent(row.authority) ? row.authority : undefined);
  const orderById = new Map(orders.map((order) => [id(order._id), order]));
  const hasOwnedOrder = (row) => row.ref?.kind === "Order"
    && same(orderById.get(id(row.ref.item))?.user, row.user);
  for (const row of transactions) {
    if (row.status !== "completed") continue;
    if (row.type === "refund") {
      add(report.walletRefundsCredited, row.amount);
      if (!hasOwnedOrder(row)) add(report.orphanRefunds, row.amount);
    }
    if (row.type === "payment" && !hasOwnedOrder(row)) {
      add(report.orphanOrderDebits, row.amount);
    }
    if (row.type === "cashback") {
      add(report.cashbackIssued, row.amount);
      if (!hasOwnedOrder(row)) add(report.cashbackEvidenceMissing, row.amount);
    }
  }
  for (const order of orders) {
    if (!money(order.finalPrice)) report.invalidFinalPrice++;
    if (order.paymentGateway === "wallet" && order.paymentStatus === "unpaid") add(report.unpaidWallet, order.finalPrice);
    if (order.paymentStatus !== "paid" && order.paymentStatus !== "pending_refund") continue;
    add(order.paymentStatus === "paid" ? report.paid : report.pendingRefund, order.finalPrice);
    if (![order.totalPrice, order.couponDiscount, order.shippingCost, order.finalPrice].every(money)) {
      add(report.priceComponentsUnverified, order.finalPrice);
    } else if (BigInt(order.totalPrice) - BigInt(order.couponDiscount) + BigInt(order.shippingCost) !== BigInt(order.finalPrice)) {
      add(report.priceComponentsMismatch, order.finalPrice);
    }
    const links = byOrder.get(id(order._id)) ?? [];
    const paidFromWallet = links.filter((row) => row.type === "payment");
    const attempt = byAttempt.get(id(order.walletReservationId));
    const gatewayRows = (byAuthority.get(order.paymentAuthority) ?? []).filter((row) =>
      ["completed", "paid_pending"].includes(row.status) && (row.purpose == null || ["order", "hybrid_checkout"].includes(row.purpose)));
    const recorded = order.walletPaidAmount !== undefined || order.gatewayPaidAmount !== undefined || order.paymentGateway === "mixed";
    const both = money(order.walletPaidAmount) && money(order.gatewayPaidAmount) && money(order.finalPrice);
    const tenderType = order.walletPaidAmount > 0
      ? (order.gatewayPaidAmount > 0 ? "mixed" : "wallet")
      : (order.gatewayPaidAmount > 0 ? "zarinpal" : null);
    const tenderMatches = both && (order.paymentGateway ?? null) === tenderType
      && BigInt(order.walletPaidAmount) + BigInt(order.gatewayPaidAmount) === BigInt(order.finalPrice);
    const walletEvidence = (amount) => amount === 0 ? paidFromWallet.length === 0
      : money(amount) && paidFromWallet.length === 1 && same(paidFromWallet[0].user, order.user)
        && paidFromWallet[0].amount === amount
        && (!order.walletReservationId || same(paidFromWallet[0].reservationId, order.walletReservationId));
    const gatewayEvidence = (amount) => money(amount) && gatewayRows.length === 1
      && same(gatewayRows[0].userId, order.user) && money(gatewayRows[0].gatewayAmount)
      && BigInt(gatewayRows[0].gatewayAmount) === BigInt(amount) * 10n;
    if (recorded) {
      add(report.recordedTender.orders, order.finalPrice);
      if (money(order.walletPaidAmount)) report.recordedTender.walletToman += BigInt(order.walletPaidAmount);
      if (money(order.gatewayPaidAmount)) report.recordedTender.gatewayToman += BigInt(order.gatewayPaidAmount);
      if (!tenderMatches) add(report.recordedTender.mismatched, order.finalPrice);
      if (!walletEvidence(order.walletPaidAmount)) add(report.walletDebitMismatch, order.finalPrice);
      if (order.walletReservationId && (!attempt || attempt.status !== "completed" || !same(attempt.user, order.user)
        || attempt.walletAmount !== order.walletPaidAmount || attempt.gatewayAmount !== order.gatewayPaidAmount
        || (order.gatewayPaidAmount > 0 && (!date(attempt.gatewayVerifiedAt)
          || !keyPresent(order.paymentAuthority) || attempt.authority !== order.paymentAuthority
          || !gatewayEvidence(order.gatewayPaidAmount))))) add(report.gatewayEvidenceMismatch, order.finalPrice);
      else if (!order.walletReservationId && order.gatewayPaidAmount > 0 && !gatewayEvidence(order.gatewayPaidAmount)) {
        add(report.gatewayEvidenceMismatch, order.finalPrice);
      }
    } else {
      const historical = order.paymentGateway === "wallet" && order.finalPrice > 0 && walletEvidence(order.finalPrice)
        ? report.historicalTender.matchingWalletEvidence
        : order.paymentGateway === "zarinpal" && !paidFromWallet.length && gatewayEvidence(order.finalPrice)
          ? report.historicalTender.matchingGatewayEvidence : report.historicalTender.unverified;
      add(historical, order.finalPrice);
    }

    if (order.status !== "cancelled") continue;
    add(report.cancelledPaid, order.finalPrice);
    const refunds = links.filter((row) => row.type === "refund");
    if (!money(order.walletRefundedAmount) || !date(order.walletRefundedAt)
      || (Array.isArray(order.loyaltyReversal?.items) && order.loyaltyReversal.items.some((item) => item?.kind === "refund_source"))) {
      add(report.cancelledRefundUnverified, order.finalPrice);
      continue;
    }
    add(report.walletRefundsRecorded, order.walletRefundedAmount);
    if (money(order.cashbackRecoveredAmount)) add(report.cashbackRecovered, order.cashbackRecoveredAmount);
    const validRefund = order.walletRefundedAmount === 0 ? refunds.length === 0
      : refunds.length === 1 && same(refunds[0].user, order.user) && refunds[0].amount === order.walletRefundedAmount;
    if (!validRefund) add(report.refundLedgerMismatch, order.walletRefundedAmount);
    const awards = links.filter((row) => row.type === "cashback" && same(row.user, order.user));
    const buckets = attempt?.credits ?? paidFromWallet[0]?.meta?.creditSources;
    // Old releases did not retain the original sources. A missing allocation
    // cannot demonstrate that the order used permanent funds.
    if (!money(order.finalPrice) || !money(order.cashbackRecoveredAmount) || awards.length > 1
      || awards.some((row) => !money(row.amount))
      || (buckets == null ? !(recorded && order.walletPaidAmount === 0) : !Array.isArray(buckets))
      || (Array.isArray(buckets) && buckets.some((bucket) => !money(bucket?.amount) || !date(bucket.expiresAt)))) {
      add(report.refundAllocationUnverified, order.walletRefundedAmount);
      continue;
    }
    const expired = sum((buckets ?? []).filter((bucket) => bucket.expiresAt <= order.walletRefundedAt), "amount");
    const recoverable = BigInt(order.finalPrice) - expired;
    const award = BigInt(awards[0]?.amount ?? 0);
    const maxOffset = recoverable < award ? recoverable : award;
    const offset = BigInt(order.cashbackRecoveredAmount);
    if (recoverable < 0n || offset > maxOffset
      || (!date(order.loyaltyReversal?.reversedAt) && offset !== maxOffset)
      || recoverable - offset !== BigInt(order.walletRefundedAmount)) {
      add(report.refundAllocationMismatch, order.walletRefundedAmount);
    }
  }
  return report;
}

function auditReservations(wallets, transactions, attempts, legacyAttempts, now) {
  const report = {
    active: tally(), expiredStillHeld: tally(), invalidExpiry: tally(), expectedHeldToman: 0n,
    pendingLedgerHolds: tally(), missingOrMismatchedDebit: tally(), orphanLedgerHolds: tally(),
    releaseLedgerMismatch: tally(), externalRefundReview: tally(), externalReferenceUnverified: tally(),
    legacyProcessingWithoutAmount: 0,
  };
  const walletById = new Map(wallets.map((wallet) => [id(wallet._id), wallet]));
  const byReservation = groupBy(transactions.filter((row) => row.type === "payment"), (row) => id(row.reservationId));
  const activeIds = new Set(attempts.filter((attempt) => live.has(attempt.status)).map((attempt) => id(attempt._id)));
  for (const row of transactions) {
    if (row.type !== "payment" || row.status !== "pending") continue;
    add(report.pendingLedgerHolds, row.amount);
    if (!activeIds.has(id(row.reservationId))) add(report.orphanLedgerHolds, row.amount);
  }
  for (const attempt of attempts) {
    const linked = byReservation.get(id(attempt._id)) ?? [];
    if (["refund_required", "refunded"].includes(attempt.status)) {
      add(report.externalRefundReview, attempt.gatewayAmount);
      if (keyPresent(attempt.refundReference)) add(report.externalReferenceUnverified, attempt.gatewayAmount);
    }
    if (live.has(attempt.status)) {
      add(report.active, attempt.walletAmount);
      if (!date(attempt.expiresAt)) add(report.invalidExpiry, attempt.walletAmount);
      else if (attempt.expiresAt <= now) add(report.expiredStillHeld, attempt.walletAmount);
      if (!money(attempt.walletAmount) || (attempt.walletAmount > 0 && (
        !same(walletById.get(id(attempt.wallet))?.user, attempt.user) || linked.length !== 1
        || linked[0].status !== "pending" || !same(linked[0].wallet, attempt.wallet)
        || !same(linked[0].user, attempt.user) || linked[0].amount !== attempt.walletAmount))
        || (attempt.walletAmount === 0 && linked.length)) add(report.missingOrMismatchedDebit, attempt.walletAmount);
      else report.expectedHeldToman += BigInt(attempt.walletAmount);
    } else if (["released", "refund_required", "refunded"].includes(attempt.status) && attempt.walletAmount > 0
      && (linked.length !== 1 || linked[0].status !== "cancelled" || linked[0].amount !== attempt.walletAmount
        || !same(linked[0].wallet, attempt.wallet) || !same(linked[0].user, attempt.user))) {
      add(report.releaseLedgerMismatch, attempt.walletAmount);
    }
  }
  report.legacyProcessingWithoutAmount = legacyAttempts.filter((attempt) => attempt.status === "processing").length;
  return report;
}

function auditCreditSources(wallets, transactions, logs, attempts, now) {
  const result = {
    walletBuckets: tally(), expiredStillInWallet: tally(), inActiveHolds: tally(), historicalAllocations: tally(),
    missingSource: tally(), incompatibleSource: tally(), sourceExpiryUnverified: tally(), invalidBucket: tally(),
    walletBucketsAboveBalance: 0,
    sourceOverallocated: { count: 0, excessToman: 0n },
  };
  const ledger = new Map(transactions.map((row) => [id(row._id), row]));
  const logsByTransaction = groupBy(logs.filter((log) => log.success === true), (log) => id(log.transaction));
  const inCirculation = new Map();
  function check(bucket, scope, counter, outstanding) {
    if (!money(bucket?.amount) || !date(bucket.expiresAt)) {
      add(result.invalidBucket, bucket?.amount);
      return;
    }
    add(counter, bucket.amount);
    const sourceId = id(bucket.sourceTx);
    const source = ledger.get(sourceId);
    if (!source) {
      add(result.missingSource, bucket.amount);
      return;
    }
    const wallet = scope.wallet ?? scope._id;
    const adjustmentLogs = source.type === "admin_adjust" ? logsByTransaction.get(sourceId) ?? [] : [];
    if (!same(source.wallet, wallet) || !same(source.user, scope.user) || source.status !== "completed"
      || (!credits.has(source.type) && (adjustmentLogs.length !== 1 || !validLog(adjustmentLogs[0], source, source.amount)))
      || !money(source.amount)
      || bucket.amount > source.amount || (source.expiresAt != null
      && (!date(source.expiresAt) || source.expiresAt.getTime() !== bucket.expiresAt.getTime()))) {
      add(result.incompatibleSource, bucket.amount);
      return;
    }
    if (source.expiresAt == null) add(result.sourceExpiryUnverified, bucket.amount);
    if (outstanding) inCirculation.set(sourceId, (inCirculation.get(sourceId) ?? 0n) + BigInt(bucket.amount));
  }
  for (const wallet of wallets) {
    const buckets = wallet.expiringCredits;
    if (buckets != null && !Array.isArray(buckets)) { add(result.invalidBucket); continue; }
    if (money(wallet.balance) && sum(buckets ?? [], "amount") > BigInt(wallet.balance)) result.walletBucketsAboveBalance++;
    for (const bucket of buckets ?? []) {
      check(bucket, wallet, result.walletBuckets, true);
      if (date(bucket?.expiresAt) && bucket.expiresAt <= now) add(result.expiredStillInWallet, bucket.amount);
    }
  }
  for (const attempt of attempts) {
    if (attempt.credits != null && !Array.isArray(attempt.credits)) { add(result.invalidBucket); continue; }
    for (const bucket of attempt.credits ?? []) {
      check(bucket, attempt, live.has(attempt.status) ? result.inActiveHolds : result.historicalAllocations, live.has(attempt.status));
    }
  }
  for (const row of transactions) {
    const buckets = row.meta?.creditSources;
    if (buckets != null && !Array.isArray(buckets)) { add(result.invalidBucket); continue; }
    for (const bucket of buckets ?? []) check(bucket, row, result.historicalAllocations, false);
  }
  for (const [source, used] of inCirculation) {
    const excess = used - BigInt(ledger.get(source).amount);
    if (excess > 0n) {
      result.sourceOverallocated.count++;
      result.sourceOverallocated.excessToman += excess;
    }
  }
  return result;
}

function auditCharges(transactions, wallets, payments, logs, manifest, now) {
  const report = {
    ownerReported: { count: 4, amountToman: "400000" },
    scope: manifest ? "exact_manifest" : "amount_and_status_candidates_only",
    agedPendingWithoutGatewayEvidence: tally(), manifestMatches: tally(), manifestMissingOrWrongOwner: 0,
    manifestOtherStatusOrGatewayEvidence: tally(), manifestAlreadyMarked: tally(), merchantSettlementVerified: false,
  };
  const walletById = new Map(wallets.map((row) => [id(row._id), row]));
  const linked = new Set(payments.map((row) => id(row.walletTransaction)).filter(Boolean));
  const paymentKeys = groupBy(payments, (row) => id(row.userId) && typeof row.idempotencyKey === "string" && row.idempotencyKey
    ? JSON.stringify([id(row.userId), row.idempotencyKey]) : undefined);
  const settledLogs = new Set(logs.filter((row) => row.success === true && (row.action === "credit_charge"
    || (typeof row.balanceBefore === "number" && typeof row.balanceAfter === "number" && row.balanceBefore !== row.balanceAfter)))
    .map((row) => id(row.transaction)).filter(Boolean));
  const wanted = new Map(manifest?.charges.map((row) => [row.transactionId, row]));
  const candidates = transactions.filter((row) => row.type === "charge" && row.amount === ownerChargeAmountToman);
  const noEvidence = (row) => !Object.values(chargeLedgerEvidence(row, now)).some(Boolean)
    && !linked.has(id(row._id)) && !settledLogs.has(id(row._id))
    && !paymentKeys.has(JSON.stringify([id(row.user), row.idempotencyKey]));
  const pending = (row) => row.status === "pending" && noEvidence(row) && date(row.updatedAt)
    && row.meta?.ownerTestChargeReconciliation == null && now.getTime() - row.updatedAt.getTime() >= 86_400_000;
  for (const row of candidates) {
    if (pending(row)) add(report.agedPendingWithoutGatewayEvidence, row.amount);
    const entry = wanted.get(id(row._id));
    if (!entry || id(row.user) !== entry.ownerId || id(row.wallet) !== entry.walletId
      || id(walletById.get(entry.walletId)?.user) !== entry.ownerId) continue;
    wanted.delete(id(row._id));
    const createdMatches = date(row.createdAt) && row.createdAt.toISOString() === entry.expectedCreatedAt;
    const marker = row.meta?.ownerTestChargeReconciliation;
    if (createdMatches && pending(row) && row.updatedAt.toISOString() === entry.expectedUpdatedAt) {
      add(report.manifestMatches, row.amount);
    } else if (createdMatches && row.status === "failed" && noEvidence(row)
      && marker?.reason === "owner_test_no_gateway_payment" && marker.evidenceHash === ownerChargeEvidenceHash(entry)) {
      add(report.manifestAlreadyMarked, row.amount);
    } else add(report.manifestOtherStatusOrGatewayEvidence, row.amount);
  }
  report.manifestMissingOrWrongOwner = wanted.size;
  return report;
}

function auditGatewayPayments(payments) {
  const report = { initiated: tally(), paidPending: tally(), refundRequired: tally(), invalidRialAmount: 0 };
  const rows = new Map([["initiated", report.initiated], ["paid_pending", report.paidPending], ["refund_required", report.refundRequired]]);
  for (const row of payments) {
    const wholeToman = money(row.gatewayAmount) && row.gatewayAmount % 10 === 0;
    if (!wholeToman) report.invalidRialAmount++;
    const counter = rows.get(row.status);
    if (counter) add(counter, wholeToman ? row.gatewayAmount / 10 : undefined);
  }
  return report;
}

// Keep projections restricted to fields used for reconciliation. The output
// contains fixed labels, counts and amounts, never values used to join rows.
const projections = {
  wallets: { user: 1, balance: 1, expiringCredits: 1, appliedCreditKeys: 1 },
  wallettransactions: { wallet: 1, user: 1, type: 1, status: 1, amount: 1, balanceAfter: 1, idempotencyKey: 1,
    ref: 1, reservationId: 1, expiresAt: 1, gateway: 1, chargeInitiation: 1,
    "meta.creditSources": 1, "meta.ownerTestChargeReconciliation": 1, createdAt: 1, updatedAt: 1 },
  walletlogs: { wallet: 1, user: 1, action: 1, success: 1, amount: 1, balanceBefore: 1, balanceAfter: 1, transaction: 1, createdAt: 1 },
  orders: { user: 1, status: 1, paymentStatus: 1, paymentGateway: 1, totalPrice: 1, couponDiscount: 1, shippingCost: 1,
    finalPrice: 1, walletPaidAmount: 1, gatewayPaidAmount: 1,
    walletReservationId: 1, paymentAuthority: 1, clientRequestKey: 1, walletRefundedAmount: 1, walletRefundedAt: 1, cashbackRecoveredAmount: 1,
    "loyaltyReversal.reversedAt": 1, "loyaltyReversal.items.kind": 1 },
  hybridcheckouts: { user: 1, wallet: 1, status: 1, walletAmount: 1, gatewayAmount: 1, credits: 1,
    expiresAt: 1, gatewayVerifiedAt: 1, authority: 1, refundReference: 1 },
  temppayments: { userId: 1, status: 1, purpose: 1, idempotencyKey: 1, authority: 1, walletTransaction: 1,
    finalPrice: 1, gatewayAmount: 1 },
  walletpaymentattempts: { status: 1, fingerprint: 1 },
};

async function loadSnapshot(db, session, consistency) {
  const rows = {};
  const limit = 100_000;
  let total = 0;
  for (const [collection, projection] of Object.entries(projections)) {
    rows[collection] = await db.collection(collection).find({}, {
      session, projection, limit: limit - total + 1, maxTimeMS: 30_000,
      ...(consistency === "independent_majority_reads" ? { readConcern: { level: "majority" } } : {}),
    }).toArray();
    total += rows[collection].length;
    if (total > limit) throw new Error("audit_row_limit_exceeded");
  }
  return rows;
}

export async function auditFinancialReconciliation(client, database, { allowInconsistent = false, ownerManifest, now = new Date() } = {}) {
  if (ownerManifest !== undefined) validateChargeScope(ownerManifest);
  const db = client.db(database);
  let consistency = "snapshot";
  let rows;
  try {
    rows = await client.withSession({ snapshot: true }, (session) => loadSnapshot(db, session, consistency));
  } catch (error) {
    // Permission errors, connectivity failures, and retryable snapshot errors
    // do not justify substituting independent reads for a consistent audit.
    const unsupported = [20, 72, 115, 303].includes(error?.code) ||
      (error?.name === "MongoCompatibilityError" && /snapshot/i.test(error.message));
    if (!allowInconsistent || !unsupported) throw error;
    consistency = "independent_majority_reads";
    rows = await client.withSession((session) => loadSnapshot(db, session, consistency));
  }
  const { wallets, wallettransactions: ledger, walletlogs: logs, orders,
    hybridcheckouts: attempts, temppayments: payments, walletpaymentattempts: legacy } = rows;
  return {
    mode: "read-only", consistency, reliablePointInTime: consistency === "snapshot", unit: "toman",
    observedAt: now.toISOString(),
    rows: Object.fromEntries(Object.entries(rows).map(([name, data]) => [name, data.length])),
    wallets: auditWallets(wallets, ledger, logs),
    orders: auditOrders(orders, ledger, attempts, payments),
    reservations: auditReservations(wallets, ledger, attempts, legacy, now),
    expiringCredits: auditCreditSources(wallets, ledger, logs, attempts, now),
    gateway: auditGatewayPayments(payments),
    idempotency: {
      walletLedger: summarizeKeys(ledger, (row) => keyPresent(row.idempotencyKey) ? row.idempotencyKey : undefined, "amount"),
      orderRequests: summarizeKeys(orders, (row) => keyPresent(row.clientRequestKey) ? row.clientRequestKey : undefined, "finalPrice"),
      gatewayRequests: summarizeKeys(payments, (row) => keyPresent(row.idempotencyKey) && id(row.userId)
        ? JSON.stringify([id(row.userId), row.idempotencyKey]) : undefined, "finalPrice"),
      legacyWalletRequests: summarizeKeys(legacy, (row) => keyPresent(row.fingerprint) ? row.fingerprint : undefined),
    },
    ownerTestCharges: auditCharges(ledger, wallets, payments, logs, ownerManifest, now),
  };
}

export const serializeFinancialAudit = (report) => JSON.stringify(report, (_key, value) =>
  typeof value === "bigint" ? value.toString() : value, 2);

async function main() {
  const { values } = parseArgs({ options: {
    database: { type: "string" }, "allow-inconsistent": { type: "boolean" }, "owner-manifest": { type: "string" },
  } });
  const uri = process.env.MONGODB_URI;
  const path = /^mongodb(?:\+srv)?:\/\/[^/]+\/([^/?#]+)(?:[?#]|$)/.exec(uri ?? "")?.[1];
  if (!values.database || !path || decodeURIComponent(path) !== values.database) throw new Error("explicit_database_mismatch");
  const ownerManifest = values["owner-manifest"] ? JSON.parse(await readFile(values["owner-manifest"], "utf8")) : undefined;
  const client = new MongoClient(uri, {
    readPreference: "primary", serverSelectionTimeoutMS: 5000,
    mongodbLogComponentSeverities: {
      default: "off", command: "off", topology: "off", serverSelection: "off", connection: "off", client: "off",
    },
  });
  try {
    const report = await auditFinancialReconciliation(client, values.database, {
      ownerManifest, allowInconsistent: values["allow-inconsistent"],
    });
    console.log(serializeFinancialAudit(report));
    if (!report.reliablePointInTime) process.exitCode = 2;
  } finally {
    await client.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    const reason = ["explicit_database_mismatch", "invalid_owner_accounts", "invalid_charge_manifest", "audit_row_limit_exceeded"].includes(error?.message)
      ? error.message : "audit_could_not_complete";
    console.error(JSON.stringify({ status: "failed", reason, ...(Number.isInteger(error?.code) ? { code: error.code } : {}) }));
    process.exitCode = 1;
  }
}

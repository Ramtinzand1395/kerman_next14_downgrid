import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";

export const ownerChargeAmountToman = 100_000;
const graceMs = 24 * 60 * 60_000;
const objectId = /^[a-f0-9]{24}$/;
const incidentRef = /^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$/;
const empty = (value) => value == null || value === "";
export const isoTime = (value) => {
  if (typeof value !== "string") return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
};

const validId = (value) => typeof value === "string" && objectId.test(value);

export function validateOwnerAccounts(ownerIds) {
  if (!Array.isArray(ownerIds) || ownerIds.length !== 2 || !ownerIds.every(validId) || new Set(ownerIds).size !== 2) {
    throw new Error("invalid_owner_accounts");
  }
}

export function validateOwnerSelections(ownerIds, charges) {
  validateOwnerAccounts(ownerIds);
  if (!Array.isArray(charges) || charges.length !== 4 || new Set(charges.map((row) => row?.transactionId)).size !== 4
    || !charges.every((row) => validId(row?.transactionId))
    || !ownerIds.every((ownerId) => charges.filter((row) => row.ownerId === ownerId).length === 2)) {
    throw new Error("invalid_charge_manifest");
  }
}

export function validateChargeScope(manifest) {
  validateOwnerSelections(manifest?.ownerIds, manifest?.charges);
  for (const row of manifest.charges) {
    if (!validId(row.walletId) || row.amountToman !== ownerChargeAmountToman
      || !isoTime(row.expectedCreatedAt) || !isoTime(row.expectedUpdatedAt)
      || row.expectedCreatedAt > row.expectedUpdatedAt) throw new Error("invalid_charge_manifest");
  }
}

export function validateChargeManifest(manifest, now = new Date()) {
  validateChargeScope(manifest);
  for (const row of manifest.charges) {
    if (row.gatewayFinding !== "no_successful_or_settleable_payment"
      || typeof row.evidenceRef !== "string" || !incidentRef.test(row.evidenceRef)
      || !isoTime(row.checkedAt)
      || new Date(row.checkedAt) > now || new Date(row.checkedAt) < new Date(row.expectedUpdatedAt)) {
      throw new Error("missing_or_invalid_gateway_evidence");
    }
  }
}

export const ownerChargeEvidenceHash = (entry) => createHash("sha256").update(JSON.stringify([
  entry.ownerId, entry.walletId, entry.transactionId, entry.amountToman, entry.expectedCreatedAt, entry.expectedUpdatedAt,
  entry.gatewayFinding, entry.evidenceRef, entry.checkedAt,
])).digest("hex");

export function chargeLedgerEvidence(row, now) {
  return {
    authorityPresent: !empty(row.gateway?.authority),
    gatewayReferencePresent: !empty(row.gateway?.refId),
    malformedGateway: (row.gateway != null && Object.getPrototypeOf(row.gateway) !== Object.prototype)
      || (row.chargeInitiation != null && Object.getPrototypeOf(row.chargeInitiation) !== Object.prototype),
    unresolvedLease: row.chargeInitiation?.leaseUntil != null && (!(row.chargeInitiation.leaseUntil instanceof Date)
      || !Number.isFinite(row.chargeInitiation.leaseUntil.getTime()) || row.chargeInitiation.leaseUntil > now),
    ledgerEvidence: row.balanceAfter != null || row.ref?.item != null || row.reservationId != null,
  };
}

export async function inspectChargeLinks(db, row, owner, session, now) {
  const projection = { _id: 1 };
  const wallet = row.wallet instanceof ObjectId && await db.collection("wallets").findOne(
    { _id: row.wallet, user: owner }, { session, projection },
  );
  const paymentLinks = [{ walletTransaction: row._id }];
  if (typeof row.idempotencyKey === "string" && row.idempotencyKey) {
    paymentLinks.push({ userId: owner, idempotencyKey: row.idempotencyKey });
  }
  const linkedPayment = await db.collection("temppayments").findOne({ $or: paymentLinks }, { session, projection });
  const linkedCreditLog = await db.collection("walletlogs").findOne({
    transaction: row._id, success: true,
    $or: [
      { action: "credit_charge" },
      { balanceBefore: { $type: "number" }, balanceAfter: { $type: "number" },
        $expr: { $ne: ["$balanceBefore", "$balanceAfter"] } },
    ],
  }, { session, projection });
  return {
    ownedWallet: Boolean(wallet),
    ...chargeLedgerEvidence(row, now),
    linkedPayment: Boolean(linkedPayment),
    linkedCreditLog: Boolean(linkedCreditLog),
  };
}

export async function reviewOwnerTestCharges(db, manifest, { session, approval, now = new Date() } = {}) {
  validateChargeManifest(manifest, now);
  const ledger = db.collection("wallettransactions");
  const pending = [];
  const { charges } = manifest;

  for (const entry of charges) {
    const id = new ObjectId(entry.transactionId);
    const owner = new ObjectId(entry.ownerId);
    const wallet = new ObjectId(entry.walletId);
    const evidenceHash = ownerChargeEvidenceHash(entry);
    const scope = { _id: id, user: owner, wallet, type: "charge", amount: ownerChargeAmountToman };
    const row = await ledger.findOne(scope, { session });
    if (!row || !(row.user instanceof ObjectId) || !row.user.equals(owner)
      || !(row.wallet instanceof ObjectId) || !row.wallet.equals(wallet)
      || row.type !== "charge" || row.amount !== ownerChargeAmountToman) {
      throw new Error("charge_scope_or_gateway_conflict");
    }
    const links = await inspectChargeLinks(db, row, owner, session, now);
    if (!links.ownedWallet || links.authorityPresent || links.gatewayReferencePresent
      || links.malformedGateway || links.unresolvedLease || links.ledgerEvidence) {
      throw new Error("charge_scope_or_gateway_conflict");
    }
    if (links.linkedPayment) throw new Error("charge_has_payment_record");
    if (links.linkedCreditLog) throw new Error("charge_has_wallet_settlement_log");
    if (!(row.createdAt instanceof Date) || row.createdAt.toISOString() !== entry.expectedCreatedAt) {
      throw new Error("charge_creation_time_conflict");
    }
    if (row.status === "failed" && row.meta?.ownerTestChargeReconciliation?.evidenceHash === evidenceHash) continue;
    if (row.status !== "pending" || row.meta?.ownerTestChargeReconciliation != null
      || (row.meta != null && Object.getPrototypeOf(row.meta) !== Object.prototype)
      || !(row.updatedAt instanceof Date) || row.updatedAt.toISOString() !== entry.expectedUpdatedAt
      || row.updatedAt.getTime() > now.getTime() - graceMs) {
      throw new Error("charge_status_age_or_revision_conflict");
    }
    pending.push({ scope, row, entry, evidenceHash });
  }

  if (pending.length !== 0 && pending.length !== charges.length) throw new Error("partial_charge_reconciliation_conflict");
  if (approval) {
    if (!session?.inTransaction() || !incidentRef.test(approval)) throw new Error("transaction_and_approval_required");
    for (const { scope, row, entry, evidenceHash } of pending) {
      const result = await ledger.updateOne({ ...scope, status: "pending", createdAt: row.createdAt, updatedAt: row.updatedAt }, {
        $set: {
          status: "failed", updatedAt: now,
          meta: { ...row.meta, ownerTestChargeReconciliation: {
            reason: "owner_test_no_gateway_payment", approval, evidenceHash,
            originalCreatedAt: row.createdAt, originalUpdatedAt: row.updatedAt,
            gatewayCheckedAt: new Date(entry.checkedAt), reconciledAt: now,
          } },
        },
      }, { session });
      if (result.modifiedCount !== 1) throw new Error("charge_changed_during_reconciliation");
    }
  }
  return { eligible: pending.length, alreadyReconciled: charges.length - pending.length,
    eligibleToman: pending.length * ownerChargeAmountToman };
}

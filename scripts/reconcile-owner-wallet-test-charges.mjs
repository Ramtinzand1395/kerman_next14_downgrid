import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";

const amountToman = 100_000;
const graceMs = 24 * 60 * 60_000;
const objectId = /^[a-f0-9]{24}$/;
const incidentRef = /^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$/;
const empty = (value) => value == null || value === "";
const isoTime = (value) => {
  if (typeof value !== "string") return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
};

export function validateChargeManifest(manifest, now = new Date()) {
  if (!manifest || typeof manifest.ownerId !== "string" || !objectId.test(manifest.ownerId) || !Array.isArray(manifest.charges)
    || manifest.charges.length !== 4 || new Set(manifest.charges.map((row) => row?.transactionId)).size !== 4) {
    throw new Error("invalid_charge_manifest");
  }
  for (const row of manifest.charges) {
    if (typeof row?.transactionId !== "string" || !objectId.test(row.transactionId)
      || row.gatewayFinding !== "no_successful_or_settleable_payment"
      || typeof row.evidenceRef !== "string" || !incidentRef.test(row.evidenceRef)
      || !isoTime(row.checkedAt) || !isoTime(row.expectedUpdatedAt)
      || (row.expectedCreatedAt !== undefined && (!isoTime(row.expectedCreatedAt)
        || new Date(row.expectedCreatedAt) > new Date(row.expectedUpdatedAt)))
      || new Date(row.checkedAt) > now || new Date(row.checkedAt) < new Date(row.expectedUpdatedAt)) {
      throw new Error("missing_or_invalid_gateway_evidence");
    }
  }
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
    authorityPresent: !empty(row.gateway?.authority),
    gatewayReferencePresent: !empty(row.gateway?.refId),
    malformedGateway: (row.gateway != null && Object.getPrototypeOf(row.gateway) !== Object.prototype)
      || (row.chargeInitiation != null && Object.getPrototypeOf(row.chargeInitiation) !== Object.prototype),
    unresolvedLease: row.chargeInitiation?.leaseUntil != null && (!(row.chargeInitiation.leaseUntil instanceof Date)
      || row.chargeInitiation.leaseUntil > now),
    ledgerEvidence: row.balanceAfter != null || row.ref?.item != null || row.reservationId != null,
    linkedPayment: Boolean(linkedPayment),
    linkedCreditLog: Boolean(linkedCreditLog),
  };
}

export async function reviewOwnerTestCharges(db, manifest, { session, approval, now = new Date() } = {}) {
  validateChargeManifest(manifest, now);
  const ledger = db.collection("wallettransactions");
  const owner = new ObjectId(manifest.ownerId);
  const pending = [];
  const { charges } = manifest;

  for (const entry of charges) {
    const id = new ObjectId(entry.transactionId);
    const evidenceHash = createHash("sha256").update(JSON.stringify([
      manifest.ownerId, entry.transactionId, entry.expectedUpdatedAt, entry.gatewayFinding,
      entry.evidenceRef, entry.checkedAt, ...(entry.expectedCreatedAt === undefined ? [] : [entry.expectedCreatedAt]),
    ])).digest("hex");
    const scope = { _id: id, user: owner, type: "charge", amount: amountToman };
    const row = await ledger.findOne(scope, { session });
    if (!row || !(row.user instanceof ObjectId) || !row.user.equals(owner)
      || row.type !== "charge" || row.amount !== amountToman) {
      throw new Error("charge_scope_or_gateway_conflict");
    }
    const links = await inspectChargeLinks(db, row, owner, session, now);
    if (!links.ownedWallet || links.authorityPresent || links.gatewayReferencePresent
      || links.malformedGateway || links.unresolvedLease || links.ledgerEvidence) {
      throw new Error("charge_scope_or_gateway_conflict");
    }
    if (links.linkedPayment) throw new Error("charge_has_payment_record");
    if (links.linkedCreditLog) throw new Error("charge_has_wallet_settlement_log");
    if (entry.expectedCreatedAt !== undefined && (!(row.createdAt instanceof Date)
      || row.createdAt.toISOString() !== entry.expectedCreatedAt)) throw new Error("charge_creation_time_conflict");
    if (row.status === "failed" && row.meta?.ownerTestChargeReconciliation?.evidenceHash === evidenceHash) continue;
    if (row.status !== "pending" || row.meta?.ownerTestChargeReconciliation != null
      || (row.meta != null && Object.getPrototypeOf(row.meta) !== Object.prototype)
      || !(row.updatedAt instanceof Date) || row.updatedAt.toISOString() !== entry.expectedUpdatedAt
      || row.updatedAt.getTime() > now.getTime() - graceMs) {
      throw new Error("charge_status_age_or_revision_conflict");
    }
    pending.push({ scope, row, entry, evidenceHash });
  }

  if (approval) {
    if (!session?.inTransaction() || !incidentRef.test(approval)) throw new Error("transaction_and_approval_required");
    for (const { scope, row, entry, evidenceHash } of pending) {
      const result = await ledger.updateOne({ ...scope, status: "pending", updatedAt: row.updatedAt }, {
        $set: {
          status: "failed", updatedAt: now,
          meta: { ...row.meta, ownerTestChargeReconciliation: {
            reason: "owner_test_no_gateway_payment", approval, evidenceHash,
            gatewayCheckedAt: new Date(entry.checkedAt), reconciledAt: now,
          } },
        },
      }, { session });
      if (result.modifiedCount !== 1) throw new Error("charge_changed_during_reconciliation");
    }
  }
  return { eligible: pending.length, alreadyReconciled: charges.length - pending.length, eligibleToman: pending.length * amountToman };
}

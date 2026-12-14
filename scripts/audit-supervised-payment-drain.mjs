import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { MongoClient, ObjectId } from "mongodb";
import { checkHistoricalPaymentReview } from "./check-historical-payment-review.mjs";
import { validatePaymentDrain } from "./verify-pinned-fallback.mjs";

const active = "768b24b5372a04d48e1a06156a5ad723787bd77c";
const reference = /^[A-Za-z0-9][A-Za-z0-9._/-]{2,119}$/;
const issueReference = /^#[1-9][0-9]*$/;
const openGatewayStates = ["initiated", "paid_pending", "refund_required"];

export function approvedScope(approval, approvalReference, candidate, buildId) {
  const release = approval.supervisedRelease;
  if (!/^[a-f0-9]{40}$/.test(candidate ?? "") || !/^[A-Za-z0-9_-]+$/.test(buildId ?? "") ||
      approval.candidateSha !== candidate || release?.activeSha !== active ||
      release.buildId !== buildId || release.approvalReference !== approvalReference ||
      typeof approvalReference !== "string" ||
      !(reference.test(approvalReference) || issueReference.test(approvalReference)) ||
      typeof release.rollbackEvidenceReference !== "string" ||
      !reference.test(release.rollbackEvidenceReference ?? "") ||
      typeof release.backupVerificationReference !== "string" ||
      !reference.test(release.backupVerificationReference ?? "")) {
    throw new Error("Missing owner approval or evidence for the prepared release");
  }
  return validatePaymentDrain(approval);
}

export async function paymentDrainCounts(db, session, review, warnOnPending = false) {
  const tempIds = (review?.tempPaymentIds ?? []).map((id) => new ObjectId(id));
  const chargeIds = (review?.walletChargeIds ?? []).map((id) => new ObjectId(id));
  const reports = [
    ["openGateway", "temppayments", {
      status: { $in: openGatewayStates }, _id: { $nin: tempIds },
    }],
    ["openAppointmentGateway", "temppayments", {
      purpose: "appointment_checkout", status: { $in: openGatewayStates },
    }],
    ["pendingWalletCharges", "wallettransactions", {
      type: "charge", status: "pending", _id: { $nin: chargeIds },
    }],
    ["pendingWalletDebits", "wallettransactions", { type: "payment", status: "pending" }],
    ["openHybridAttempts", "hybridcheckouts", {
      status: { $in: ["reserved", "awaiting_gateway", "refund_required"] },
    }],
    ["processingWalletAttempts", "walletpaymentattempts", { status: "processing" }],
    ["pendingAppointmentPayments", "appointments", {
      "payment.status": { $in: ["initiating", "pending"] },
    }],
    ["ordersPendingRefund", "orders", { paymentStatus: "pending_refund" }],
  ];
  if (warnOnPending) {
    reports.push(
      ["gatewayPendingSettlementOrRefund", "temppayments", {
        status: { $in: ["paid_pending", "refund_required"] },
      }],
      ["initiatingAppointmentPayments", "appointments", { "payment.status": "initiating" }],
    );
  }
  const counts = {};
  for (const [label, collection, filter] of reports) {
    counts[label] = await db.collection(collection).countDocuments(filter, { session });
  }
  return counts;
}

export function assessPaymentDrain(counts, warnOnPending) {
  const pendingRecords = ["openGateway", "openAppointmentGateway", "pendingWalletCharges", "pendingAppointmentPayments"];
  const nonzero = Object.entries(counts).filter(([, count]) => count > 0);
  const blocking = warnOnPending ? nonzero.filter(([label]) => !pendingRecords.includes(label)) : nonzero;
  return { drained: nonzero.length === 0, blockingCounts: Object.fromEntries(blocking) };
}

async function main(args) {
  const [host, mode, approvalFile, approvalReference, candidate, buildId] = args;
  if (!/^[a-z0-9.-]+\.mongodb\.net$/.test(host ?? "") ||
      !(args.length === 1 || (args.length === 6 && mode === "--gate"))) {
    throw new Error("Supply the approved Atlas host and optional gate arguments");
  }
  const uri = new URL(process.env.MONGODB_URI);
  if (uri.protocol !== "mongodb+srv:" || uri.host !== host || uri.pathname !== "/test") {
    throw new Error("Audit credential does not target the approved production database");
  }
  const approval = mode === "--gate" ? JSON.parse(await readFile(approvalFile, "utf8")) : null;
  const review = approval ? approvedScope(approval, approvalReference, candidate, buildId) : null;
  const warnOnPending = approval?.supervisedRelease.pendingRecordsPolicy === "warn";
  const client = new MongoClient(uri.href, {
    readPreference: "primary", readConcern: { level: "majority" }, serverSelectionTimeoutMS: 10_000,
  });
  try {
    const db = client.db("test");
    // The existing verifier also checks TTL indexes and links for each exempt row.
    const historical = review ? await checkHistoricalPaymentReview(db, review) : null;
    const counts = await client.withSession({ snapshot: true }, (session) =>
      paymentDrainCounts(db, session, review, warnOnPending));
    const { drained, blockingCounts } = assessPaymentDrain(counts, warnOnPending);
    console.log(JSON.stringify({ consistency: "snapshot", historical, counts, drained, blockingCounts }, null, 2));
    if (mode === "--gate" && Object.keys(blockingCounts).length > 0) process.exitCode = 1;
    else if (mode === "--gate" && !drained) {
      console.error("Warning: pending payment records remain. See the private payment-drain report.");
    }
  } finally {
    await client.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).catch(() => {
    console.error("Read-only payment audit failed. Check evidence, database scope, read permissions and snapshot support.");
    process.exitCode = 1;
  });
}

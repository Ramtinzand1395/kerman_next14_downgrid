import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import { validatePaymentDrain } from "./verify-pinned-fallback.mjs";

const reference = /^[A-Za-z0-9][A-Za-z0-9._/-]{2,119}$/;
const issueReference = /^#[1-9][0-9]*$/;
const openGatewayStates = ["initiated", "paid_pending", "refund_required"];

export function approvedScope(approval, approvalReference, candidate, buildId) {
  const release = approval.supervisedRelease;
  if (!/^[a-f0-9]{40}$/.test(candidate ?? "") || !/^[A-Za-z0-9_-]+$/.test(buildId ?? "") ||
      approval.candidateSha !== candidate || !/^[a-f0-9]{40}$/.test(release?.activeSha ?? "") ||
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

export async function paymentDrainCounts(db, session, review, warnOnPending = true) {
  const { ObjectId } = review ? await import("mongodb") : {};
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

export function assessPaymentDrain(counts, warnOnPending = true) {
  const pendingRecords = ["openGateway", "openAppointmentGateway", "pendingWalletCharges", "pendingAppointmentPayments"];
  const nonzero = Object.entries(counts).filter(([, count]) => count > 0);
  const blocking = warnOnPending ? nonzero.filter(([label]) => !pendingRecords.includes(label)) : nonzero;
  return { drained: nonzero.length === 0, blockingCounts: Object.fromEntries(blocking) };
}

async function auditRelease(release, envFile) {
  const production = new URL(parseEnv(await readFile(envFile, "utf8")).MONGODB_URI);
  const audit = new URL(process.env.MONGODB_URI);
  if (production.protocol !== "mongodb+srv:" || audit.protocol !== production.protocol ||
      audit.host !== production.host || audit.pathname !== production.pathname ||
      !/^\/[A-Za-z0-9_-]+$/.test(audit.pathname)) {
    throw new Error("Read-only audit credential must target the production database");
  }
  const { MongoClient } = createRequire(join(release, "package.json"))("mongodb");
  const client = new MongoClient(audit.href, {
    readPreference: "primary", readConcern: { level: "majority" }, serverSelectionTimeoutMS: 10_000,
  });
  try {
    const counts = await client.withSession({ snapshot: true }, (session) =>
      paymentDrainCounts(client.db(audit.pathname.slice(1)), session, null));
    const { drained, blockingCounts } = assessPaymentDrain(counts);
    console.log(JSON.stringify({ consistency: "snapshot", counts, blockingCounts }));
    if (Object.keys(blockingCounts).length) process.exitCode = 1;
    else if (!drained) console.error("Warning: pending or initiated payment records remain.");
  } finally {
    await client.close();
  }
}

async function main(args) {
  if (args[0] === "--release" && args.length === 3) return auditRelease(args[1], args[2]);
  const { MongoClient } = await import("mongodb");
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
    const historical = review ? await (await import("./check-historical-payment-review.mjs"))
      .checkHistoricalPaymentReview(db, review) : null;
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

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv.slice(2)).catch(() => {
    console.error("Read-only payment audit failed. Check evidence, database scope, read permissions and snapshot support.");
    process.exitCode = 1;
  });
}

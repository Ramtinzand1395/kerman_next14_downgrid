import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { MongoClient, ObjectId } from "mongodb";
import { inspectChargeLinks, ownerChargeAmountToman, validateChargeScope, validateOwnerAccounts, validateOwnerSelections } from "./reconcile-owner-wallet-test-charges.mjs";

const limit = 50;
const validDate = (value) => value instanceof Date && Number.isFinite(value.getTime());
const time = (value) => validDate(value) ? value.toISOString() : null;
const money = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
const authority = (value) => typeof value === "string" && value.trim() ? value : null;
const digest = (value) => value == null ? null : createHash("sha256").update(String(value)).digest("hex");

export async function inspectOwner(db, selection, session, now = new Date()) {
  const { ownerIds, charges } = selection ?? {};
  const exact = charges !== undefined;
  if (exact) validateOwnerSelections(ownerIds, charges);
  else validateOwnerAccounts(ownerIds);
  const owners = ownerIds.map((id) => new ObjectId(id));
  for (const owner of owners) {
    if (!await db.collection("users").findOne({ _id: owner }, { session, projection: { _id: 1 } })) {
      throw new Error("owner_not_found");
    }
  }
  const scope = { user: { $in: owners }, type: "charge", amount: ownerChargeAmountToman, status: "pending" };
  if (exact) scope.$or = charges.map(({ transactionId, ownerId }) => ({
    _id: new ObjectId(transactionId), user: new ObjectId(ownerId),
  }));
  const rows = await db.collection("wallettransactions").find(scope, {
    session, projection: { wallet: 1, user: 1, status: 1, type: 1, amount: 1, idempotencyKey: 1, createdAt: 1,
      updatedAt: 1, gateway: 1, chargeInitiation: 1, balanceAfter: 1, "ref.item": 1, reservationId: 1,
      "meta.ownerTestChargeReconciliation": 1 },
  }).sort({ createdAt: 1, _id: 1 }).limit(limit + 1).toArray();
  if (rows.length > limit || (exact && rows.length !== 4)) throw new Error("owner_scope_changed_or_too_large");
  const checks = [];
  for (const row of rows) {
    const links = await inspectChargeLinks(db, row, row.user, session, now);
    const timestampsValid = validDate(row.createdAt) && validDate(row.updatedAt) && row.createdAt <= row.updatedAt;
    const eligibleLocally = timestampsValid && now - row.updatedAt >= 86_400_000
      && row.meta?.ownerTestChargeReconciliation == null && row.user instanceof ObjectId && links.ownedWallet
      && !Object.entries(links).some(([key, value]) => key !== "ownedWallet" && value);
    checks.push({
      transactionId: String(row._id), ownerId: String(row.user), walletId: row.wallet instanceof ObjectId ? String(row.wallet) : null,
      type: row.type, amountToman: row.amount, status: row.status,
      expectedCreatedAt: time(row.createdAt), expectedUpdatedAt: time(row.updatedAt), ...links, eligibleLocally,
    });
  }
  if (exact && checks.some((row) => !row.eligibleLocally)) throw new Error("owner_charge_evidence_conflict");
  const report = { ownerIds, inspectedAt: now.toISOString(), checks };
  if (exact) {
    report.charges = checks.map(({ transactionId, ownerId, walletId, amountToman, expectedCreatedAt, expectedUpdatedAt }) => ({
      transactionId, ownerId, walletId, amountToman, expectedCreatedAt, expectedUpdatedAt,
      gatewayFinding: null, checkedAt: null, evidenceRef: null,
    }));
    validateChargeScope(report);
  }
  return { report, summary: { matched: rows.length, locallyEligible: checks.filter((row) => row.eligibleLocally).length,
    totalToman: rows.length * ownerChargeAmountToman, merchantEvidencePending: true } };
}

export async function inspectGateway(db, session, now = new Date()) {
  const initiated = await db.collection("temppayments").find({ status: "initiated" }, {
    session, projection: { authority: 1, status: 1, purpose: 1, gatewayAmount: 1, createdAt: 1, updatedAt: 1 },
  }).sort({ createdAt: 1, _id: 1 }).limit(limit + 1).toArray();
  const paid = await db.collection("orders").find({ paymentStatus: "paid" }, {
    session, projection: { paymentAuthority: 1, paymentRefId: 1, finalPrice: 1, gatewayPaidAmount: 1,
      paymentVerifiedAt: 1, createdAt: 1 },
  }).sort({ createdAt: 1, _id: 1 }).limit(limit + 1).toArray();
  if (initiated.length > limit || paid.length > limit) throw new Error("gateway_scope_too_large");
  const requests = initiated.map((row) => {
    const token = authority(row.authority);
    const gatewayAmountRial = money(row.gatewayAmount);
    return {
      requestId: String(row._id), status: "initiated",
      purpose: ["wallet_charge", "order", "hybrid_checkout"].includes(row.purpose) ? row.purpose : null,
      createdAt: time(row.createdAt), updatedAt: time(row.updatedAt), authoritySha256: digest(token),
      gatewayAmountRial, gatewayAmountToman: gatewayAmountRial != null && gatewayAmountRial % 10 === 0 ? gatewayAmountRial / 10 : null,
      matchingPaidOrderIds: token ? paid.filter((order) => order.paymentAuthority === token).map((order) => String(order._id)) : [],
    };
  });
  const rows = paid.map((row) => ({
    orderId: String(row._id), finalPriceToman: money(row.finalPrice), recordedGatewayToman: money(row.gatewayPaidAmount),
    createdAt: time(row.createdAt), verifiedAt: time(row.paymentVerifiedAt), authoritySha256: digest(authority(row.paymentAuthority)),
    gatewayReferenceSha256: digest(authority(row.paymentRefId) ?? money(row.paymentRefId)),
  }));
  const total = (list) => list.includes(null) ? null : list.reduce((sum, value) => sum + BigInt(value), 0n).toString();
  return {
    report: { inspectedAt: now.toISOString(), initiatedRequests: requests, paidOrders: rows },
    summary: { initiated: requests.length, initiatedToman: total(requests.map((row) => row.gatewayAmountToman)),
      paid: rows.length, paidPriceToman: total(rows.map((row) => row.finalPriceToman)),
      initiatedWithLocalPaidOrderLink: requests.filter((row) => row.matchingPaidOrderIds.length > 0).length },
  };
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    "atlas-host": { type: "string" }, selection: { type: "string" }, output: { type: "string" },
  } });
  const [mode] = positionals;
  if (positionals.length !== 1 || !["owner", "gateway"].includes(mode) || !values.output
    || (mode === "owner") !== Boolean(values.selection) || !/^[a-z0-9.-]+\.mongodb\.net$/.test(values["atlas-host"] ?? "")) {
    throw new Error("invalid_arguments");
  }
  const uri = process.env.MONGODB_URI;
  const parsed = new URL(uri);
  if (parsed.protocol !== "mongodb+srv:" || parsed.host !== values["atlas-host"] || parsed.pathname !== "/test") {
    throw new Error("atlas_target_mismatch");
  }
  const selection = values.selection ? JSON.parse(await readFile(values.selection, "utf8")) : undefined;
  const client = new MongoClient(uri, { readPreference: "primary", serverSelectionTimeoutMS: 5000 });
  try {
    await client.connect();
    const result = await client.withSession({ snapshot: true }, (session) => {
      const db = client.db("test");
      return mode === "owner" ? inspectOwner(db, selection, session) : inspectGateway(db, session);
    });
    await writeFile(values.output, JSON.stringify(result.report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    console.log(JSON.stringify({ mode, ...result.summary }));
  } finally { await client.close(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); }
  catch (error) {
    const safe = error instanceof Error && /^(?:invalid_|atlas_|owner_|gateway_)[a-z_]+$/.test(error.message);
    console.error(JSON.stringify({ status: "failed", reason: safe ? error.message : "inspection_failed" }));
    process.exitCode = 1;
  }
}

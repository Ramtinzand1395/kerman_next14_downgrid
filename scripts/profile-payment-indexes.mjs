import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { MongoClient } from "mongodb";

// The reduced release adopts only the two rehearsed Atlas M0 additive targets.
const readinessIndexes = [
  ["orders", { paymentAuthority: 1 }, { name: "unique_payment_authority", unique: true, sparse: true }],
  ["couponusages", { order: 1 }, { name: "unique_coupon_usage_order", unique: true }],
];

const legacyNames = new Map([["unique_payment_authority", "paymentAuthority_1"], ["unique_coupon_usage_order", "order_1"]]);
const legacyMetadata = new Set(["v", "key", "name", "unique", "sparse", "prepareUnique", "hidden", "collation"]);
const maxIndexes = 64;
const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
};

function compatible(index, options) {
  return (!options.name || index.name === options.name)
    && !index.hidden && !index.prepareUnique && (!index.collation || index.collation.locale === "simple")
    && Boolean(index.unique) === Boolean(options.unique)
    && Boolean(index.sparse) === Boolean(options.sparse)
    && index.expireAfterSeconds === options.expireAfterSeconds
    && JSON.stringify(canonical(index.partialFilterExpression)) === JSON.stringify(canonical(options.partialFilterExpression));
}

function isExactLegacyIndex(index, name, key, options) {
  const { prepareUnique, ...current } = index;
  return index.name === name && JSON.stringify(index.key) === JSON.stringify(key)
    && Object.keys(index).every((field) => legacyMetadata.has(field))
    && (prepareUnique === undefined || typeof prepareUnique === "boolean")
    && compatible(current, { ...options, unique: false });
}

async function uniquePreflight(collection, key, options) {
  const fields = Object.keys(key);
  const filter = options.partialFilterExpression ?? (options.sparse ? { [fields[0]]: { $exists: true } } : {});
  const aggregateOptions = { maxTimeMS: 60_000, collation: { locale: "simple" } };
  // Scalar schema keys are expected. A multikey index would require a separate
  // review because grouping raw values does not reproduce its uniqueness rules.
  const nonScalar = await collection.countDocuments({ $and: [filter, { $expr: { $or: fields.map((field) => ({
    $in: [{ $type: `$${field}` }, ["array", "object"]],
  })) } }] }, aggregateOptions);
  const [duplicates] = await collection.aggregate([
    { $match: filter },
    { $group: { _id: fields.map((field) => ({ $ifNull: [`$${field}`, null] })), rows: { $sum: 1 } } },
    { $match: { rows: { $gt: 1 } } },
    { $count: "groups" },
  ], { ...aggregateOptions, allowDiskUse: false }).toArray();
  return { nonScalar, duplicateGroups: duplicates?.groups ?? 0 };
}

export async function planProfilePaymentIndexes(db) {
  const plan = [];
  for (const [collectionName, key, options] of readinessIndexes) {
    const name = options.name;
    const alongside = legacyNames.get(name);
    const entry = { collection: collectionName, key, options, name, alongside };
    const [info] = await db.listCollections({ name: collectionName }).toArray();
    if (info?.type !== "collection" || (info.options?.collation && info.options.collation.locale !== "simple")) {
      plan.push({ ...entry, action: "blocked", reason: "missing_collection_or_incompatible_collation" });
      continue;
    }
    const collection = db.collection(collectionName);
    const indexes = await collection.indexes();
    const sameKey = (index) => JSON.stringify(index.key) === JSON.stringify(key);
    const legacy = indexes.find((index) => index.name === alongside);
    const canonicalIndex = indexes.find((index) => index.name === name);
    if (!legacy || legacy.prepareUnique || !isExactLegacyIndex(legacy, alongside, key, { ...options, name: alongside })
      || (canonicalIndex && (!sameKey(canonicalIndex) || !compatible(canonicalIndex, options)))
      || indexes.some((index) => sameKey(index) && index.name !== name && index.name !== alongside)) {
      plan.push({ ...entry, action: "blocked", reason: "incompatible_existing_index" });
      continue;
    }
    if (canonicalIndex) {
      plan.push({ ...entry, action: "present" });
      continue;
    }
    const counts = await uniquePreflight(collection, key, options);
    const reason = counts.nonScalar || counts.duplicateGroups ? "unique_data_conflict"
      : indexes.length >= maxIndexes ? "collection_index_limit" : undefined;
    plan.push({ ...entry, ...counts, existingIndexes: indexes.length, action: reason ? "blocked" : "create",
      ...(reason ? { reason } : {}) });
  }
  return plan;
}

export async function ensureProfilePaymentIndexes(db, approval) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$/.test(approval ?? "")) throw new Error("approval_required");
  for (const [collection] of readinessIndexes) {
    const plan = await planProfilePaymentIndexes(db);
    if (plan.some((entry) => entry.action === "blocked")) throw new Error("index_preflight_blocked");
    const entry = plan.find((item) => item.collection === collection);
    if (entry.action === "create") {
      await db.collection(collection).createIndex(entry.key, { ...entry.options, writeConcern: { w: "majority" } });
    }
  }
  const final = await planProfilePaymentIndexes(db);
  if (final.some((entry) => entry.action !== "present")) throw new Error("index_postflight_failed");
  return final;
}

async function main() {
  const { values } = parseArgs({ options: {
    "atlas-host": { type: "string" }, apply: { type: "boolean" }, approval: { type: "string" },
  } });
  const expectedHost = values["atlas-host"] ?? "";
  if (!/^[a-z0-9.-]+\.mongodb\.net$/.test(expectedHost)
    || (values.apply ? !/^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$/.test(values.approval ?? "") : values.approval !== undefined)) {
    throw new Error("invalid_arguments");
  }
  const uri = process.env.MONGODB_URI;
  const url = new URL(uri);
  if (url.protocol !== "mongodb+srv:" || url.host !== expectedHost || url.pathname !== "/test") {
    throw new Error("atlas_target_mismatch");
  }
  const client = new MongoClient(uri, { readPreference: "primary", serverSelectionTimeoutMS: 5000 });
  try {
    await client.connect();
    const db = client.db("test");
    const hello = await db.command({ hello: 1 });
    if (!hello.setName || !hello.isWritablePrimary || hello.msg === "isdbgrid" || !(hello.maxWireVersion >= 13)) {
      throw new Error("additive_requires_mongodb_5_primary");
    }
    const plan = await planProfilePaymentIndexes(db);
    console.log(JSON.stringify({ mode: values.apply ? "apply" : "dry-run", strategy: "atlas-m0", indexes: plan }));
    if (plan.some((item) => item.action === "blocked")) throw new Error("index_preflight_blocked");
    if (values.apply) console.log(JSON.stringify({ approval: values.approval,
      indexes: await ensureProfilePaymentIndexes(db, values.approval) }));
  } finally { await client.close(); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await main(); }
  catch (error) {
    const safeErrors = ["approval_required", "invalid_arguments", "atlas_target_mismatch", "additive_requires_mongodb_5_primary",
      "index_preflight_blocked", "index_postflight_failed"];
    console.error(JSON.stringify({ status: "failed", reason: safeErrors.includes(error?.message) ? error.message : "index_operation_failed",
      ...(Number.isInteger(error?.code) ? { code: error.code } : {}) }));
    process.exitCode = 1;
  }
}

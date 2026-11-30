const stringOnly = (field) => ({ unique: true, partialFilterExpression: { [field]: { $type: "string" } } });

// Mirrors the nine approved migration targets. The two Google names are also
// part of the runtime linking gate, which checks indexes by name.
export const readinessIndexes = [
  ["temppayments", { userId: 1, idempotencyKey: 1 }, stringOnly("idempotencyKey")],
  ["orders", { paymentAuthority: 1 }, { unique: true, sparse: true }],
  ["couponusages", { order: 1 }, { unique: true }],
  ["hybridcheckouts", { refundReference: 1 }, stringOnly("refundReference")],
  ["hybridcheckouts", { status: 1, expiresAt: 1 }, {}],
  ["hybridcheckouts", { status: 1, nextEffectsAt: 1 }, {}],
  ["users", { verifiedEmailKey: 1 }, { ...stringOnly("verifiedEmailKey"), name: "unique_verified_email_key" }],
  ["users", { googleSubject: 1 }, { ...stringOnly("googleSubject"), name: "unique_google_subject" }],
  ["emaillinkchallenges", { expiresAt: 1 }, { expireAfterSeconds: 0 }],
];

const indexName = (key, options) => options.name ?? Object.entries(key).flat().join("_");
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
  ], aggregateOptions).toArray();
  return { nonScalar, duplicateGroups: duplicates?.groups ?? 0 };
}

export async function planIndexes(db) {
  const collections = new Map((await db.listCollections().toArray()).map((entry) => [entry.name, entry]));
  const listed = new Map();
  const plan = [];
  for (const [collectionName, key, options] of readinessIndexes) {
    const collection = db.collection(collectionName);
    const name = indexName(key, options);
    const entry = { collection: collectionName, name, key, options, action: "create" };
    const info = collections.get(collectionName);
    if (info && (info.type !== "collection" || (info.options?.collation && info.options.collation.locale !== "simple"))) {
      plan.push({ ...entry, action: "blocked", reason: "collection_type_or_default_collation" });
      continue;
    }
    if (!listed.has(collectionName)) listed.set(collectionName, info ? await collection.indexes() : []);
    const matches = listed.get(collectionName).filter((index) => index.name === name ||
      JSON.stringify(index.key) === JSON.stringify(key));
    const conflict = matches.some((index) => JSON.stringify(index.key) !== JSON.stringify(key) || !compatible(index, options));
    if (conflict) {
      plan.push({ ...entry, action: "blocked", reason: "incompatible_existing_index" });
    } else if (matches.length) {
      plan.push({ ...entry, name: matches[0].name, action: "present" });
    } else {
      const checked = options.unique && info ? await uniquePreflight(collection, key, options) : {};
      const blocked = checked.nonScalar || checked.duplicateGroups;
      plan.push({ ...entry, ...checked, ...(blocked ? { action: "blocked", reason: "unique_data_conflict" } : {}) });
    }
  }
  return plan;
}

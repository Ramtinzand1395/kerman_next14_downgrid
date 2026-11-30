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
const legacyConversions = new Set(["orders.paymentAuthority_1", "couponusages.order_1"]);
const legacyMetadata = new Set(["v", "key", "name", "unique", "sparse", "prepareUnique", "hidden", "collation"]);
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

function isLegacyConversion(index, name, key, options) {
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
    const legacy = matches.length === 1 && legacyConversions.has(`${collectionName}.${name}`)
      && isLegacyConversion(matches[0], name, key, options);
    const conflict = !legacy && matches.some((index) => JSON.stringify(index.key) !== JSON.stringify(key) || !compatible(index, options));
    if (conflict) {
      plan.push({ ...entry, action: "blocked", reason: "incompatible_existing_index" });
    } else if (matches.length && !legacy) {
      plan.push({ ...entry, name: matches[0].name, action: "present" });
    } else {
      const checked = options.unique && info ? await uniquePreflight(collection, key, options) : {};
      const blocked = checked.nonScalar || checked.duplicateGroups;
      const conversion = legacy ? { action: "convert", prepared: matches[0].prepareUnique === true } : {};
      plan.push({ ...entry, ...checked, ...conversion, ...(blocked ? { action: "blocked", reason: "unique_data_conflict" } : {}) });
    }
  }
  return plan;
}

export async function inspectConversionSupport(admin, hello) {
  // Wire version 17 was introduced by MongoDB 6.0. The FCV can lag behind the
  // binary during an upgrade, when conversion must wait.
  const maxWireVersion = hello.maxWireVersion ?? null;
  if (!hello.setName || !hello.isWritablePrimary || hello.msg === "isdbgrid" || !(maxWireVersion >= 17)) {
    return { supported: false, maxWireVersion, reason: "conversion_requires_mongodb_6_primary" };
  }
  try {
    const { featureCompatibilityVersion: fcv } = await admin.command({ getParameter: 1, featureCompatibilityVersion: 1 });
    const version = typeof fcv?.version === "string" && /^\d+\.\d+$/.test(fcv.version) ? fcv.version : null;
    if (!version || Number(version.split(".")[0]) < 6 || fcv.targetVersion != null || fcv.previousVersion != null) {
      return { supported: false, maxWireVersion, fcv: version, reason: "conversion_requires_stable_fcv_6" };
    }
    return { supported: true, maxWireVersion, fcv: version };
  } catch (error) {
    return { supported: false, maxWireVersion, reason: "conversion_fcv_unavailable",
      ...(Number.isInteger(error?.code) ? { code: error.code } : {}) };
  }
}

export async function convertLegacyIndexes(db, conversions, approval) {
  const phases = [
    ["prepare", { prepareUnique: true }], ["validate", { unique: true }], ["finalize", { unique: true }],
  ];
  for (const [phase, changes] of phases) {
    for (const { collection, key, name, options } of conversions) {
      const matches = (await db.collection(collection).indexes()).filter((index) =>
        index.name === name || JSON.stringify(index.key) === JSON.stringify(key));
      if (matches.length !== 1 || !isLegacyConversion(matches[0], name, key, options)) {
        throw new Error("legacy_index_changed_during_conversion");
      }
      const prepared = matches[0].prepareUnique === true;
      if (phase === "prepare" && prepared) continue;
      if (phase !== "prepare" && !prepared) throw new Error("legacy_index_not_prepared");
      try {
        await db.command({ collMod: collection, index: { name, ...changes }, comment: `payment-readiness:${approval}`,
          ...(phase === "validate" ? { dryRun: true } : { writeConcern: { w: "majority" } }),
        });
      } catch (error) {
        // MongoDB's validation reply can include conflicting document IDs.
        const failure = new Error(`index_conversion_${phase}_failed`);
        failure.code = error?.code;
        throw failure;
      }
      console.log(JSON.stringify({ collection, name, conversion: phase }));
    }
  }
}

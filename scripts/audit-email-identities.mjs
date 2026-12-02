import { parseArgs } from "node:util";
import { MongoClient } from "mongodb";

const identity = (field, name) => ({ collection: "users", field, name,
  options: { unique: true, partialFilterExpression: { [field]: { $type: "string" } } } });
const required = [
  identity("verifiedEmailKey", "unique_verified_email_key"),
  identity("googleSubject", "unique_google_subject"),
  { collection: "emaillinkchallenges", field: "expiresAt", name: "expiresAt_1", options: { expireAfterSeconds: 0 } },
];

const sameKey = (index, field) => Object.keys(index.key).length === 1 && index.key[field] === 1;
const exact = (index, target) => {
  const { field, options } = target;
  const filter = index.partialFilterExpression;
  return sameKey(index, field) && !index.sparse && !index.hidden && !index.prepareUnique && !index.collation
    && Boolean(index.unique) === Boolean(options.unique) && index.expireAfterSeconds === options.expireAfterSeconds
    && (options.unique ? Object.keys(filter ?? {}).length === 1 && Object.keys(filter?.[field] ?? {}).length === 1
      && filter?.[field]?.$type === "string" : filter === undefined);
};

async function plan(db) {
  const result = [];
  for (const target of required) {
    const indexes = await db.collection(target.collection).indexes().catch((error) => {
      if (error?.code === 26) return [];
      throw error;
    });
    const named = indexes.find((index) => index.name === target.name);
    const action = named && exact(named, target) ? "present"
      : named || indexes.some((index) => sameKey(index, target.field)) ? "blocked" : "create";
    result.push({ ...target, action });
  }
  return result;
}

async function counts(users) {
  const groups = async (field, legacy = false) => {
    const value = "$" + field;
    const rows = await users.aggregate([
      { $match: { $expr: { $eq: [{ $type: value }, "string"] } } },
      { $group: { _id: legacy ? { $toLower: { $trim: { input: value } } } : value, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 }, ...(legacy ? { _id: { $ne: "" } } : {}) } },
      { $count: "groups" },
    ]).toArray();
    return rows[0]?.groups ?? 0;
  };
  const invalid = (field) => users.countDocuments({ $expr: {
    $not: [{ $in: [{ $type: "$" + field }, ["string", "missing", "null"]] }],
  } });
  return {
    legacyEmailDuplicateGroups: await groups("email", true),
    verifiedEmailDuplicateGroups: await groups("verifiedEmailKey"),
    googleSubjectDuplicateGroups: await groups("googleSubject"),
    invalidIdentityFields: await invalid("verifiedEmailKey") + await invalid("googleSubject"),
  };
}

async function main() {
  const { values } = parseArgs({ options: {
    database: { type: "string" }, apply: { type: "boolean" }, approval: { type: "string" },
  } });
  if (!values.database || (values.apply ? !/^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$/.test(values.approval ?? "")
    : values.approval !== undefined)) {
    throw new Error("invalid_arguments");
  }
  const uri = process.env.MONGODB_URI;
  const database = /^mongodb(?:\+srv)?:\/\/[^/]+\/([^/?#]+)(?:[?#]|$)/.exec(uri ?? "")?.[1];
  if (!database || decodeURIComponent(database) !== values.database) throw new Error("explicit_database_mismatch");
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  try {
    await client.connect();
    const db = client.db(values.database);
    const users = db.collection("users");
    const observed = await counts(users);
    const planned = await plan(db);
    const blocked = observed.verifiedEmailDuplicateGroups > 0 || observed.googleSubjectDuplicateGroups > 0
      || observed.invalidIdentityFields > 0 || planned.some((index) => index.action === "blocked");
    console.log(JSON.stringify({ database: db.databaseName, mode: values.apply ? "apply" : "dry-run", ...observed,
      blocked, indexes: planned.map(({ collection, name, action }) => ({ collection, name, action })) }));
    if (blocked) throw new Error("profile_index_preflight_blocked");
    if (!values.apply) return;

    for (const { collection, field, name, options, action } of planned) {
      if (action === "create") await db.collection(collection).createIndex({ [field]: 1 }, { name, ...options });
    }
    const final = await plan(db);
    if (final.some((index) => index.action !== "present")) throw new Error("profile_index_postflight_failed");
    console.log(JSON.stringify({ indexesPresent: final.length }));
  } finally { await client.close(); }
}

try { await main(); }
catch (error) {
  const safe = ["invalid_arguments", "explicit_database_mismatch", "profile_index_preflight_blocked",
    "profile_index_postflight_failed"].includes(error?.message);
  console.error(JSON.stringify({ status: "failed", reason: safe ? error.message : "profile_index_operation_failed" }));
  process.exitCode = 1;
}

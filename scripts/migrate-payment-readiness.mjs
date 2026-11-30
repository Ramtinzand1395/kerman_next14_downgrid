import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { MongoClient } from "mongodb";
import { convertLegacyIndexes, inspectConversionSupport, planIndexes } from "./payment-readiness-indexes.mjs";
import { reviewOwnerTestCharges, validateChargeManifest } from "./reconcile-owner-wallet-test-charges.mjs";

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { database: { type: "string" }, apply: { type: "boolean" },
      approval: { type: "string" }, manifest: { type: "string" } },
  });
  const [operation] = positionals;
  if (positionals.length !== 1 || !["indexes", "charges"].includes(operation)
    || !values.database || (operation === "charges") !== Boolean(values.manifest)
    || (values.apply ? !/^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$/.test(values.approval ?? "") : values.approval !== undefined)) {
    throw new Error("usage: migrate-payment-readiness.mjs indexes|charges --database NAME [--manifest PRIVATE_FILE for charges] [--apply --approval APPROVED_CHANGE_ID]");
  }
  const uri = process.env.MONGODB_URI;
  const explicitDatabase = /^mongodb(?:\+srv)?:\/\/[^/]+\/([^/?#]+)(?:[?#]|$)/.exec(uri ?? "")?.[1];
  if (!explicitDatabase || decodeURIComponent(explicitDatabase) !== values.database) throw new Error("explicit_database_mismatch");
  const manifest = values.manifest ? JSON.parse(await readFile(values.manifest, "utf8")) : undefined;
  if (manifest) validateChargeManifest(manifest);
  const mode = values.apply ? "apply" : "dry-run";
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000, readPreference: "primary" });
  try {
    await client.connect();
    const db = client.db(values.database);
    const hello = await db.command({ hello: 1 });
    if (!hello.setName || hello.logicalSessionTimeoutMinutes == null) throw new Error("replica_set_required");
    if (operation === "indexes") {
      const indexes = await planIndexes(db);
      const conversions = indexes.filter(({ action }) => action === "convert");
      const conversionSupport = conversions.length ? await inspectConversionSupport(db.admin(), hello) : undefined;
      console.log(JSON.stringify({ mode, operation, indexes, conversionSupport }, null, 2));
      if (indexes.some((index) => index.action === "blocked")) throw new Error("index_preflight_blocked");
      if (conversionSupport && !conversionSupport.supported) throw new Error(conversionSupport.reason);
      if (values.apply) {
        await convertLegacyIndexes(db, conversions, values.approval);
        for (const { action, collection, key, options, name } of indexes) {
          if (action !== "create") continue;
          await db.collection(collection).createIndex(key, { ...options, name, writeConcern: { w: "majority" } });
          console.log(JSON.stringify({ collection, name, result: "ensured" }));
        }
        if ((await planIndexes(db)).some((index) => index.action !== "present")) throw new Error("index_postflight_failed");
      }
    } else {
      const counts = await client.withSession((session) => session.withTransaction(
        () => reviewOwnerTestCharges(db, manifest, { session, approval: values.approval }),
        { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } },
      ));
      console.log(JSON.stringify({ mode, operation, ...counts, updated: values.apply ? counts.eligible : 0 }));
    }
  } finally {
    await client.close();
  }
}

try {
  await main();
} catch (error) {
  // Driver messages may contain connection details or duplicate key values.
  const safe = error instanceof Error && /^(?:[a-z_]+|usage: .+)$/.test(error.message);
  console.error(JSON.stringify({ status: "failed", reason: safe ? error.message : "operation_failed",
    ...(Number.isInteger(error?.code) ? { code: error.code } : {}) }));
  process.exitCode = 1;
}

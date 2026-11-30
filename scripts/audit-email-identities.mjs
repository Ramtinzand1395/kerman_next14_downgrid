import { MongoClient } from "mongodb";

const uri = process.env.MONGODB_URI;
if (!uri) throw new Error("MONGODB_URI is required");
const client = new MongoClient(uri);
const apply = process.argv.includes("--apply");

try {
  await client.connect();
  const users = client.db().collection("users");
  const duplicateGroups = async (field, normalize = false) => {
    const value = "$" + field;
    const rows = await users.aggregate([
      { $match: { [field]: { $type: "string", $ne: "" } } },
      { $group: { _id: normalize ? { $toLower: { $trim: { input: value } } } : value, count: { $sum: 1 } } },
      { $match: { _id: { $ne: "" }, count: { $gt: 1 } } },
      { $count: "groups" },
    ], { allowDiskUse: true }).toArray();
    return rows[0]?.groups || 0;
  };
  const counts = {
    legacyEmailDuplicateGroups: await duplicateGroups("email", true),
    verifiedEmailDuplicateGroups: await duplicateGroups("verifiedEmailKey"),
    googleSubjectDuplicateGroups: await duplicateGroups("googleSubject"),
  };
  console.log(JSON.stringify({ database: client.db().databaseName, apply, ...counts }));
  if (apply) {
    if (counts.verifiedEmailDuplicateGroups || counts.googleSubjectDuplicateGroups) {
      throw new Error("Resolve verified identity conflicts before creating indexes");
    }
    for (const [field, name] of [
      ["verifiedEmailKey", "unique_verified_email_key"],
      ["googleSubject", "unique_google_subject"],
    ]) {
      await users.createIndex({ [field]: 1 }, {
        name, unique: true, partialFilterExpression: { [field]: { $type: "string" } },
      });
    }
  }
} finally {
  await client.close();
}

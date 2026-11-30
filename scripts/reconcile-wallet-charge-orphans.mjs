import { MongoClient } from "mongodb";

if (process.argv.length > 2) throw new Error("This command only supports dry-run");
const uri = process.env.MONGODB_URI;
if (!uri) throw new Error("MONGODB_URI is required");
const client = new MongoClient(uri);
try {
  await client.connect();
  const db = client.db();
  const cutoff = new Date(Date.now() - 24 * 60 * 60_000);
  const groups = await db.collection("wallettransactions").aggregate([
    { $match: { type: "charge", status: "pending", updatedAt: { $lt: cutoff } } },
    { $lookup: {
      from: "temppayments",
      localField: "_id",
      foreignField: "walletTransaction",
      pipeline: [{ $match: { purpose: "wallet_charge" } }, { $limit: 1 }, { $project: { _id: 1 } }],
      as: "payment",
    } },
    { $match: { "payment.0": { $exists: false } } },
    { $group: {
      _id: { $cond: [
        { $ne: [{ $ifNull: ["$gateway.authority", ""] }, ""] },
        "manualReviewAuthorityPresent",
        { $cond: [
          { $eq: [{ $type: "$chargeInitiation.merchantFingerprint" }, "string"] },
          "expiredInitiationWithoutAuthority",
          "legacyPendingWithoutAuthority",
        ] },
      ] },
      count: { $sum: 1 },
    } },
  ]).toArray();
  console.log(JSON.stringify({ mode: "dry-run", database: db.databaseName, cutoff, counts: Object.fromEntries(groups.map(({ _id, count }) => [_id, count])) }));
} finally {
  await client.close();
}

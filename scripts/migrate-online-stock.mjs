import { parseArgs } from "node:util";
import { MongoClient } from "mongodb";
import { productOnlineStockExpression } from "../lib/product-inventory.ts";

const { values } = parseArgs({
  options: { db: { type: "string" }, "dry-run": { type: "boolean" }, apply: { type: "boolean" } },
});
const uri = process.env.MONGODB_URI?.trim();
if (!uri || !values.db || (values.apply && values["dry-run"])) {
  throw new Error("Usage: set MONGODB_URI and run node scripts/migrate-online-stock.mjs --db DATABASE [--dry-run | --apply]");
}

const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
const missingStock = {
  isDigital: { $ne: true },
  isOnlineGame: { $ne: true },
  $or: [
    { onlineStock: { $exists: false } },
    { productType: "multi", variants: { $elemMatch: { onlineStock: { $exists: false } } } },
  ],
};

try {
  const products = client.db(values.db).collection("products");
  const candidates = await products.countDocuments(missingStock);
  if (!values.apply) {
    console.log(JSON.stringify({ database: values.db, mode: "dry-run", candidates }));
  } else {
    const result = await products.updateMany(missingStock, [
      { $set: {
        variants: {
          $cond: [
            { $eq: ["$productType", "multi"] },
            { $map: {
              input: { $ifNull: ["$variants", []] },
              as: "variant",
              in: { $cond: [
                { $eq: [{ $type: "$$variant.onlineStock" }, "missing"] },
                { $mergeObjects: ["$$variant", { onlineStock: { $ifNull: ["$$variant.stock", 0] } }] },
                "$$variant",
              ] },
            } },
            { $cond: [{ $eq: [{ $type: "$variants" }, "missing"] }, "$$REMOVE", "$variants"] },
          ],
        },
      } },
      { $set: {
        onlineStock: { $cond: [
          { $eq: [{ $type: "$onlineStock" }, "missing"] },
          productOnlineStockExpression(),
          "$onlineStock",
        ] },
      } },
    ]);
    console.log(JSON.stringify({ database: values.db, mode: "apply", candidates, matched: result.matchedCount, updated: result.modifiedCount }));
  }
} finally {
  await client.close();
}

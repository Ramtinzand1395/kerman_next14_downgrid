import { parseArgs } from "node:util";
import { MongoClient } from "mongodb";
import { productWarehouseStockExpression } from "../lib/product-inventory.ts";

const { values } = parseArgs({
  options: { db: { type: "string" }, "dry-run": { type: "boolean" }, apply: { type: "boolean" } },
});
const uri = process.env.MONGODB_URI?.trim();
if (!uri || !values.db || (values.apply && values["dry-run"])) {
  throw new Error("Usage: set MONGODB_URI and run node scripts/migrate-store-stock.mjs --db DATABASE [--dry-run | --apply]");
}

const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
const missingStock = {
  isDigital: { $ne: true },
  isOnlineGame: { $ne: true },
  $or: [
    { storeStock: { $exists: false } },
    { productType: "multi", variants: { $elemMatch: { storeStock: { $exists: false } } } },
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
                { $eq: [{ $type: "$$variant.storeStock" }, "missing"] },
                { $mergeObjects: ["$$variant", { storeStock: { $ifNull: ["$$variant.stock", 0] } }] },
                "$$variant",
              ] },
            } },
            { $cond: [{ $eq: [{ $type: "$variants" }, "missing"] }, "$$REMOVE", "$variants"] },
          ],
        },
      } },
      { $set: {
        storeStock: { $cond: [
          { $eq: [{ $type: "$storeStock" }, "missing"] },
          productWarehouseStockExpression(),
          "$storeStock",
        ] },
      } },
    ]);
    console.log(JSON.stringify({ database: values.db, mode: "apply", candidates, matched: result.matchedCount, updated: result.modifiedCount }));
  }
} finally {
  await client.close();
}

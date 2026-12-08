import { MongoClient } from "mongodb";
import { normalizeCatalogIdentity } from "../lib/pos/catalog-identities.ts";
import {
  BARCODE_COUNTER_ID,
  BARCODE_MAX_SEQUENCE,
  barcodeSequence,
  formatInternalBarcode,
  isBarcodeEligible,
} from "../lib/pos/barcode-format.ts";

const projection = {
  barcode: 1, productType: 1, deletedAt: 1, isDigital: 1, isOnlineGame: 1,
  "variants._id": 1, "variants.barcode": 1, "variants.isActive": 1,
};

export async function inspectBarcodes(db, options = {}) {
  const ownersByBarcode = new Map();
  const existingKatNumbers = new Set();
  let physicalProductsWithoutBarcode = 0;
  let activeVariantsWithoutBarcode = 0;
  let existingFactoryBarcodes = 0;
  let highWater = 0;

  function record(raw, productId, variantId = null) {
    const normalizedBarcode = normalizeCatalogIdentity(raw);
    if (!normalizedBarcode) return false;
    const sequence = barcodeSequence(raw);
    if (sequence === null) existingFactoryBarcodes++;
    else {
      existingKatNumbers.add(sequence);
      highWater = Math.max(highWater, sequence);
    }
    const identity = {
      normalizedBarcode, barcode: raw.trim(), productId, variantId,
      barcodeType: sequence === null ? "factory" : "internal",
    };
    const owners = ownersByBarcode.get(normalizedBarcode) ?? [];
    owners.push(identity);
    ownersByBarcode.set(normalizedBarcode, owners);
    return true;
  }

  for await (const product of db.collection("products").find({}, { projection, ...options })) {
    const eligible = !product.deletedAt && isBarcodeEligible(product);
    const parentHasBarcode = record(product.barcode, product._id);
    if (eligible && product.productType !== "multi" && !parentHasBarcode) {
      physicalProductsWithoutBarcode++;
    }
    for (const variant of product.variants ?? []) {
      const hasBarcode = record(variant.barcode, product._id, variant._id);
      if (eligible && product.productType === "multi" && variant.isActive !== false && !hasBarcode) {
        activeVariantsWithoutBarcode++;
      }
    }
  }

  const identities = [...ownersByBarcode.values()].flat();
  const duplicates = [...ownersByBarcode]
    .filter(([, owners]) => owners.length > 1)
    .map(([normalizedBarcode, owners]) => ({ normalizedBarcode, owners }));
  const counter = await db.collection("barcodecounters").findOne({ _id: BARCODE_COUNTER_ID }, options);
  highWater = Math.max(highWater, counter?.value ?? 0);

  return {
    identities,
    highWater,
    report: {
      physicalProductsWithoutBarcode,
      activeVariantsWithoutBarcode,
      existingFactoryBarcodes,
      duplicates,
      existingKatNumbers: [...existingKatNumbers].sort((a, b) => a - b).map(formatInternalBarcode),
      nextAvailableBarcode: highWater < BARCODE_MAX_SEQUENCE ? formatInternalBarcode(highWater + 1) : null,
    },
  };
}

async function initializeRegistry(uri) {
  const { default: mongoose } = await import("mongoose");
  const { default: BarcodeCounter } = await import("../model/BarcodeCounter.ts");
  const { default: BarcodeIdentity } = await import("../model/BarcodeIdentity.ts");
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  try {
    await BarcodeIdentity.createIndexes();
    await mongoose.connection.transaction(async (session) => {
      if (await BarcodeCounter.exists({ _id: BARCODE_COUNTER_ID }).session(session)) return;
      const { identities, highWater, report } = await inspectBarcodes(mongoose.connection.db, { session });
      if (report.duplicates.length) throw new Error("Duplicate barcodes");
      if (identities.length) await BarcodeIdentity.insertMany(identities, { session });
      await BarcodeCounter.create([{ _id: BARCODE_COUNTER_ID, value: highWater }], { session });
    }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
  } finally {
    await mongoose.disconnect();
  }
}

async function main() {
  const uri = process.env.BARCODE_AUDIT_MONGODB_URI ?? process.env.MONGODB_URI;
  if (!uri) throw new Error("Missing MongoDB configuration");
  const mode = process.argv[2] ?? "--dry-run";
  if (process.argv.length > 3 || !["--dry-run", "--initialize"].includes(mode)) throw new Error("Invalid mode");

  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  try {
    const { report } = await inspectBarcodes(client.db());
    console.log(JSON.stringify({ mode, ...report }, null, 2));
    if (report.duplicates.length) {
      process.exitCode = 2;
      return;
    }
  } finally {
    await client.close();
  }
  if (mode === "--initialize") {
    await initializeRegistry(uri);
    console.log("Barcode registry initialized.");
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error("Barcode audit failed:", error.name);
    process.exitCode = 1;
  });
}

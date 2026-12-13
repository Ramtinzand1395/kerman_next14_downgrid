import test from "node:test";
import assert from "node:assert/strict";
import { adjustInventory, getOnlineStock, toPublicInventory } from "./lib/product-inventory.ts";

test("a store sale zeros only the matching website variant and store restocking does not re-enable it", () => {
  const sold = { stock: 5, storeStock: 1, warehouseStock: 7 };
  const sibling = { stock: 3, storeStock: 2, warehouseStock: 8 };
  const product = { productType: "multi", variants: [sold, sibling] };
  assert.equal(adjustInventory(product, sold, -1, "warehouse"), true);
  assert.deepEqual(sold, { stock: 0, storeStock: 0, warehouseStock: 7 });
  assert.deepEqual(sibling, { stock: 3, storeStock: 2, warehouseStock: 8 });
  assert.equal(adjustInventory(product, sold, -1, "online"), false);
  assert.equal(adjustInventory(product, sold, 2, "warehouse"), true);
  assert.equal(sold.stock, 0);
});

test("legacy positive online stock is hidden with empty store stock and digital stock is independent", () => {
  const physical = { stock: 4, storeStock: 0 };
  const digital = { ...physical, isDigital: true };
  assert.equal(toPublicInventory(physical).stock, 0);
  assert.equal(adjustInventory(physical, physical, 1, "warehouse"), true);
  assert.equal(getOnlineStock(physical), 0);
  assert.equal(adjustInventory(digital, digital, -1, "online"), true);
  assert.deepEqual(digital, { stock: 3, storeStock: 0, isDigital: true });
});

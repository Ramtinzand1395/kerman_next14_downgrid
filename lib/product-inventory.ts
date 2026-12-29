export type Stock = { stock?: number | null; storeStock?: number | null };
type ProductInventory = Stock & {
  productType?: string | null;
  isDigital?: boolean;
  isOnlineGame?: boolean;
  condition?: string | null;
  variants?: readonly (Stock & { isActive?: boolean })[] | null;
};

export function tracksStoreStock(product: ProductInventory) {
  return !product.isDigital && !product.isOnlineGame;
}

export function getOnlineStock(product: ProductInventory, item: Stock = product) {
  if (tracksStoreStock(product) && item.storeStock === 0) return 0;
  return item.stock ?? 0;
}

export function enforceOnlineStock(product: ProductInventory, item: Stock = product) {
  item.stock = getOnlineStock(product, item);
}

export function getStoreStock(product: ProductInventory, item: Stock = product) {
  if (!tracksStoreStock(product)) return item.stock ?? 0;
  return item.storeStock ?? (product.condition === "used" ? 0 : item.stock ?? 0);
}

export function getProductOnlineStock(product: ProductInventory) {
  return product.productType === "multi"
    ? (product.variants ?? []).reduce((total, item) =>
        item.isActive === false ? total : total + getOnlineStock(product, item), 0)
    : getOnlineStock(product);
}

export function getProductWarehouseStock(product: ProductInventory) {
  return product.productType === "multi"
    ? (product.variants ?? []).reduce((total, item) => total + getStoreStock(product, item), 0)
    : getStoreStock(product);
}

// Keep the public stock contract while removing the warehouse count from each record.
export function toPublicInventory<T extends ProductInventory>(product: T & { onlineStock?: unknown }) {
  const { onlineStock: _oldOnlineStock, storeStock: _storeStock, variants, ...data } = product;
  return {
    ...data,
    stock: getProductOnlineStock(product),
    ...(variants == null ? {} : {
      variants: variants.map((item: Stock & { onlineStock?: unknown }) => {
        const { storeStock: _variantStoreStock, onlineStock: _oldVariantOnlineStock, ...variant } = item;
        return { ...variant, stock: getOnlineStock(product, item) };
      }),
    }),
  };
}

// Update the selected line inside the transaction that also writes the order or POS sale.
export function adjustInventory(
  product: ProductInventory,
  item: Stock,
  delta: number,
  channel: "online" | "warehouse",
  required = Math.max(0, -delta),
) {
  const store = getStoreStock(product, item);
  const separate = tracksStoreStock(product);
  const field = separate && channel === "warehouse" ? "storeStock" : "stock";
  const previous = field === "storeStock" ? store : getOnlineStock(product, item);
  const next = previous + delta;
  if (!Number.isSafeInteger(next) || next < 0 || previous < Math.max(required, -delta)) return false;

  // Freeze the legacy fallback before changing the website count.
  if (separate && field === "stock" && item.storeStock == null) item.storeStock = store;
  if (field === "storeStock" && store === 0) enforceOnlineStock(product, item);
  item[field] = next;
  enforceOnlineStock(product, item);
  return true;
}

export function onlineStockExpression(path = "$") {
  return { $cond: [{ $and: [
    { $ne: ["$isDigital", true] }, { $ne: ["$isOnlineGame", true] }, { $eq: [`${path}storeStock`, 0] },
  ] }, 0, { $ifNull: [`${path}stock`, 0] }] };
}

function storeStockExpression(path = "$") {
  const stock = { $ifNull: [`${path}stock`, 0] };
  return {
    $cond: [
      { $or: [{ $eq: ["$isDigital", true] }, { $eq: ["$isOnlineGame", true] }] },
      stock,
      { $ifNull: [`${path}storeStock`, { $cond: [{ $eq: ["$condition", "used"] }, 0, stock] }] },
    ],
  };
}

export function productOnlineStockExpression() {
  return {
    $cond: [
      { $eq: ["$productType", "multi"] },
      { $sum: { $map: {
        input: { $ifNull: ["$variants", []] },
        as: "variant",
        in: { $cond: [{ $ne: ["$$variant.isActive", false] }, onlineStockExpression("$$variant."), 0] },
      } } },
      onlineStockExpression(),
    ],
  };
}

export function productWarehouseStockExpression() {
  return { $cond: [
    { $eq: ["$productType", "multi"] },
    { $sum: { $map: { input: { $ifNull: ["$variants", []] }, as: "variant", in: storeStockExpression("$$variant.") } } },
    storeStockExpression(),
  ] };
}

// Admin reports use recorded shop counts only. Unset inventory is unknown.
export function recordedStoreUnits(product: ProductInventory): number | null {
  if (product.productType !== "multi") return product.storeStock ?? null;
  const variants = product.variants ?? [];
  if (!variants.length || variants.some(item => item.storeStock == null)) return null;
  return variants.reduce((sum, item) => sum + (item.storeStock ?? 0), 0);
}

export function recordedStoreUnitsExpression() {
  const values = { $ifNull: ["$variants", []] };
  return {
    $cond: [
      { $eq: ["$productType", "multi"] },
      { $cond: [
        { $and: [
          { $gt: [{ $size: values }, 0] },
          { $allElementsTrue: [{ $map: {
            input: values, as: "variant", in: { $isNumber: "$$variant.storeStock" },
          } }] },
        ] },
        { $sum: "$variants.storeStock" },
        null,
      ] },
      { $ifNull: ["$storeStock", null] },
    ],
  };
}

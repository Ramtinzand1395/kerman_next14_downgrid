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
  return item.stock ?? 0;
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
      variants: variants.map(({
        storeStock: _variantStoreStock, onlineStock: _oldVariantOnlineStock, ...variant
      }: Stock & { onlineStock?: unknown }) => variant),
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
  const previous = field === "storeStock" ? store : item.stock ?? 0;
  const next = previous + delta;
  if (!Number.isSafeInteger(next) || next < 0 || previous < Math.max(required, -delta)) return false;

  // Freeze the legacy fallback before changing the website count.
  if (separate && field === "stock" && item.storeStock == null) item.storeStock = store;
  item[field] = next;
  return true;
}

export function onlineStockExpression(path = "$") {
  return { $ifNull: [`${path}stock`, 0] };
}

function storeStockExpression(path = "$") {
  const stock = onlineStockExpression(path);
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

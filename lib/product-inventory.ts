export type Stock = { stock?: number | null; onlineStock?: number | null };
type ProductInventory = Stock & {
  productType?: string | null;
  isDigital?: boolean;
  isOnlineGame?: boolean;
  variants?: readonly (Stock & { isActive?: boolean })[] | null;
};

export function usesOnlineStock(product: ProductInventory) {
  return !product.isDigital && !product.isOnlineGame;
}

export function getOnlineStock(product: ProductInventory, item: Stock = product) {
  const warehouse = item.stock ?? 0;
  return usesOnlineStock(product) ? Math.min(warehouse, item.onlineStock ?? warehouse) : warehouse;
}

export function getProductOnlineStock(product: ProductInventory) {
  return product.productType === "multi"
    ? (product.variants ?? []).reduce((total, item) =>
        item.isActive === false ? total : total + getOnlineStock(product, item), 0)
    : getOnlineStock(product);
}

export function getProductWarehouseStock(product: ProductInventory) {
  return product.productType === "multi"
    ? (product.variants ?? []).reduce((total, item) => total + (item.stock ?? 0), 0)
    : product.stock ?? 0;
}

// Keep the public stock contract while removing the warehouse count from each record.
export function toPublicInventory<T extends ProductInventory>(product: T) {
  const { onlineStock: _onlineStock, variants, ...data } = product;
  return {
    ...data,
    stock: getProductOnlineStock(product),
    ...(variants == null ? {} : {
      variants: variants.map(({ onlineStock, ...variant }) => ({
        ...variant,
        stock: getOnlineStock(product, { stock: variant.stock, onlineStock }),
      })),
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
  const warehouse = item.stock ?? 0;
  const online = getOnlineStock(product, item);
  const nextWarehouse = warehouse + delta;
  if (!Number.isSafeInteger(nextWarehouse) || nextWarehouse < 0 ||
      (channel === "online" ? online : warehouse) < Math.max(required, -delta)) return false;

  if (usesOnlineStock(product)) {
    item.onlineStock = channel === "online" ? online + delta : Math.min(online, nextWarehouse);
  }
  item.stock = nextWarehouse;
  return true;
}

export function onlineStockExpression(path = "$") {
  const stock = { $ifNull: [`${path}stock`, 0] };
  return {
    $cond: [
      { $or: [{ $eq: ["$isDigital", true] }, { $eq: ["$isOnlineGame", true] }] },
      stock,
      { $min: [stock, { $ifNull: [`${path}onlineStock`, stock] }] },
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
    { $sum: "$variants.stock" },
    { $ifNull: ["$stock", 0] },
  ] };
}

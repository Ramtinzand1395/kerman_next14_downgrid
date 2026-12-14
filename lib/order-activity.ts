export const orderActivitySort = { updatedAt: -1, createdAt: -1, _id: -1 } as const;

type OrderActivity = { updatedAt?: Date | string | null; createdAt?: Date | string | null };

function activityTime(order: OrderActivity) {
  const updated = order.updatedAt ? new Date(order.updatedAt).getTime() : Number.NaN;
  if (Number.isFinite(updated)) return updated;
  const created = order.createdAt ? new Date(order.createdAt).getTime() : Number.NaN;
  return Number.isFinite(created) ? created : 0;
}

export function newestOrderActivityFirst(first: OrderActivity, second: OrderActivity) {
  return activityTime(second) - activityTime(first);
}

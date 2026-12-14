import type { CourierStatus } from "../../types/appointments.ts";

export const COURIER_ACTION_STATUSES = ["scheduled", "assigned", "picked_up", "at_store", "returning", "delivered", "cancelled"] as const;

export const COURIER_TRANSITIONS: Record<CourierStatus, CourierStatus[]> = {
  pending: ["scheduled", "cancelled"],
  scheduled: ["assigned", "cancelled"],
  assigned: ["picked_up", "cancelled"],
  picked_up: ["at_store", "cancelled"],
  at_store: ["return_ready", "cancelled"],
  return_ready: ["returning"],
  returning: ["delivered"],
  delivered: [],
  cancelled: [],
};

export function canCourierTransition(from: CourierStatus, to: CourierStatus): boolean {
  return from === to || (COURIER_TRANSITIONS[from]?.includes(to) ?? false);
}

type CourierOrder = {
  status: string;
  fulfillment?: string;
  courier?: { status?: CourierStatus | string } | null;
  courierSummary?: { status?: CourierStatus | string } | null;
  storeOrderRegisteredAt?: unknown;
  payment?: { status?: string } | null;
  pricing?: { known?: boolean; finalAmount?: number | null } | null;
  serviceType?: string;
};

const closedStatuses = ["cancelled", "rejected", "no_show"];
export const payableServiceStages = {
  $or: [
    { status: "completed" },
    { status: "confirmed", fulfillment: "courier", "courier.status": { $in: ["return_ready", "returning"] } },
  ],
};

export function serviceAmountFinalized(item: CourierOrder) {
  const courier = item.courierSummary?.status ?? item.courier?.status;
  return item.status === "completed" || (item.status === "confirmed" && item.fulfillment === "courier" &&
    (courier === "return_ready" || courier === "returning"));
}

export function servicePaymentSettled(item: CourierOrder) {
  return item.payment?.status === "paid" || (serviceAmountFinalized(item) && item.pricing?.known === true &&
    item.pricing.finalAmount === 0);
}

export function courierStatusAfterService(current: CourierStatus, serviceStatus: string): CourierStatus {
  if (current === "delivered" || current === "cancelled") return current;
  if (closedStatuses.includes(serviceStatus)) return "cancelled";
  // Older records could become completed before the return journey.
  if (serviceStatus === "completed" && current !== "returning" && current !== "return_ready") return "return_ready";
  return current;
}

export function courierWorkflow(item: CourierOrder) {
  const raw = item.courierSummary?.status ?? item.courier?.status;
  if (item.fulfillment !== "courier" || !raw || closedStatuses.includes(item.status) || raw === "cancelled") return null;
  const courier = courierStatusAfterService(raw as CourierStatus, item.status);
  const finalized = serviceAmountFinalized(item);
  const settled = servicePaymentSettled(item);
  const delivered = courier === "delivered";
  const returned = courier === "returning" || delivered;
  const arrived = courier === "at_store" || finalized || returned;
  const pickedUp = courier === "picked_up" || arrived;
  const dispatched = courier === "assigned" || pickedUp;
  const stages = [
    { label: "تأیید درخواست", done: item.status !== "pending" },
    { label: "هماهنگی پیک", done: courier !== "pending" },
    { label: "حرکت پیک به سمت مشتری", done: dispatched },
    { label: "دریافت دستگاه از مشتری", done: pickedUp },
    { label: "تحویل دستگاه به فروشگاه", done: arrived },
    { label: "ثبت سفارش در فروشگاه", done: Boolean(item.storeOrderRegisteredAt) || finalized },
    { label: item.serviceType === "repair" ? "تعمیرات و تأیید مبلغ نهایی" : "نصب بازی و تأیید مبلغ نهایی", done: finalized },
    { label: "پرداخت", done: settled || delivered },
    { label: "ارسال دستگاه به مشتری", done: returned },
    { label: "تحویل و تکمیل سفارش", done: delivered && item.status === "completed" },
  ];
  const current = stages.findIndex((stage) => !stage.done);
  const action: CourierStatus | undefined = item.status === "pending" ? undefined
    : courier === "pending" && item.pricing?.known ? "scheduled"
    : courier === "scheduled" && item.pricing?.known ? "assigned"
    : courier === "assigned" ? "picked_up"
    : courier === "picked_up" ? "at_store"
    : courier === "return_ready" && settled ? "returning"
    : courier === "returning" && settled ? "delivered"
    : undefined;
  return { stages, current, action, courier, finalized, settled };
}

// Historical status display helpers for existing integrations.
export const COURIER_RETURN_DELIVERY_STAGES = [
  { status: "assigned", label: "حرکت از فروشگاه به سمت مشتری" },
  { status: "at_store", label: "تحویل دستگاه به مغازه" },
  { status: "returning", label: "حرکت به سمت مشتری پس از خدمات" },
] as const;

export function courierReturnDeliveryProgress(status: CourierStatus): 0 | 1 | 2 | 3 {
  if (status === "delivered" || status === "returning") return 3;
  if (["at_store", "return_ready"].includes(status)) return 2;
  if (["assigned", "picked_up"].includes(status)) return 1;
  return 0;
}

import Order from "@/model/Order";
import Appointment from "@/model/Appointment";
import DeliveryReview from "@/model/DeliveryReview";
import type { DeliveryReviewSlot, DeliverySource } from "@/lib/review-status";

const deliveredProduct = { status: "delivered", "shipping.method": "kerman_local" };
const deliveredAppointment = { status: "completed", fulfillment: "courier", "courier.status": "delivered" };

export async function reviewableDelivery(source: DeliverySource, target: string, user: string) {
  if (source === "order") {
    const order = await Order.findOne({ _id: target, user, ...deliveredProduct })
      .select("trackingCode invoiceNumber buyerSnapshot.name shipping.courierName").lean();
    return order && {
      kind: "product" as const, orderNumber: order.trackingCode || order.invoiceNumber || target,
      customerName: order.buyerSnapshot?.name, courierName: order.shipping?.courierName,
    };
  }
  const appointment = await Appointment.findOne({ _id: target, user, ...deliveredAppointment })
    .select("trackingCode serviceType customerName courier.courierName").lean();
  if (!appointment) return null;
  const serviceType = appointment.serviceType;
  return {
    kind: serviceType === "game_install" || serviceType === "repair" ? serviceType : "other" as const,
    orderNumber: appointment.trackingCode || target, customerName: appointment.customerName,
    courierName: (appointment.courier as { courierName?: string } | null)?.courierName,
  };
}

export async function deliveryReviewSlots(source: DeliverySource, user: string, ids: string[]) {
  const slots = new Map<string, DeliveryReviewSlot>();
  if (!ids.length) return slots;
  const query = { _id: { $in: ids }, user };
  const eligible = source === "order"
    ? await Order.find({ ...query, ...deliveredProduct }).distinct("_id")
    : await Appointment.find({ ...query, ...deliveredAppointment }).distinct("_id");
  if (!eligible.length) return slots;
  const existing = await DeliveryReview.find({ user, source, target: { $in: eligible } })
    .select("target text rating criteria status rejectionReason").lean();
  for (const id of eligible) slots.set(String(id), { review: null });
  for (const { target, text, rating, criteria, status, rejectionReason } of existing) {
    slots.set(String(target), { review: { text, rating, criteria, status, rejectionReason } });
  }
  return slots;
}

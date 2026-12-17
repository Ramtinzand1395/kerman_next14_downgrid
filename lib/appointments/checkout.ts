import type { ClientSession, Types } from "mongoose";
import { serviceAmountFinalized } from "./courier-policy";
import Appointment from "@/model/Appointment";
import type { priceCheckout } from "@/lib/checkout-pricing";
import { createStoreIdentitySnapshot } from "@/lib/storeIdentity";

export function findCheckoutAppointment(id: string, user: string, session?: ClientSession) {
  return Appointment.findOne({ _id: id, user, reservationFinalizedAt: { $ne: null } })
    .session(session ?? null).lean();
}

export function isPayableAppointment(appointment: Awaited<ReturnType<typeof findCheckoutAppointment>>) {
  const amount = appointment?.pricing?.finalAmount;
  return Boolean(appointment && appointment.fulfillment !== "in_store" && serviceAmountFinalized(appointment) && appointment.pricing?.known
    && Number.isSafeInteger(amount) && amount > 0 && Number.isSafeInteger(amount * 10));
}

export function servicePaymentSnapshot(
  appointment: NonNullable<Awaited<ReturnType<typeof findCheckoutAppointment>>>,
): Awaited<ReturnType<typeof priceCheckout>> {
  const pricing = appointment.pricing;
  const shipping = pricing.shippingFinalAmount ?? 0;
  // The final amount already includes the net courier fee and any visit rewards.
  return {
    items: [],
    couponItems: [],
    finalPrice: pricing.finalAmount,
    totalPrice: pricing.finalAmount - shipping,
    shippingCost: shipping,
    shippingPaymentType: "PREPAID",
    couponCode: null,
    couponDiscount: 0,
    address: undefined,
    addressSnapshot: undefined,
    shipping: undefined,
    spinShippingRewardId: undefined,
    appointmentShippingDiscount: undefined,
    appointmentShippingReason: undefined,
    buyerSnapshot: { name: appointment.customerName, mobile: appointment.phone },
    sellerSnapshot: createStoreIdentitySnapshot(),
  };
}

export const servicePaymentLock = (id: Types.ObjectId | string, user: Types.ObjectId | string, attempt: Types.ObjectId) => ({
  _id: id, user, "payment.checkoutAttempt": attempt, "payment.status": "pending",
});

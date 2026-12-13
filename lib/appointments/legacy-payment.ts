import Appointment from "@/model/Appointment";
import { callWalletGateway } from "@/lib/loyalty/wallet-zarinpal";

export async function reconcileLegacyAppointmentPayment(appointment: {
  _id: unknown;
  payment: { authority?: string; amount?: number; startedAt?: Date | null };
}) {
  const { authority, amount } = appointment.payment;
  const merchant = process.env.ZARINPAL_MERCHANT_ID?.trim();
  if (!authority || !merchant || typeof amount !== "number" || !Number.isSafeInteger(amount * 10) || amount <= 0) return;
  const result = await callWalletGateway("verify", { merchant_id: merchant, authority, amount: amount * 10 }).catch(() => null);
  if (!result || result.status >= 500) return;
  const filter = { _id: appointment._id, "payment.authority": authority, "payment.checkoutAttempt": null, "payment.status": "pending" };
  if (result.ok && (result.code === 100 || result.code === 101) && result.code === result.data?.code &&
      (result.data.amount === undefined || result.data.amount === amount * 10)) {
    await Appointment.updateOne(filter, { $set: { "payment.status": "paid", "payment.paidAt": new Date(),
      ...(result.data.ref_id ? { "payment.refId": String(result.data.ref_id) } : {}) } });
  } else if (result.code === -54) {
    await Appointment.updateOne(filter, {
      $set: { "payment.status": "failed" },
      $push: { legacyPaymentHistory: { authority, amount, gatewayCode: result.code, checkedAt: new Date() } },
    });
  }
}

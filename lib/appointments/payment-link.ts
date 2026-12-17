import dbConnect from "@/lib/mongodb";
import { getSiteUrl } from "@/lib/baseUrl";
import { serviceCheckoutPath } from "@/lib/profileRoutes";
import { isPayableAppointment } from "./checkout";
import Appointment from "@/model/Appointment";

type PaymentResult = { url: string } | { error: string; status: number };

export async function createAppointmentPaymentLink(id: string, userId?: string): Promise<PaymentResult> {
  if (!/^[a-f0-9]{24}$/i.test(id)) return { error: "شناسه درخواست نامعتبر است", status: 422 };
  await dbConnect();
  const current = await Appointment.findOne({
    _id: id, reservationFinalizedAt: { $ne: null }, ...(userId ? { user: userId } : {}),
  }).lean();
  if (!current) return { error: "درخواست پیدا نشد", status: 404 };
  if (current.payment?.status === "paid") return { error: "این درخواست قبلاً پرداخت شده است", status: 409 };
  if (current.fulfillment === "in_store") return { error: "پرداخت این سفارش هنگام تحویل حضوری ثبت می‌شود.", status: 409 };
  if (!isPayableAppointment(current)) return { error: "ابتدا خدمات را تکمیل و مبلغ نهایی را ثبت کنید", status: 409 };
  return { url: new URL(serviceCheckoutPath(String(current._id)), getSiteUrl()).toString() };
}

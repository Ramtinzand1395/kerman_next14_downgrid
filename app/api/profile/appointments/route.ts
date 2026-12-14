import { orderActivitySort } from "@/lib/order-activity";
import { NextResponse } from "next/server";
import User from "@/model/User";
import { normalizeAppointmentPhone } from "@/lib/appointments/wizard-validation";
import Appointment from "@/model/Appointment";
import { requireUser } from "@/lib/loyalty/api";
import { appointmentCreateSchema, appointmentUserUpdateSchema } from "@/validations/appointment.validation";
import { createAppointment, cancelAppointment, rescheduleAppointment } from "@/lib/appointments/service";
import { stripHtmlTags } from "@/helpers/stripHtmlTags";
import { customerServiceReviews } from "@/lib/service-reviews";
import { deliveryReviewSlots } from "@/lib/delivery-reviews";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const auth = await requireUser();
  if ("error" in auth) return auth.error;
  const appointments = await Appointment.find({ user: auth.userId })
    .populate("selectedReward")
    .sort(orderActivitySort)
    .lean();
  const completed = appointments.filter((appointment) => appointment.status === "completed" && (appointment.fulfillment !== "courier" || appointment.courier?.status === "delivered"));
  const [slots, serviceReviews] = await Promise.all([
    deliveryReviewSlots("appointment", auth.userId, completed
      .filter((appointment) => appointment.fulfillment === "courier" && appointment.courier?.status === "delivered")
      .map((appointment) => String(appointment._id))),
    completed.length ? customerServiceReviews(auth.userId, completed.map((appointment) => String(appointment._id))) : [],
  ]);
  const reviewableIds = new Set(completed.map((appointment) => String(appointment._id)));
  const reviewsByAppointment = new Map(serviceReviews.map(({ appointment, ...review }) => [String(appointment), review]));
  return NextResponse.json({ appointments: appointments.map((appointment) => ({
    ...appointment, deliveryReview: slots.get(String(appointment._id)),
    serviceReview: reviewableIds.has(String(appointment._id)) ? reviewsByAppointment.get(String(appointment._id)) ?? null : undefined,
  })) }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: Request) {
  const auth = await requireUser();
  if ("error" in auth) return auth.error;
  const user = await User.findById(auth.userId).select("username mobile").lean();
  if (!user) return NextResponse.json({ error: "حساب کاربری یافت نشد؛ دوباره وارد شوید." }, { status: 401 });
  const body = await req.json().catch(() => null);
  const contact = {
    customerName: stripHtmlTags(String(user.username || "کاربر")).trim() || "کاربر",
    phone: normalizeAppointmentPhone(String(user.mobile || "")),
  };
  if (!/^09\d{9}$/.test(contact.phone)) {
    return NextResponse.json({ error: "شماره حساب کاربری معتبر نیست؛ اطلاعات حساب را بررسی کنید." }, { status: 422 });
  }
  const parsed = appointmentCreateSchema.safeParse(body && typeof body === "object" ? {
    ...body, ...contact,
    ...(body.fulfillment === "courier" ? { recipientName: contact.customerName, recipientPhone: contact.phone } : {}),
  } : body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || "اطلاعات نوبت نامعتبر است." }, { status: 422 });
  }
  const headerKey = req.headers.get("Idempotency-Key")?.trim();
  if (headerKey && headerKey !== parsed.data.clientRequestKey) {
    return NextResponse.json({ error: "کلید ثبت تکراری هدر و بدنه یکسان نیست." }, { status: 400 });
  }
  const result = await createAppointment(auth.userId, {
    ...parsed.data,
    customerName: stripHtmlTags(parsed.data.customerName),
    description: stripHtmlTags(parsed.data.description),
    ...(parsed.data.fulfillment === "courier" && parsed.data.recipientName
      ? { recipientName: stripHtmlTags(parsed.data.recipientName) }
      : {}),
  });
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(result, { status: result.reused ? 200 : 201 });
}

export async function PATCH(req: Request) {
  const auth = await requireUser();
  if ("error" in auth) return auth.error;
  const parsed = appointmentUserUpdateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "درخواست نامعتبر است." }, { status: 422 });
  const result =
    parsed.data.action === "cancel"
      ? await cancelAppointment(auth.userId, parsed.data.appointmentId)
      : await rescheduleAppointment(
          auth.userId,
          parsed.data.appointmentId,
          parsed.data.startsAt
            ? parsed.data.startsAt
            : {
                pickupDate: parsed.data.pickupDate,
                pickupWindow: parsed.data.pickupWindow,
              },
        );
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(result);
}


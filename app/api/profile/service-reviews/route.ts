import { createHash } from "node:crypto";
import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { z } from "zod";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import { accountMutationIsSameOrigin } from "@/lib/account-email";
import dbConnect from "@/lib/mongodb";
import Appointment from "@/model/Appointment";
import ServiceReview from "@/model/ServiceReview";

const score = z.number().int().min(1).max(5);
const input = z.object({
  appointment: z.string().regex(/^[a-f0-9]{24}$/i).transform((id) => id.toLowerCase()),
  rating: score,
  quality: score,
  courierRating: score.optional(),
  text: z.string().trim().min(1).max(2000),
}).strict();

const json = (body: unknown, status: number) => NextResponse.json(body, {
  status, headers: { "Cache-Control": "private, no-store" },
});

export async function POST(request: Request) {
  if (!accountMutationIsSameOrigin(request)) return json({ error: "درخواست نامعتبر است." }, 403);
  const user = (await getServerSession(authOptions))?.user?.id;
  if (!user) return json({ error: "ابتدا وارد حساب شوید." }, 401);
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "متن نظر و امتیازها را بررسی کنید." }, 400);
  const { appointment, ...review } = parsed.data;

  try {
    await dbConnect();
    const order = await Appointment.findOne({ _id: appointment, user, status: "completed", $or: [{ fulfillment: { $ne: "courier" } }, { "courier.status": "delivered" }] })
      .select("serviceType fulfillment").lean();
    if (!order) return json({ error: "این سفارش برای ثبت نظر در دسترس نیست." }, 403);
    if ((order.fulfillment === "courier") !== (review.courierRating !== undefined)) {
      return json({ error: "امتیاز عملکرد پیک را متناسب با روش دریافت خدمات وارد کنید." }, 400);
    }
    const kind = order.serviceType === "game_install" || order.serviceType === "repair" ? order.serviceType : "other";
    const _id = createHash("sha256").update(`service-review:${appointment}`).digest("hex").slice(0, 24);
    try {
      await ServiceReview.create({ _id, appointment, user, kind, ...review, status: "pending" });
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      const existing = await ServiceReview.findOne({ appointment, user }).select("rating quality courierRating text status rejectionReason -_id").lean();
      return json({ error: "نظر شما قبلاً ثبت شده است.", review: existing }, 409);
    }
    return json({ review: { ...review, status: "pending" }, message: "نظر شما ثبت شد و پس از تأیید مدیریت منتشر می‌شود." }, 201);
  } catch (error) {
    console.error("[service-review]", error instanceof Error ? error.name : "unknown");
    return json({ error: "ثبت نظر انجام نشد؛ دوباره تلاش کنید." }, 500);
  }
}

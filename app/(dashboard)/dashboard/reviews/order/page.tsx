import Link from "next/link";
import { notFound } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import dbConnect from "@/lib/mongodb";
import Order from "@/model/Order";
import Appointment from "@/model/Appointment";
import { deliveryKinds, type DeliveryKind } from "@/lib/review-status";

export default async function ReviewOrderPage({ searchParams }: { searchParams: { source?: string; id?: string } }) {
  const { source, id } = searchParams;
  const session = await getServerSession(authOptions);
  if (session?.user?.role !== "superadmin" || !id || !/^[a-f0-9]{24}$/i.test(id) || (source !== "order" && source !== "appointment")) notFound();
  await dbConnect();
  const order = source === "order" ? await Order.findById(id).select("trackingCode invoiceNumber buyerSnapshot.name items status createdAt").lean() : null;
  const appointment = source === "appointment" ? await Appointment.findById(id).select("trackingCode customerName serviceType status courier.status createdAt").lean() : null;
  if (!order && !appointment) notFound();
  const type: DeliveryKind = appointment?.serviceType === "game_install" || appointment?.serviceType === "repair" ? appointment.serviceType : "other";
  const createdAt = order?.createdAt ?? appointment?.createdAt;
  return (
    <main dir="rtl" className="mx-auto max-w-3xl space-y-4 rounded-2xl border bg-white p-5">
      <Link href="/dashboard/reviews" className="text-teal-800 underline">بازگشت به مدیریت نظرات</Link>
      <h1 className="text-xl font-black">سفارش <bdi>{order?.trackingCode ?? order?.invoiceNumber ?? appointment?.trackingCode ?? id}</bdi></h1>
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div><dt>نوع سفارش</dt><dd className="font-bold">{deliveryKinds[order ? "product" : type]}</dd></div>
        <div><dt>مشتری</dt><dd className="font-bold">{order?.buyerSnapshot?.name ?? appointment?.customerName ?? "—"}</dd></div>
        <div><dt>وضعیت</dt><dd className="font-bold">{order?.status ?? appointment?.status}</dd></div>
        {appointment?.courier?.status && <div><dt>وضعیت پیک</dt><dd className="font-bold">{appointment.courier.status}</dd></div>}
        {createdAt && <div><dt>تاریخ ثبت</dt><dd className="font-bold">{new Date(createdAt).toLocaleDateString("fa-IR", { timeZone: "Asia/Tehran" })}</dd></div>}
      </dl>
      {order && <ul className="space-y-2 border-t pt-3">{order.items.map((item: { productTitle?: string; product: unknown }, index: number) =>
        <li key={index}>{item.productTitle ?? String(item.product)}</li>)}</ul>}
    </main>
  );
}

import { NextRequest, NextResponse } from "next/server";
import moment from "moment-jalaali";
import { sendStoreOrderStatusSms } from "@/lib/sms/store-order";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import dbConnect from "@/lib/mongodb";
import StoreOrder from "@/model/StoreOrder";
import { findStoreCustomer, storeCustomerMobile, storeSmsName, toStoreCustomer } from "@/lib/store-customer-account";

moment.loadPersian({ usePersianDigits: false });

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ orderId: string }> }
) {
  const session = await getServerSession(authOptions);

  if (!session?.user) {
    return NextResponse.json({ error: "کاربر وارد نشده" }, { status: 401 });
  }

  if (session.user.role !== "superadmin" && session.user.role !== "admin") {
    return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 403 });
  }

  await dbConnect();

  try {
    const { orderId } = await params;
    const body = await req.json();
    const { status, sendSms = true } = body;

    if (!orderId) {
      return NextResponse.json(
        { message: "Order ID invalid" },
        { status: 400 }
      );
    }

    const validStatuses = ["دریافت از مشتری", "آماده", "تحویل به مشتری"];
    if (!validStatuses.includes(status)) {
      return NextResponse.json({ message: "وضعیت سفارش معتبر نیست." }, { status: 422 });
    }

    const existing = await StoreOrder.findById(orderId);

    if (!existing) {
      return NextResponse.json(
        { message: "سفارشی پیدا نشد." },
        { status: 404 }
      );
    }

    const linkedUser = await findStoreCustomer(String(existing.userId ?? existing.customer ?? ""));
    const customer = linkedUser ? toStoreCustomer(linkedUser) : undefined;
    const mobile = storeCustomerMobile(customer?.mobile);
    const orderData = (doc: typeof existing) => ({ ...doc.toObject(), customer });

    let deliveryDate: string | null = null;
    if (status === "تحویل به مشتری") {
      deliveryDate = moment().format("jYYYY/jMM/jDD HH:mm");
    }

    if (existing.deliveryStatus === status) {
      return NextResponse.json({
        message: "وضعیت سفارش قبلاً ثبت شده است.",
        data: orderData(existing),
        sms: null,
      });
    }

    const order = await StoreOrder.findOneAndUpdate(
      { _id: orderId, deliveryStatus: existing.deliveryStatus },
      {
        $set: {
          deliveryStatus: status,
          ...(deliveryDate ? { deliveryDate } : {}),
        },
      },
      { returnDocument: "after", runValidators: true },
    );
    if (!order) {
      return NextResponse.json({ message: "وضعیت سفارش هم‌زمان تغییر کرده است." }, { status: 409 });
    }

    const smsResponse = sendSms && customer && mobile && status !== "دریافت از مشتری"
      ? await sendStoreOrderStatusSms({
          entityType: "StoreOrder", id: String(order._id), mobile, lastName: storeSmsName(customer),
          sex: customer.sex, consoleType: order.consoleType, deliveryCode: order.deliveryCode,
        }, status === "آماده" ? "READY" : "DELIVERED")
      : null;

    return NextResponse.json({
      message: "سفارش تغییر کرد.",
      data: orderData(order),
      sms: smsResponse,
    });
  } catch (err) {
    console.error(err);
    return NextResponse.json(
      { message: "وضعیت سفارش تغییر نکرد؛ دوباره تلاش کنید." },
      { status: 500 },
    );
  }
}

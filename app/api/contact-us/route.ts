import { accountMutationIsSameOrigin } from "@/lib/account-email";
import { createHash } from "node:crypto";
import { Types } from "mongoose";
import dbConnect from "@/lib/mongodb";
import ContactMessage from "@/model/ContactMessage";
import { notifyAdmins } from "@/lib/notifications/service";
import { contactMessageSchema } from "@/validations/contactValidation";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import User from "@/model/User";
import Order from "@/model/Order";

import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { upsertLegacyConversation } from "@/lib/notifications/conversations";

const MAX_REQUEST_SIZE = 16 * 1024;

export async function POST(req: Request) {
  if (!accountMutationIsSameOrigin(req)) return NextResponse.json({ error: "درخواست نامعتبر است." }, { status: 403 });
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json(
        { error: "برای ارسال پیام ابتدا ثبت‌نام کنید.", code: "AUTH_REQUIRED" },
        { status: 401 },
      );
    }

    const contentLength = Number(req.headers.get("content-length"));

    if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_SIZE) {
      return NextResponse.json(
        { error: "حجم درخواست بیش از حد مجاز است." },
        { status: 413 },
      );
    }

    const rawBody = await req.text();

    if (Buffer.byteLength(rawBody, "utf8") > MAX_REQUEST_SIZE) {
      return NextResponse.json(
        { error: "حجم درخواست بیش از حد مجاز است." },
        { status: 413 },
      );
    }

    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ error: "بدنه درخواست معتبر نیست." }, { status: 400 });
    }

    const validationResult = contactMessageSchema.safeParse(body);

    if (!validationResult.success) {
      return NextResponse.json(
        {
          error: validationResult.error.issues[0]?.message ?? "اطلاعات فرم معتبر نیست.",
        },
        { status: 400 },
      );
    }

    const { subject, message, orderId, requestId } = validationResult.data;

    await dbConnect();

    const registeredUser = await User.findById(session.user.id)
      .select("_id mobile username email")
      .lean();

    if (!registeredUser) {
      return NextResponse.json(
        { error: "برای ارسال پیام ابتدا ثبت‌نام کنید.", code: "AUTH_REQUIRED" },
        { status: 401 },
      );
    }

    if (orderId && !await Order.exists({ _id: orderId, user: registeredUser._id })) {
      return NextResponse.json({ error: "سفارش انتخاب‌شده متعلق به حساب شما نیست." }, { status: 403 });
    }

    const name = String(registeredUser.username || "").replace(/[<>]/g, "").trim().slice(0, 100);
    const email = String(registeredUser.email || "").trim();
    // Derive the primary key from account and request so retries need no extra index.
    const contactId = new Types.ObjectId(createHash("sha256")
      .update(JSON.stringify([String(registeredUser._id), requestId]))
      .digest("hex").slice(0, 24));
    const snapshot = {
      _id: contactId,
      user: registeredUser._id,
      name: name.length >= 2 ? name : "مشتری",
      email: email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : undefined,
      phone: registeredUser.mobile,
      orderId,
      subject,
      message,
    };
    try {
      await ContactMessage.create(snapshot);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === 11000)) throw error;
      const previous = await ContactMessage.findOne({ _id: contactId, user: registeredUser._id }).lean();
      if (!previous || previous.subject !== subject || previous.message !== message
        || String(previous.orderId || "") !== String(orderId || "")) {
        return NextResponse.json({ error: "شناسه درخواست قبلاً استفاده شده است." }, { status: 409 });
      }
    }

    const conversation = await upsertLegacyConversation(contactId);
    if (!conversation) throw new Error("CONTACT_CONVERSATION_MISSING");
    await notifyAdmins({
      title: `پیام جدید تماس: ${subject}`,
      message: `گفتگوی پشتیبانی جدیدی از طرف ${name} ثبت شده است.`,
      type: "SUPPORT_MESSAGE",
      category: "support",
      entityType: "SupportConversation",
      entityId: conversation._id,
      link: `/dashboard/notifications?tab=conversations&conversation=${conversation._id}`,
      priority: "high",
      eventKey: `SUPPORT_MESSAGE:${contactId}`,
    }).catch((error) => console.error("[notifications] support event failed:", error));

    return NextResponse.json({ success: true, conversationId: String(conversation._id), message: "پیام شما ثبت شد." }, { status: 201 });
  } catch (error) {
    console.error("Contact message submit error:", error);
    return NextResponse.json(
      { error: "پیام ارسال نشد؛ چند لحظه دیگر دوباره تلاش کنید." },
      { status: 500 },
    );
  }
}

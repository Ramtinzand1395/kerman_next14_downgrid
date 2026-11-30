import dbConnect from "@/lib/mongodb";
import User from "@/model/User";
import { getServerSession } from "next-auth";
import { authOptions } from "../auth/[...nextauth]/options";
import { NextResponse } from "next/server";
import { accountMutationIsSameOrigin, verifiedEmailFilter } from "@/lib/account-email";

async function updateConsent(req: Request, subscribe: boolean) {
  if (!accountMutationIsSameOrigin(req)) {
    return NextResponse.json({ error: "درخواست نامعتبر است." }, { status: 403 });
  }
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: "ابتدا وارد حساب خود شوید." }, { status: 401 });
    }
    if (subscribe && (await req.json().catch(() => null))?.subscribe !== true) {
      return NextResponse.json({ error: "رضایت صریح برای عضویت لازم است." }, { status: 400 });
    }
    await dbConnect();
    const filter = { _id: session.user.id, ...(subscribe ? verifiedEmailFilter : {}) };
    const update = subscribe ? [{ $set: {
      newsletter: true,
      newsletterSubscribedAt: { $cond: [
        { $and: [{ $eq: ["$newsletter", true] }, { $eq: [{ $type: "$newsletterSubscribedAt" }, "date"] }] },
        "$newsletterSubscribedAt", new Date(),
      ] },
    } }] : { $set: { newsletter: false }, $unset: { newsletterSubscribedAt: 1 } };
    const result = await User.updateOne(filter, update, { updatePipeline: subscribe });
    if (!result.matchedCount) {
      return NextResponse.json(
        { code: subscribe ? "EMAIL_UNVERIFIED" : "USER_MISSING", error: subscribe ? "ابتدا ایمیل خود را تأیید کنید." : "کاربر یافت نشد." },
        { status: subscribe ? 409 : 404 },
      );
    }
    return NextResponse.json({ success: true, newsletter: subscribe });
  } catch {
    return NextResponse.json({ error: "تنظیمات خبرنامه ذخیره نشد؛ دوباره تلاش کنید." }, { status: 500 });
  }
}

export function POST(req: Request) {
  return updateConsent(req, true);
}

export function DELETE(req: Request) {
  return updateConsent(req, false);
}

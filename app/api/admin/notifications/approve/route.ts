import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import { accountMutationIsSameOrigin } from "@/lib/account-email";
import { moderateReview } from "@/lib/review-moderation";
import dbConnect from "@/lib/mongodb";

export async function PUT(req: Request) {
  const user = (await getServerSession(authOptions))?.user;
  if (user?.role !== "superadmin" || !user.id || !accountMutationIsSameOrigin(req)) {
    return NextResponse.json({ error: "دسترسی غیرمجاز است." }, { status: 403 });
  }
  const body = await req.json().catch(() => null);
  if (typeof body?.id !== "string" || !/^[a-f0-9]{24}$/i.test(body.id)
    || (body.revision !== undefined && (typeof body.revision !== "string" || !Number.isFinite(Date.parse(body.revision))))) {
    return NextResponse.json({ error: "اطلاعات نظر نامعتبر است." }, { status: 400 });
  }
  await dbConnect();
  const result = await moderateReview("product", body.id, user.id, "approved", undefined, body.revision);
  if (result === "missing") return NextResponse.json({ error: "نظر پیدا نشد." }, { status: 404 });
  if (result === "conflict") return NextResponse.json({ error: "نظر تغییر کرده است. جزئیات را دوباره باز کنید." }, { status: 409 });
  return NextResponse.json({ success: true, alreadyApproved: result === "unchanged" });
}

import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { z } from "zod";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import { accountMutationIsSameOrigin } from "@/lib/account-email";
import dbConnect from "@/lib/mongodb";
import Order from "@/model/Order";

const noCache = { headers: { "Cache-Control": "private, no-store" } };
const input = z.object({ id: z.string().regex(/^[0-9a-f]{24}$/i) }).strict();
const forbidden = () => NextResponse.json({ error: "دسترسی مجاز نیست." }, { status: 403, ...noCache });

export async function GET() {
  const session = await getServerSession(authOptions);
  if (session?.user?.role !== "superadmin") return forbidden();
  await dbConnect();
  const items = await Order.find({ "loyaltyReversal.reviewPending": true })
    .sort({ "loyaltyReversal.reversedAt": 1, _id: 1 }).limit(50)
    .select("trackingCode +loyaltyReversal").lean();
  return NextResponse.json({ items }, noCache);
}

export async function PATCH(req: Request) {
  const session = await getServerSession(authOptions);
  if (session?.user?.role !== "superadmin" || !accountMutationIsSameOrigin(req)) return forbidden();
  const parsed = input.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "شناسه سفارش نامعتبر است." }, { status: 400, ...noCache });
  await dbConnect();
  const changed = await Order.updateOne({ _id: parsed.data.id, "loyaltyReversal.reviewPending": true }, {
    $set: { "loyaltyReversal.reviewPending": false, "loyaltyReversal.reviewedAt": new Date(),
      "loyaltyReversal.reviewedBy": session.user.id },
  });
  if (!changed.matchedCount && !await Order.exists({ _id: parsed.data.id, "loyaltyReversal.reviewedAt": { $type: "date" } })) {
    return NextResponse.json({ error: "پرونده بررسی یافت نشد." }, { status: 404, ...noCache });
  }
  return NextResponse.json({ reviewed: true }, noCache);
}

import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import { accountMutationIsSameOrigin } from "@/lib/account-email";
import dbConnect from "@/lib/mongodb";
import { reviewableDelivery } from "@/lib/delivery-reviews";
import DeliveryReview from "@/model/DeliveryReview";

const score = z.number().int().min(1).max(5);
const input = z.object({
  target: z.string().regex(/^[a-f0-9]{24}$/i).transform((id) => id.toLowerCase()),
  source: z.enum(["order", "appointment"]),
  rating: score,
  criteria: z.object({ speed: score.optional(), behavior: score.optional(), condition: score.optional(), punctuality: score.optional() }).strict().default({}),
  text: z.string().trim().max(2000).optional().default(""),
}).strict();

async function save(req: Request, edit: boolean) {
  if (!accountMutationIsSameOrigin(req)) return NextResponse.json({ error: "درخواست نامعتبر است." }, { status: 403 });
  try {
    const user = (await getServerSession(authOptions))?.user?.id;
    if (!user) return NextResponse.json({ error: "ابتدا وارد حساب شوید." }, { status: 401 });
    const parsed = input.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "امتیاز یا متن نظر نامعتبر است." }, { status: 400 });
    const { source, target, rating, text, criteria } = parsed.data;
    await dbConnect();
    const delivery = await reviewableDelivery(source, target, user);
    if (!delivery) return NextResponse.json({ error: "این سفارش برای ثبت نظر پیک در دسترس نیست." }, { status: 403 });
    const filter = { user, source, target };
    const review = { rating, text, criteria, status: "pending" as const };
    if (edit) {
      const current = await DeliveryReview.findOne(filter).select("updatedAt status").lean();
      if (!current) return NextResponse.json({ error: "نظر پیدا نشد." }, { status: 404 });
      const updatedAt = new Date(Math.max(Date.now(), (current.updatedAt?.getTime() ?? 0) + 1));
      const updated = await DeliveryReview.updateOne({ ...filter, updatedAt: current.updatedAt ?? null, status: current.status }, {
        $set: { ...review, updatedAt }, $unset: { reviewedAt: "", reviewedBy: "", rejectionReason: "" },
      }, { runValidators: true, timestamps: false });
      if (!updated.matchedCount) return NextResponse.json({ error: "نظر تغییر کرده است. صفحه را تازه‌سازی کنید." }, { status: 409 });
    } else {
      const id = createHash("sha256").update(`delivery-review:${user}:${source}:${target}`).digest("hex").slice(0, 24);
      try {
        await DeliveryReview.create({ _id: id, ...filter, ...delivery, ...review });
      } catch (error) {
        if ((error as { code?: number }).code !== 11000) throw error;
        const existing = await DeliveryReview.findOne(filter).select("rating text criteria status rejectionReason -_id").lean();
        return NextResponse.json({ error: "نظر شما ثبت شده است.", review: existing }, { status: 409 });
      }
    }
    return NextResponse.json({
      message: "از ثبت نظرتان سپاسگزاریم. نظر خصوصی شما برای بررسی مدیریت ارسال شد.",
      review,
    }, { status: edit ? 200 : 201 });
  } catch (error) {
    console.error("[delivery-review]", error instanceof Error ? error.name : "unknown");
    return NextResponse.json({ error: "ثبت نظر پیک انجام نشد." }, { status: 500 });
  }
}

export async function POST(req: Request) { return save(req, false); }
export async function PATCH(req: Request) { return save(req, true); }

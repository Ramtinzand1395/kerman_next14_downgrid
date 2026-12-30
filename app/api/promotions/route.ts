import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import dbConnect from "@/lib/mongodb";
import PromotionModal from "@/model/PromotionModal";
import "@/model/Loyalty Club/Coupon";
import type { ICoupon } from "@/model/Loyalty Club/Coupon";
import CouponUsage from "@/model/Loyalty Club/CouponUsage";
import { canShowCoupon, type PromotionOffer } from "@/lib/promotions/policy";
import type { Types } from "mongoose";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" };

import { rateLimit } from "@/lib/loyalty/api";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import Order from "@/model/Order";
import PromotionView from "@/model/PromotionView";
import { matchesAudience, pages, running, currentFormat, pathTargets } from "@/lib/promotions/policy";

function sign(value: string) {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) throw new Error("Missing session secret");
  return createHmac("sha256", secret).update("promotions:" + value).digest("hex");
}

async function identity(req: Request) {
  const session = await getServerSession(authOptions);
  const userId = session?.user?.id ?? null;
  const guest = req.headers.get("cookie")?.match(/(?:^|; *)promoGuest=([a-f0-9-]{36})(?:;|$)/)?.[1] ?? randomUUID();
  return { userId, guest, viewer: sign(userId ? "user:" + userId : "guest:" + guest) };
}

const query = z.object({
  page: z.string().refine(key => Object.prototype.hasOwnProperty.call(pages, key)),
  path: z.string().max(500).regex(/^\/(?!\/)[^\s\\?#*]*$/).optional(),
  step: z.coerce.number().int().min(0).max(999).optional(),
  device: z.enum(["mobile", "desktop"]),
  skip: z.string().max(2600).optional(),
});

function throttled(req: Request) {
  const ip = req.headers.get("x-real-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0];
  return ip && !rateLimit("promotions:" + ip, { limit: 150, windowMs: 60000 });
}

export async function GET(req: Request) {
  if (throttled(req)) return new Response(null, { status: 429 });
  try {
    await dbConnect();
    const input = query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
    if (!input.success) return NextResponse.json({ promotion: null }, { status: 400, headers });
    const { page, device, skip } = input.data;
    const { viewer, guest, userId } = await identity(req);
    const now = new Date();
    const legacy = page !== "checkout";
    const excluded = (skip ?? "").split(",").filter(id => /^[a-f0-9]{24}$/.test(id));
    const targeting = legacy ? [{ pages: page }, { pages: null }] : [{ pages: page }];

    if (input.data.path) {
      for (const target of pathTargets(input.data.path, input.data.step ?? 0)) targeting.push({ pages: target });
    }
    const modals = await PromotionModal.find({
      isActive: true, deletedAt: null, _id: { $nin: excluded },
      $and: [{ $or: targeting }, { $or: [{ endsAt: null }, { endsAt: { $gt: now } }] }],
    })
      .sort({ priority: -1, createdAt: -1 })
      .populate<{ coupon: (ICoupon & { _id: Types.ObjectId }) | null }>("coupon").lean();
    const used = userId && modals.some(m => m.coupon) ? await CouponUsage.distinct("coupon", {
      user: userId, coupon: { $in: modals.flatMap((m) => m.coupon ? [m.coupon._id] : []) },
      releasedAt: null,
    }) : [];
    const usedIds = new Set(used.map(String));
    const history = await PromotionView.find({ viewer, promotion: { $in: modals.map(m => m._id) } }).select("promotion views last").lean();
    const previous = new Map(history.map(row => [String(row.promotion), row]));
    const paid = userId && modals.some(m => ["new", "customer"].includes(m.audience ?? ""))
      ? !!await Order.exists({ user: userId, paymentStatus: "paid" }) : false;
    let next = now.getTime() + 120000;
    let promotion: PromotionOffer | null = null;
    for (const modal of modals) {
      if (!matchesAudience(modal.audience ?? "all", userId, modal.targets ?? [], paid)) continue;
      if (!running(modal.startsAt, modal.endsAt, +now)) {
        if (modal.startsAt) next = Math.min(next, +modal.startsAt);
        continue;
      }
      const row = previous.get(String(modal._id));
      if (row && modal.maxViews && row.views >= modal.maxViews) continue;
      if (row && modal.repeatMinutes) {
        const ready = +row.last + modal.repeatMinutes * 60000;
        if (ready > +now) {
          next = Math.min(next, ready);
          continue;
        }
      }
      const coupon = modal.coupon;
      const allowedUsers = (coupon?.allowedUsers ?? []).map(String);
      if (coupon?.scope === "private" && (!userId || !allowedUsers.includes(userId))) continue;
      if (!coupon || !canShowCoupon({ ...coupon, allowedUsers }, userId, usedIds.has(String(coupon._id)))) {
        promotion = {
          id: String(modal._id), title: modal.title, body: modal.body,
          ctaLabel: modal.ctaLabel, ctaHref: modal.ctaHref, dismissLabel: modal.dismissLabel,
          code: "", discountLabel: "", conditions: [], expiresAt: null,
        };
        break;
      }
      const conditions = ["کد رو کپی کن و موقع پرداخت، تخفیفت رو بگیر."];
      if (coupon.minPurchaseAmount) conditions.push(`حداقل خرید: ${coupon.minPurchaseAmount.toLocaleString("fa-IR")} تومان.`);
      if (coupon.maxDiscountAmount) conditions.push(`سقف تخفیف: ${coupon.maxDiscountAmount.toLocaleString("fa-IR")} تومان.`);
      promotion = {
        id: String(modal._id), title: modal.title, body: modal.body,
        ctaLabel: modal.ctaLabel, ctaHref: modal.ctaHref, dismissLabel: modal.dismissLabel,
        code: coupon.code,
        discountLabel: coupon.type === "percent" ? `${coupon.value.toLocaleString("fa-IR")}٪ تخفیف` : `${coupon.value.toLocaleString("fa-IR")} تومان تخفیف`,
        conditions, expiresAt: coupon.expiresAt ? new Date(coupon.expiresAt).toISOString() : null,
      };
      break;
    }
    if (promotion) {
      const item = modals.find(m => String(m._id) === promotion!.id)!;
      const end = Math.min(item.endsAt ? +item.endsAt : Infinity, promotion.expiresAt ? Date.parse(promotion.expiresAt) : Infinity);
      const until = Math.min(end, +now + 86400000);
      const payload = [promotion.id, viewer, page, device, +now, randomUUID(), until].join(".");
      Object.assign(promotion, {
        page, format: currentFormat(item.format), strip: item.strip, kind: item.kind ?? "ad",
        banner: item.banner, dismissible: item.dismissible ?? true, repeatMinutes: item.repeatMinutes ?? 0,
        expiresAt: Number.isFinite(end) ? new Date(end).toISOString() : null,
        ticket: payload + "." + sign(payload),
      });
    }
    const response = NextResponse.json({ promotion, retry: next - +now }, { headers });
    if (!userId) response.cookies.set("promoGuest", guest, {
      httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 31536000,
    });
    return response;
  } catch {
    return NextResponse.json({ promotion: null }, { status: 503, headers });
  }
}

const eventSchema = z.object({
  ticket: z.string().max(300),
  action: z.enum(["view", "click", "close"]),
}).strict();

export async function POST(req: Request) {
  if (throttled(req)) return new Response(null, { status: 429 });
  const reject = () => new Response(null, { status: 403 });
  if (req.headers.get("origin") !== new URL(req.url).origin ||
      !req.headers.get("content-type")?.startsWith("application/json")) return reject();
  const input = eventSchema.safeParse(await req.json().catch(() => null));
  if (!input.success) return reject();
  const { ticket, action } = input.data;
  const [id, viewer, page, device, issued, nonce, until, mac, extra] = ticket.split(".");
  if ((action === "view" && Date.now() - Number(issued) > 300000) || extra !== undefined || !mac || !/^[a-f0-9]{64}$/.test(mac) || Number(until) <= Date.now() ||
      !timingSafeEqual(Buffer.from(mac), Buffer.from(sign(ticket.slice(0, -65))))) return reject();
  try {
    await dbConnect();
    if ((await identity(req)).viewer !== viewer) return reject();
    const now = new Date();
    const modal = await PromotionModal.findOne({ _id: id, isActive: true, deletedAt: null }).lean();
    if (!modal || !running(modal.startsAt, modal.endsAt)) return reject();
    // Only the viewer who obtained this ticket can write to this campaign record.
    const key = { promotion: id, viewer };
    const field = { view: "views", click: "clicks", close: "closes" }[action];
    const increments: Record<string, number> = { [field]: 1 };
    if (action === "view") increments["pages." + page] = 1;
    if (device === "mobile") increments[{ view: "mobile", click: "mobileClicks", close: "mobileCloses" }[action]] = 1;
    if (action === "view") {
      const since = new Date(+now - Math.max(10000, (modal.repeatMinutes ?? 0) * 60000));
      await PromotionView.updateOne({
        ...key, $or: [{ last: { $exists: false } }, { last: { $lte: since, $lt: new Date(Number(issued)) } }],
        ...(modal.maxViews ? { views: { $lt: modal.maxViews } } : {}),
      }, {
        $inc: increments, $set: { nonce, last: now, clicked: false, closed: false },
      }, { upsert: true });
    } else {
      const result = await PromotionView.updateOne({ ...key, nonce, clicked: false, closed: false },
        { $inc: increments, $set: { [action === "click" ? "clicked" : "closed"]: true } });
      if (!result.modifiedCount) return reject();
    }
    return new Response(null, { status: 204 });
  } catch (error) {
    return new Response(null, { status: (error as { code?: number }).code === 11000 ? 409 : 503 });
  }
}

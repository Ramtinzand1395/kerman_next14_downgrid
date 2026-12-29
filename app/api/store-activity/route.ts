import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import dbConnect from "@/lib/mongodb";
import { rateLimit } from "@/lib/loyalty/api";
import { findCheckoutAppointment, isPayableAppointment } from "@/lib/appointments/checkout";
import { basketSignature, digest, retention } from "@/lib/store-activity";
import StoreActivity, { type BasketLine } from "@/model/StoreActivity";
import Product from "@/model/Product";
import User from "@/model/User";

const identifier = z.string().regex(/^[a-f0-9]{24}$/);
const input = z.object({
  browser: z.string().uuid(),
  visit: z.boolean(),
  basket: z.object({
    id: z.string().uuid(),
    revision: z.number().int().positive().safe(),
    items: z.array(z.object({
      product: identifier, variantId: identifier.optional(),
      quantity: z.number().int().positive().max(10000),
    }).strict()).max(100),
    service: identifier.optional(),
    added: z.boolean(),
  }).strict().optional(),
}).strict();

type Basket = NonNullable<z.infer<typeof input>["basket"]>;

async function describe(basket: Basket, user: string | null) {
  const lines: BasketLine[] = [];
  if (basket.items.length) {
    const products = await Product.find({ _id: { $in: basket.items.map(item => item.product) } })
      .select("title price discountPrice variants._id variants.title variants.price variants.discountPrice")
      .lean().maxTimeMS(2000);
    const catalog = new Map(products.map(product => [String(product._id), product]));
    const seen = new Set<string>();
    for (const { product, variantId, quantity } of basket.items) {
      const item = catalog.get(product);
      const key = product + (variantId ?? "");
      if (!item || seen.has(key)) return null;
      seen.add(key);
      const choice = variantId ? item.variants?.find((v: { _id: unknown }) => String(v._id) === variantId) : item;
      if (!choice) return null;
      const price = choice.discountPrice ?? choice.price;
      if (!Number.isSafeInteger(price) || !Number.isSafeInteger(price * quantity) || price < 0) return null;
      lines.push({ kind: "product", id: product, variant: variantId ?? "", quantity, price,
        title: variantId ? item.title + " · " + choice.title : item.title });
    }
  }
  if (basket.service && user) {
    const service = await findCheckoutAppointment(basket.service, user).maxTimeMS(2000);
    if (service && isPayableAppointment(service) && service.payment?.status !== "paid") {
      lines.push({ kind: "service", id: basket.service, variant: "", quantity: 1,
        title: service.serviceType === "repair" ? "تعمیر دستگاه" : "نصب بازی",
        price: service.pricing.finalAmount });
    }
  }
  return lines;
}

async function sync(basket: Basket, browser: string, user: string | null, now: Date) {
  const _id = digest(browser + basket.id);
  const existing = await StoreActivity.findById(_id).select("state user revision lines").maxTimeMS(2000).lean();
  if (existing?.state === "converted" || (existing?.user && existing.user !== user)
      || (existing?.revision ?? 0) >= basket.revision) return;
  const lines = await describe(basket, user);
  if (!lines || (!existing && !lines.length)) return;
  const previous = new Map(existing?.lines.map(line => [line.id + line.variant, line.quantity]));
  const increase = lines.some(line => line.quantity > (previous.get(line.id + line.variant) ?? 0));
  const signature = basketSignature(basket.items, lines.find(line => line.kind === "service")?.id);
  const changed = !existing || JSON.stringify(existing.lines) !== JSON.stringify(lines);
  // One entry per Tehran calendar day, regardless of quantity changes.
  const addedDay = now.toLocaleDateString("sv-SE", { timeZone: "Asia/Tehran" });
  const update = {
    user, browser, kind: "basket", lines, signature, revision: basket.revision,
    state: lines.length ? "open" : "empty",
    ...(changed && { at: now, expires: new Date(+now + retention) }),
  };
  if (!changed && existing?.user === user) return;
  await StoreActivity.updateOne(
    { _id, state: { $ne: "converted" }, user: existing?.user ?? null,
      ...(existing && { revision: existing.revision }) },
    { $set: update, ...(increase && basket.added && { $addToSet: { added: addedDay } }) },
    { upsert: !existing, maxTimeMS: 2000 },
  );
}

export async function POST(request: Request) {
  const done = () => new Response(null, { status: 204 });
  if (!request.headers.get("content-type")?.startsWith("application/json") ||
      request.headers.get("sec-fetch-site") !== "same-origin" ||
      Number(request.headers.get("content-length")) > 24000) return done();
  const ip = request.headers.get("x-real-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0];
  if (ip && !rateLimit("store-activity:" + ip, { limit: 90, windowMs: 60000 })) return done();
  try {
    const raw = await request.text();
    if (raw.length > 24000) return done();
    const parsed = input.safeParse(JSON.parse(raw));
    if (!parsed.success) return done();
    const session = await getServerSession(authOptions);
    if (session?.user && (session.user.role !== "user" || !session.user.id)) return done();
    const user = session?.user?.id ?? null;
    const { visit, basket } = parsed.data;
    const browser = digest(parsed.data.browser);
    await dbConnect();
    if (user && !await User.exists({ _id: user, role: "user" }).maxTimeMS(2000)) return done();
    const now = new Date();
    if (visit) {
      const date = now.toLocaleDateString("en-CA", { timeZone: "Asia/Tehran" });
      await StoreActivity.updateOne({ _id: digest(browser + date) }, {
        $setOnInsert: { kind: "visit", browser, at: now, expires: new Date(+now + retention) },
        ...(user && { $set: { user } }),
      }, { upsert: true, maxTimeMS: 2000 });
    }
    if (basket) await sync(basket, browser, user, now);
  } catch {
    // Measurements are best-effort. Never expose cart contents or identifiers in logs.
    console.warn("[store-activity] snapshot unavailable");
  }
  return done();
}

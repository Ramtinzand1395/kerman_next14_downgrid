import test from "node:test";
import assert from "node:assert/strict";
import { canShowCoupon } from "./lib/promotions/policy.ts";
import { promotionSchema } from "./validations/promotion.validation.ts";
import { createPromotionDisplayTracker } from "./lib/promotions/session-display.ts";

const now = Date.parse("2026-11-02T10:00:00Z");
function tabStorage() {
  const values = new Map();
  return { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) };
}

test("offer display is unique per ID across navigation, remount and refresh in the same tab", () => {
  const storage = tabStorage();
  const first = createPromotionDisplayTracker(() => storage);
  assert.equal(first("sale"), true);
  assert.equal(first("sale"), false);
  const refreshed = createPromotionDisplayTracker(() => storage);
  assert.equal(refreshed("sale"), false);
  assert.equal(refreshed("second-sale"), true);
  const newTab = createPromotionDisplayTracker(() => tabStorage());
  assert.equal(newTab("sale"), true);
});

test("unavailable session storage still deduplicates within the current document", () => {
  const mark = createPromotionDisplayTracker(() => { throw new Error("storage disabled"); });
  assert.equal(mark("sale"), true);
  assert.equal(mark("sale"), false);
});

test("active dashboard message is available to guests independently of coupon eligibility", async () => {
  const active = { _id: "offer", title: "Test offer", body: "Test body", ctaLabel: "Continue",
    ctaHref: "/products", dismissLabel: "Close", isActive: true, coupon: null };
  const records = [active, { ...active, _id: "disabled", isActive: false }];
  const chain = {
    sort: (order) => {
      assert.deepEqual(order, { priority: -1, createdAt: -1 });
      return chain;
    }, limit: () => chain, populate: () => chain,
    lean: async () => records.filter((row) => row.isActive === true),
  };
  const events = [];
  const history = [];
  let browserCookie;
  const { GET, POST } = loadApplication({
    "@/lib/loyalty/api": { rateLimit: () => true },
    "next-auth": { getServerSession: async () => null },
    "next/server": { NextResponse: class extends Response {
      cookies = { set(name, value) { browserCookie = name + "=" + value; } };
      static json(data, options) { return new this(JSON.stringify(data), options); }
    } },
    "@/lib/mongodb": async () => null,
    "@/lib/promotions/policy": await import("./lib/promotions/policy.ts"),
    "@/model/PromotionView": { find: () => ({ select: () => ({ lean: async () => history }) }),
      updateOne: async (filter, update) => {
        events.push({ filter, update });
        return { modifiedCount: 1 };
      } },
    "@/model/Order": {},
    "@/model/PromotionModal": { findOne: () => ({ lean: async () => active }), find(filter) {
      assert.equal(filter.isActive, true);
      assert.equal(filter.deletedAt, null);
      assert.equal(filter.$and[0].$or[0].pages, "home");
      return chain;
    } },
    "@/model/Loyalty Club/Coupon": {},
    "@/model/Loyalty Club/CouponUsage": {},
  })("app/api/promotions/route");
  const secret = process.env.NEXTAUTH_SECRET;
  process.env.NEXTAUTH_SECRET = "test-only";
  const request = new Request("https://example.test/api/promotions?page=home&device=mobile");
  const response = await GET(request);
  const forged = await POST(new Request(request.url, { method: "POST",
    headers: { origin: "https://example.test", "content-type": "application/json" },
    body: JSON.stringify({ action: "view", ticket: "fake" }) }));
  assert.equal(forged.status,403);
  const { promotion } = await response.clone().json();
  for (const action of ["view", "click"]) {
    const event = new Request(request.url, { method: "POST",
      headers: { origin: "https://example.test", "content-type": "application/json", cookie: browserCookie },
      body: JSON.stringify({ action, ticket: promotion.ticket }) });
    assert.equal((await POST(event)).status, 204);
  }
  assert.equal(events.length, 2);
  assert.equal(events[0].update.$inc.views,1);
  assert.equal(events[0].update.$inc.mobile,1);
  assert.equal(events[0].update.$inc["pages.home"],1);
  assert.equal(events[1].filter.nonce,events[0].update.$set.nonce);
  assert.equal(events[1].filter.clicked,false);
  assert.equal(events[1].update.$inc.clicks,1);
  const lower = { ...active, _id: "second" };
  records.push(lower);
  active.maxViews = 1;
  history.push({promotion: active._id,views:1,last:new Date()});
  assert.equal((await (await GET(request)).json()).promotion.id,lower._id);
  active.maxViews = 2;
  active.repeatMinutes = 60;
  assert.equal((await (await GET(request)).json()).promotion.id,lower._id);
  history[0].last = new Date(Date.now() - 61 * 60000);
  assert.equal((await (await GET(request)).json()).promotion.id,active._id);
  active.startsAt = new Date(Date.now() + 60000);
  assert.equal((await (await GET(request)).json()).promotion.id,lower._id);
  records.pop();
  active.startsAt = null;
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.equal((await response.json()).promotion.id, "offer");
  active.isActive = false;
  assert.equal((await (await GET(request)).json()).promotion, null);
  if (secret === undefined) delete process.env.NEXTAUTH_SECRET;
  else process.env.NEXTAUTH_SECRET = secret;
});
const coupon = {
  isActive: true, scope: "public", perUserLimit: 1, allowedUsers: [], usedCount: 0,
  startsAt: "2026-11-01T00:00:00Z", expiresAt: "2026-11-08T00:00:00Z",
};

test("unused account and guest can see a public one-use offer", () => {
  assert.equal(canShowCoupon(coupon, "user-1", false, now), true);
  assert.equal(canShowCoupon(coupon, null, false, now), true);
});
test("used coupon stays hidden even on a new browser or visit", () => {
  assert.equal(canShowCoupon(coupon, "user-1", true, now), false);
});
test("disabled, multi-use and exhausted coupons are never promoted", () => {
  for (const changed of [{ isActive: false }, { perUserLimit: 2 }, { usageLimit: 10, usedCount: 10 }])
    assert.equal(canShowCoupon({ ...coupon, ...changed }, "user-1", false, now), false);
});
test("private coupon is shown only to an allowed signed-in account", () => {
  const privateCoupon = { ...coupon, scope: "private", allowedUsers: ["user-1"] };
  assert.equal(canShowCoupon(privateCoupon, null, false, now), false);
  assert.equal(canShowCoupon(privateCoupon, "user-2", false, now), false);
  assert.equal(canShowCoupon(privateCoupon, "user-1", false, now), true);
});
test("future offers wait and expiry is exclusive, regardless of client clock display", () => {
  assert.equal(canShowCoupon(coupon, "user-1", false, Date.parse(coupon.startsAt) - 1), false);
  assert.equal(canShowCoupon(coupon, "user-1", false, Date.parse(coupon.startsAt)), true);
  assert.equal(canShowCoupon(coupon, "user-1", false, Date.parse(coupon.expiresAt) - 1), true);
  assert.equal(canShowCoupon(coupon, "user-1", false, Date.parse(coupon.expiresAt)), false);
});
test("malformed dates fail closed and no end date remains supported", () => {
  assert.equal(canShowCoupon({ ...coupon, expiresAt: "bad-date" }, null, false, now), false);
  assert.equal(canShowCoupon({ ...coupon, expiresAt: null }, null, false, now), true);
});

const modal = {
  name: "پیشنهاد تابلو", title: "قهرمانت رو بیار توی اتاقت", body: "کد پایین رو موقع پرداخت وارد کن.",
  ctaLabel: "دیدن تابلوها", ctaHref: "/category/gaming-wall-art", dismissLabel: "فعلاً نه",
  coupon: "6ae797d435c7be1063597df1", isActive: true, priority: 10,
};
test("modal accepts a real club coupon id and a local destination", () => {
  assert.equal(promotionSchema.safeParse(modal).success, true);
  assert.equal(promotionSchema.safeParse({ ...modal, coupon: "SETUP5" }).success, false);
});
test("modal destination cannot execute scripts or redirect off-site", () => {
  for (const ctaHref of ["javascript:alert(1)", "https://example.com", "//example.com", "/\\example.com", "/\nexample.com"])
    assert.equal(promotionSchema.safeParse({ ...modal, ctaHref }).success, false);
});
test("empty copy, unexpected fields and invalid priorities are rejected", () => {
  for (const changed of [{ title: " " }, { body: "" }, { priority: -1 }, { priority: 101 }, { priority: 1.5 }, { html: "<script>" }])
    assert.equal(promotionSchema.safeParse({ ...modal, ...changed }).success, false);
});
import { loadApplication } from "./scripts/test-load-application.mjs";

test("manual paths and compact strip settings", async () => {
  const { pathTargets, defaultStrip, formats } = await import("./lib/promotions/policy.ts");
  assert.deepEqual(Object.keys(formats), ["popup","bar","float"]);
  const draft = { ...modal, format:"bar", strip:defaultStrip, pages:["/", "/products", "/product/*", "/cart?step=3"] };
  assert.equal(promotionSchema.safeParse(draft).success, true);
  assert.equal(pathTargets("/cart", 2).includes("/cart?step=3"), false);
  assert.equal(pathTargets("/cart", 3).includes("/cart?step=3"), true);
  assert.ok(pathTargets("/product/" + encodeURIComponent("بازی"), 0).includes("/product/بازی"));
  assert.ok(pathTargets("/product/test/", 0).includes("/product/*"));
  assert.ok(!pathTargets("/products", 0).includes("/product/*"));
  for (const path of ["https://example.com", "//example.com", "/product*", "/#hash", ""]) {
    assert.equal(promotionSchema.safeParse({...draft,pages:[path]}).success,false);
  }
  for (const format of Object.keys(formats)) {
    const strip = {...defaultStrip,accent:"#ffbb44",side:"right",radius:12};
    const parsed = promotionSchema.parse({...draft,format,strip});
    assert.deepEqual(JSON.parse(JSON.stringify(parsed.strip)),strip);
  }
  for (const bad of [{radius:33},{side:"center"},{accent:"red"},{height:70},{fontSize:8},{background:"url(test)"},{seconds:0}]) {
    assert.equal(promotionSchema.safeParse({...draft,strip:{...defaultStrip,...bad}}).success,false);
  }
});

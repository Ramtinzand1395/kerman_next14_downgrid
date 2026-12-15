import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { campaignSchema } from "./validations/storefront-campaign.ts";
import { blankCampaign, blankBanner, yaldaDraft } from "./lib/campaigns/editor.ts";
import {
  boundaries, campaignStatus, conflictingSlots, countdownTarget, eligibleCampaigns, selectBanners,
} from "./lib/campaigns/policy.ts";
import { parseAnalyticsSession } from "./lib/analytics/ecommerce.ts";
import { purchasePayload } from "./lib/analytics/purchase.ts";

const advert = "2026-12-19T17:00:00.000Z";
const start = "2026-12-21T17:00:00.000Z";
const end = "2026-12-28T17:00:00.000Z";
const make = (extra = {}) => ({ ...blankCampaign(), id: "one", name: "test", slug: "test",
  state: "published", advertAt: advert, startsAt: start, endsAt: end, ...extra });

test("validates and normalizes dates and forbids unsafe destination schemes", () => {
  assert.equal(campaignSchema.parse(make({ startsAt: "2026-12-21T20:30:00+03:30" })).startsAt, start);
  for (const href of ["javascript:alert(1)", "//example.test/path", "/\\example.test"]) {
    assert.equal(campaignSchema.safeParse(make({ href })).success, false);
  }
  assert.equal(campaignSchema.safeParse(make({ endsAt: advert })).success, false);
  const banner = { ...blankBanner("one"), startsAt: end };
  assert.equal(campaignSchema.safeParse(make({ banners: [banner] })).success, false);
});

test("derives exact phases and countdown targets from server instants", () => {
  const item = make({ timer: { ...blankCampaign().timer, enabled: true } });
  assert.equal(campaignStatus(item, Date.parse(advert) - 1), "ready");
  assert.equal(campaignStatus(item, Date.parse(advert)), "before");
  assert.equal(countdownTarget(item, Date.parse(advert)), Date.parse(start));
  assert.equal(campaignStatus(item, Date.parse(start)), "active");
  assert.equal(countdownTarget(item, Date.parse(start)), Date.parse(end));
  assert.equal(countdownTarget(item, Date.parse(end)), null);
  assert.equal(campaignStatus(item, Date.parse(end)), "ended");
  assert.equal(campaignStatus({ ...item, state: "paused" }, Date.parse(start)), "paused");
});

test("scheduled overrides resolve once per device and restore the original after expiration", () => {
  const hide = { ...blankBanner("hide"), enabled: true, mode: "hide", startsAt: start, endsAt: end };
  const top = make({ desktop: false, banners: [hide] });
  const fallback = make({ id: "two", banners: [{ ...hide, id: "other", startsAt: null }] });
  const state = { campaigns: [top, fallback], serverNow: Date.parse(advert), nextAt: Date.parse(start) };
  const now = Date.parse(start);
  assert.equal(selectBanners(eligibleCampaigns(state, now, "mobile"), "slider", now).campaign.id, "one");
  assert.equal(selectBanners(eligibleCampaigns(state, now, "desktop"), "slider", now).campaign.id, "two");
  assert.equal(selectBanners(eligibleCampaigns(state, Date.parse(end), "desktop"), "slider", Date.parse(end)), null);
  assert.ok(boundaries(top).includes(now));
  assert.deepEqual(conflictingSlots(top, fallback), ["slider"]);
  assert.deepEqual(conflictingSlots(top, { ...fallback, mobile: false }), []);
  assert.deepEqual(conflictingSlots(top, { ...fallback, startsAt: end, advertAt: end, endsAt: "2027-01-03T17:00:00Z", banners: [{ ...hide, startsAt: null, endsAt: null }] }), []);
});

test("the Yalda template is valid without images or dates and needs explicit publication", () => {
  const draft = campaignSchema.parse(yaldaDraft());
  assert.equal(draft.startsAt, null);
  assert.equal(draft.banners[0].enabled, false);
  assert.equal(draft.landing.enabled, true);
});

test("Tehran date entry converts Persian digits to UTC and rejects incorrect dates", async () => {
  const localRequire = createRequire(import.meta.url);
  const compiled = ts.transpileModule(await readFile(new URL("./lib/campaigns/tehran.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const exports = {};
  new Function("require", "exports", compiled)(localRequire, exports);
  const utc = exports.parseTehran("۱۴۰۵/۰۹/۳۰ ۲۰:۳۰");
  assert.equal(utc, "2026-12-21T17:00:00.000Z");
  assert.equal(exports.formatTehran(utc), "1405/09/30 20:30");
  assert.throws(() => exports.parseTehran("1405/12/32 20:30"));
  assert.throws(() => exports.parseTehran("1405/09/30 25:30"));
});

test("purchase attribution uses the existing event payload", () => {
  const campaignId = "507f1f77bcf86cd799439011";
  const session = parseAnalyticsSession({ clientId: "123.456", storefrontCampaignId: campaignId });
  const order = { _id: "test", paymentVerifiedAt: new Date(start), finalPrice: 0, items: [] };
  const { events } = purchasePayload(order, session, false);
  assert.equal(events.length, 1);
  assert.equal(events[0].name, "purchase");
  assert.equal(events[0].params.storefront_campaign_id, campaignId);
  assert.equal(parseAnalyticsSession({ clientId: "123.456", storefrontCampaignId: "invalid" }).storefrontCampaignId, undefined);
});

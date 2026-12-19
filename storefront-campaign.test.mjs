import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { campaignSchema, campaignSnapshotSchema } from "./validations/storefront-campaign.ts";
import { blankCampaign, blankBanner, yaldaDraft } from "./lib/campaigns/editor.ts";
import {
  boundaries, campaignStatus, conflictingSlots, countdownTarget, eligibleCampaigns, selectBanners,
  mergeSnapshot, nextDisplayBoundary, SNAPSHOT_MAX_AGE,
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

const instant = Date.parse(start);
const campaign = make({ timer: { ...blankCampaign().timer, enabled: true },
  banners: [{ ...blankBanner("promo"), enabled: true, mode: "hide" }] });
const display = ({ description, landing, ...rest }) => ({ ...rest, landing: { enabled: landing.enabled } });
const reading = (time, campaigns = [display(campaign)]) => ({
  serverNow: time, confirmedAt: time, nextAt: null, campaigns,
});

test("failed, invalid and older refreshes cannot replace the last confirmed banners", () => {
  const first = reading(instant);
  const visible = (snapshot, time = instant) => selectBanners(eligibleCampaigns(snapshot, time, "desktop"), "slider", time);
  assert.ok(visible(first));
  for (const invalid of [{ error: "unavailable" }, { ...first, campaigns: [{}] }, { ...first, nextAt: "bad" }]) {
    assert.equal(campaignSnapshotSchema.safeParse(invalid).success, false);
  }
  assert.equal(mergeSnapshot(first, { ...reading(instant + 10, []), confirmedAt: null }), first);
  assert.equal(mergeSnapshot(first, reading(instant - 1, [])), first);
  assert.equal(mergeSnapshot(first, reading(instant, [])), first);
  assert.ok(visible(first, instant + 10_000));
  const same = mergeSnapshot(first, reading(instant + 20_000));
  assert.equal(same.campaigns, first.campaigns);
  assert.equal(same.confirmedAt, instant + 20_000);
  const stopped = mergeSnapshot(same, reading(instant + 30_000, []));
  assert.equal(visible(stopped, instant + 30_000), null);
  assert.equal(mergeSnapshot(stopped, same), stopped);
  assert.ok(visible(mergeSnapshot(stopped, reading(instant + 40_000)), instant + 40_000));
});

test("an initially unconfirmed empty snapshot recovers and the display clock expires offline", () => {
  const before = instant - 1_000;
  const initial = { ...reading(before, []), confirmedAt: null };
  const banner = { ...campaign.banners[0], endsAt: new Date(instant + 1_000).toISOString() };
  const item = display({ ...campaign, endsAt: new Date(instant + 2_000).toISOString(), banners: [banner] });
  const recovered = mergeSnapshot(initial, reading(before + 1, [item]));
  assert.equal(countdownTarget(item, before), instant);
  assert.equal(nextDisplayBoundary(recovered, before), instant);
  assert.equal(countdownTarget(item, instant), instant + 2_000);
  assert.equal(nextDisplayBoundary(recovered, instant), instant + 1_000);
  assert.equal(selectBanners(eligibleCampaigns(recovered, instant + 1_000, "mobile"), "slider", instant + 1_000), null);
  assert.equal(nextDisplayBoundary(recovered, instant + 1_000), instant + 2_000);
  assert.deepEqual(eligibleCampaigns(recovered, instant + 2_000, "desktop"), []);
  assert.equal(countdownTarget(item, instant + 2_000), null);
  assert.deepEqual(eligibleCampaigns(reading(instant), instant + SNAPSHOT_MAX_AGE, "desktop"), []);
});

test("identical slide IDs retain the carousel autoplay callback across renders", async () => {
  const source = await readFile(new URL("./app/(public)/components/landing/HomeHeroSlider.tsx", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText;
  let hook = 0;
  const hooks = [];
  const effects = [];
  const memo = (factory, deps) => {
    const index = hook++;
    const old = hooks[index];
    if (old && deps.every((value, i) => Object.is(value, old.deps[i])) && deps.length === old.deps.length) return old.value;
    const value = factory();
    hooks[index] = { value, deps };
    return value;
  };
  const react = {
    createContext: () => ({}), useContext: () => null,
    useState: (initial) => [hooks[hook++] ?? initial, () => {}], useRef: (current) => ({ current }),
    useCallback: (callback, deps) => memo(() => callback, deps), useMemo: memo,
    useEffect: (_, deps) => effects.push(deps),
  };
  const jsx = (type, props) => ({ type, props });
  const exports = {};
  new Function("require", "exports", compiled)((name) => ({
    react, "react/jsx-runtime": { jsx, jsxs: jsx },
    "@/app/components/campaigns/CampaignProvider": { useCampaignClock: () => null },
  })[name] ?? {}, exports);
  const slides = ["one", "two"].map((id) => ({ id, title: id, primaryCta: { href: "/", label: id } }));
  function render(allSlides) {
    hook = 0;
    effects.length = 0;
    const element = exports.default({ allSlides });
    element.type(element.props);
    return effects.find((deps) => deps.length === 7);
  }
  const first = render(slides);
  const second = render(slides.map((slide) => ({ ...slide })));
  assert.ok(first);
  assert.deepEqual(second, first);
});

test("server queries recover after a timeout, API returns 503, and SSR keeps only confirmed data", async () => {
  const compile = async (file, require) => {
    const source = await readFile(new URL(file, import.meta.url), "utf8");
    const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
    const exports = {};
    new Function("require", "exports", "setTimeout", compiled)(require, exports, (fn, delay) => setTimeout(fn, Math.min(delay, 30)));
    return exports;
  };
  const policy = await import("./lib/campaigns/policy.ts");
  let mode = "valid";
  const row = { _id: "one", slug: "test", state: "published", startsAt: new Date(start), endsAt: new Date(end), advertAt: new Date(advert), priority: 1, content: campaign };
  const query = (value) => ({ sort() { return this; }, maxTimeMS() { return this; }, lean() {
    if (mode === "timeout") return new Promise(() => {});
    if (mode === "error") return Promise.reject(new Error("unavailable"));
    return Promise.resolve(mode === "empty" ? (Array.isArray(value) ? [] : null) : value);
  } });
  const mocks = {
    react: { cache: (fn) => fn }, "next/cache": { unstable_noStore() {} },
    "@/lib/mongodb": async () => {}, "@/model/StorefrontCampaign": { find: () => query([row]), findOne: (filter) => query(filter.slug ? row : null) },
    "./policy": policy,
  };
  const server = await compile("./lib/campaigns/storefront.ts", (name) => mocks[name]);
  const api = await compile("./app/api/campaigns/active/route.ts", (name) => ({
    "@/lib/campaigns/storefront": server, "next/server": { NextResponse: { json: (body, options) => ({ body, status: options.status ?? 200 }) } },
  })[name]);
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    const valid = await api.GET();
    assert.equal(valid.status, 200);
    assert.equal(valid.body.campaigns.length, 1);
    mode = "timeout";
    assert.equal((await api.GET()).status, 503);
    const fallback = await server.snapshot();
    assert.equal(fallback.confirmedAt, valid.body.confirmedAt);
    assert.deepEqual(fallback.campaigns, valid.body.campaigns);
    mode = "error";
    await assert.rejects(server.findLanding("test"), /unavailable/);
    server.invalidateCampaignSnapshot();
    assert.equal((await server.snapshot()).confirmedAt, null);
    mode = "empty";
    const stopped = await api.GET();
    assert.equal(stopped.status, 200);
    assert.deepEqual(stopped.body.campaigns, []);
    assert.equal(await server.findLanding("test"), null);
    mode = "valid";
    assert.equal((await api.GET()).body.campaigns.length, 1);
  } finally {
    console.warn = originalWarn;
    server.invalidateCampaignSnapshot();
  }
});

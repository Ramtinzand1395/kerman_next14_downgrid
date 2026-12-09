import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  invalidateLandingTaxonomy,
  readLandingTaxonomy,
} from "./lib/landing-taxonomy-cache.ts";

const oldTaxonomy = {
  categories: [{ _id: "category", name: "Old category", slug: "old" }],
  tags: [],
};
const newTaxonomy = {
  categories: [{ _id: "category", name: "New category", slug: "new" }],
  tags: [],
};

afterEach(invalidateLandingTaxonomy);

test("concurrent reads share one load and completed data expires after 60 seconds", async (t) => {
  let now = 0;
  let loads = 0;
  t.mock.method(Date, "now", () => now);
  const load = async () => {
    loads += 1;
    return oldTaxonomy;
  };

  const pending = readLandingTaxonomy(load);
  assert.equal(readLandingTaxonomy(load), pending);
  now = 90_000;
  assert.equal(await pending, oldTaxonomy);
  now += 59_999;
  assert.equal(await readLandingTaxonomy(load), oldTaxonomy);
  assert.equal(loads, 1);
  now += 1;
  await readLandingTaxonomy(load);
  assert.equal(loads, 2);
});

test("invalidation reloads data even if the earlier read is still pending", async () => {
  const { promise, resolve } = Promise.withResolvers();
  const earlierRequest = readLandingTaxonomy(() => promise);
  invalidateLandingTaxonomy();

  const laterRequest = readLandingTaxonomy(async () => newTaxonomy);
  assert.equal(await laterRequest, newTaxonomy);
  resolve(oldTaxonomy);
  assert.equal(await earlierRequest, oldTaxonomy);
  assert.equal(readLandingTaxonomy(async () => oldTaxonomy), laterRequest);
});

test("a failed read is retried on the next request", async () => {
  await assert.rejects(readLandingTaxonomy(async () => {
    throw new Error("Temporary database error");
  }), /Temporary database error/);

  assert.equal(await readLandingTaxonomy(async () => newTaxonomy), newTaxonomy);
});

export type CategoryRecord = {
  _id: { toString(): string };
  name: string;
  slug: string;
  parent?: { toString(): string } | null;
};

export type TagRecord = {
  _id: { toString(): string };
  name: string;
  slug: string;
};

type LandingTaxonomy = {
  categories: CategoryRecord[];
  tags: TagRecord[];
};

type CacheEntry = {
  result: Promise<LandingTaxonomy>;
  expiresAt: number;
};

const TAXONOMY_TTL_MS = 60_000;

declare global {
  var kermanatariLandingTaxonomyCache: CacheEntry | undefined;
}

export function invalidateLandingTaxonomy() {
  globalThis.kermanatariLandingTaxonomyCache = undefined;
}

export function readLandingTaxonomy(
  load: () => Promise<LandingTaxonomy>,
): Promise<LandingTaxonomy> {
  const cached = globalThis.kermanatariLandingTaxonomyCache;
  if (cached && Date.now() < cached.expiresAt) return cached.result;

  const entry: CacheEntry = {
    result: Promise.resolve().then(load),
    expiresAt: Infinity,
  };

  globalThis.kermanatariLandingTaxonomyCache = entry;
  void entry.result.then(
    () => {
      entry.expiresAt = Date.now() + TAXONOMY_TTL_MS;
    },
    () => {
      if (globalThis.kermanatariLandingTaxonomyCache === entry) {
        invalidateLandingTaxonomy();
      }
    },
  );

  return entry.result;
}

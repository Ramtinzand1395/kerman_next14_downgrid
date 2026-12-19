import { cache } from "react";
import { unstable_noStore as noStore } from "next/cache";
import { Types } from "mongoose";
import dbConnect from "@/lib/mongodb";
import StorefrontCampaign from "@/model/StorefrontCampaign";
import type { CampaignInput, CampaignRecord } from "@/validations/storefront-campaign";
import { boundaries, SNAPSHOT_MAX_AGE, type CampaignSnapshot } from "./policy";

type Stored = {
  _id: Types.ObjectId;
  slug: string;
  state: CampaignRecord["state"];
  startsAt: Date | null;
  endsAt: Date | null;
  advertAt: Date | null;
  priority: number;
  content: Omit<CampaignInput, "slug" | "startsAt" | "endsAt" | "advertAt" | "priority">;
  revision: number;
  audit?: { actor: string; action: string; at: Date }[];
};

export type AdminCampaign = CampaignRecord & { revision: number; audit?: Stored["audit"] };
const publicFields = "slug state startsAt endsAt advertAt priority content";

function unpack(row: Stored): CampaignRecord {
  return {
    ...row.content,
    id: String(row._id),
    slug: row.slug,
    state: row.state,
    startsAt: row.startsAt?.toISOString() ?? null,
    endsAt: row.endsAt?.toISOString() ?? null,
    advertAt: row.advertAt?.toISOString() ?? null,
    priority: row.priority,
  };
}

export function adminCampaign(row: Stored): AdminCampaign {
  return { ...unpack(row), revision: row.revision, audit: row.audit };
}

export function pack(input: CampaignInput) {
  const { slug, startsAt, endsAt, advertAt, priority, ...content } = input;
  return { slug, startsAt, endsAt, advertAt: advertAt ?? startsAt, priority, content };
}

const queryTimeout = 1_500;
const snapshotTimeout = 2_500;
type SnapshotCache = { generation: number; last?: CampaignSnapshot; pending?: Promise<CampaignSnapshot> };
const scope = globalThis as typeof globalThis & { storefrontCampaignCache?: SnapshotCache };
const shared = scope.storefrontCampaignCache ??= { generation: 0 };

export function invalidateCampaignSnapshot() {
  shared.generation++;
  shared.last = undefined;
  shared.pending = undefined;
}

class CampaignReadTimeout extends Error {}

async function withinReadDeadline<T>(work: (expired: () => boolean) => Promise<T>): Promise<T> {
  let timedOut = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(() => timedOut),
      new Promise<T>((_, reject) => {
        timeout = setTimeout(() => { timedOut = true; reject(new CampaignReadTimeout()); }, snapshotTimeout);
      }),
    ]);
  } finally { clearTimeout(timeout); }
}

async function readSnapshot(): Promise<CampaignSnapshot> {
  const generation = shared.generation;
  try {
    const result = await withinReadDeadline(async (expired) => {
      await dbConnect();
      if (expired()) throw new CampaignReadTimeout();
      const now = new Date();
      const filter = { state: "published", deletedAt: null, endsAt: { $gt: now } };
      const [rows, future] = await Promise.all([
        StorefrontCampaign.find({ ...filter, advertAt: { $lte: now } }, publicFields)
          .sort({ priority: -1, startsAt: -1, _id: 1 }).maxTimeMS(queryTimeout).lean<Stored[]>(),
        StorefrontCampaign.findOne({ ...filter, advertAt: { $gt: now } }, { advertAt: 1 })
          .sort({ advertAt: 1 }).maxTimeMS(queryTimeout).lean<Pick<Stored, "advertAt">>(),
      ]);
      const campaigns = rows.map((row) => {
        const { description: _description, landing, ...campaign } = unpack(row);
        return { ...campaign, landing: { enabled: landing.enabled } };
      });
      const serverNow = now.getTime();
      const next = Math.min(future?.advertAt?.getTime() ?? Infinity,
        ...campaigns.flatMap(boundaries).filter((time) => time > serverNow));
      return { serverNow, confirmedAt: serverNow, campaigns, nextAt: Number.isFinite(next) ? next : null };
    });
    if (generation !== shared.generation) throw new Error("Campaign snapshot invalidated");
    shared.last = result;
    return result;
  } catch (error) {
    console.warn("Storefront campaign snapshot unavailable", { reason: error instanceof CampaignReadTimeout ? "timeout" : "read failed" });
    throw new Error("Campaign snapshot unavailable");
  }
}

export function freshSnapshot(): Promise<CampaignSnapshot> {
  noStore();
  if (shared.pending) return shared.pending;
  const pending = readSnapshot().finally(() => {
    if (shared.pending === pending) shared.pending = undefined;
  });
  shared.pending = pending;
  return pending;
}

export const snapshot = cache(async (): Promise<CampaignSnapshot> => {
  try {
    return await freshSnapshot();
  } catch {
    const serverNow = Date.now();
    const last = shared.last;
    if (last && last.confirmedAt != null && serverNow - last.confirmedAt < SNAPSHOT_MAX_AGE) {
      return { ...last, serverNow };
    }
    shared.last = undefined;
    return { serverNow, confirmedAt: null, campaigns: [], nextAt: null };
  }
});

export const findLanding = cache(async (slug: string) => {
  noStore();
  try {
    const row = await withinReadDeadline(async (expired) => {
      await dbConnect();
      if (expired()) throw new CampaignReadTimeout();
      return StorefrontCampaign.findOne({
        slug, deletedAt: null, state: "published", advertAt: { $lte: new Date() },
        "content.landing.enabled": true,
      }, publicFields).maxTimeMS(queryTimeout).lean<Stored>();
    });
    return row ? unpack(row) : null;
  } catch (error) {
    console.warn("Storefront campaign landing unavailable", { reason: error instanceof CampaignReadTimeout ? "timeout" : "read failed" });
    throw new Error("Campaign landing unavailable");
  }
});

export async function listAdminCampaigns() {
  const rows = await StorefrontCampaign.find({ deletedAt: null }).select("-audit")
    .sort({ updatedAt: -1 }).lean<Stored[]>();
  return rows.map(adminCampaign);
}

export async function getAdminCampaign(id: string) {
  const row = await StorefrontCampaign.findOne({ _id: id, deletedAt: null }).lean<Stored>();
  return row ? adminCampaign(row) : null;
}

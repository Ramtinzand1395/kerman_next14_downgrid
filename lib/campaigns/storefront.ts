import { cache } from "react";
import { unstable_noStore as noStore } from "next/cache";
import { Types } from "mongoose";
import dbConnect from "@/lib/mongodb";
import StorefrontCampaign from "@/model/StorefrontCampaign";
import type { CampaignInput, CampaignRecord } from "@/validations/storefront-campaign";
import { boundaries, type CampaignSnapshot } from "./policy";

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

export const snapshot = cache(async (): Promise<CampaignSnapshot> => {
  noStore();
  try {
    const work = async () => {
      await dbConnect();
      const now = new Date();
      const filter = { state: "published", deletedAt: null, endsAt: { $gt: now } };
      const [rows, future] = await Promise.all([
        StorefrontCampaign.find({ ...filter, advertAt: { $lte: now } }, publicFields)
          .sort({ priority: -1, startsAt: -1, _id: 1 }).maxTimeMS(350).lean<Stored[]>(),
        StorefrontCampaign.findOne({ ...filter, advertAt: { $gt: now } }, { advertAt: 1 })
          .sort({ advertAt: 1 }).maxTimeMS(350).lean<Pick<Stored, "advertAt">>(),
      ]);
      const campaigns = rows.map((row) => {
        const { description: _description, landing, ...campaign } = unpack(row);
        return { ...campaign, landing: { enabled: landing.enabled } };
      });
      const serverNow = now.getTime();
      const next = Math.min(future?.advertAt?.getTime() ?? Infinity,
        ...campaigns.flatMap(boundaries).filter((time) => time > serverNow));
      return { serverNow, campaigns, nextAt: Number.isFinite(next) ? next : null };
    };
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work(),
        new Promise<CampaignSnapshot>((_, reject) => {
          timeout = setTimeout(() => reject(new Error("Campaign query timeout")), 450);
        }),
      ]);
    } finally { clearTimeout(timeout); }
  } catch {
    return { serverNow: Date.now(), campaigns: [], nextAt: Date.now() + 60_000 };
  }
});

export const findLanding = cache(async (slug: string) => {
  noStore();
  try {
    await dbConnect();
    const row = await StorefrontCampaign.findOne({
      slug, deletedAt: null, state: "published", advertAt: { $lte: new Date() },
      "content.landing.enabled": true,
    }, publicFields).maxTimeMS(500).lean<Stored>();
    return row ? unpack(row) : null;
  } catch { return null; }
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

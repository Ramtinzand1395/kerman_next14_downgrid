import { ok, parseBody } from "@/lib/loyalty/api";
import { audit, warningsFor, withCampaignAdmin } from "@/lib/campaigns/admin";
import { listAdminCampaigns, pack } from "@/lib/campaigns/storefront";
import StorefrontCampaign from "@/model/StorefrontCampaign";
import { campaignSchema } from "@/validations/storefront-campaign";

export const dynamic = "force-dynamic";

export function GET() {
  return withCampaignAdmin(null, async () => ok({ items: await listAdminCampaigns(), serverNow: Date.now() }));
}

export function POST(request: Request) {
  return withCampaignAdmin(null, async (actor) => {
    const { data, error } = await parseBody(request, campaignSchema);
    if (error || !data) return error!;
    const row = await StorefrontCampaign.create({ ...pack(data), state: "draft", audit: [audit(actor, "create")] });
    const id = String(row._id);
    return ok({ item: { ...data, id, revision: 0, state: "draft" }, warnings: await warningsFor(data, id) }, 201);
  });
}

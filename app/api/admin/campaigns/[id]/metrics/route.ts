import { GoogleAuth } from "google-auth-library";
import { z } from "zod";
import { fail, ok, withRateLimit } from "@/lib/loyalty/api";
import { withCampaignAdmin } from "@/lib/campaigns/admin";
import { getAdminCampaign } from "@/lib/campaigns/storefront";

const responseSchema = z.object({
  rows: z.array(z.object({
    dimensionValues: z.array(z.object({ value: z.string() })),
    metricValues: z.array(z.object({ value: z.string() })),
  })).optional(),
  metadata: z.object({ subjectToThresholding: z.boolean().optional(), dataLossFromOtherRow: z.boolean().optional() }).optional(),
});

const googleAuth = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/analytics.readonly"] });
const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tehran" });

export function GET(_: Request, { params: { id } }: { params: { id: string } }) {
  return withCampaignAdmin(id, async (actor) => {
    const limited = withRateLimit("campaign-metrics:" + actor, { limit: 30, windowMs: 60_000 });
    if (limited) return limited;
    const campaign = await getAdminCampaign(id);
    if (!campaign) return fail("کمپین یافت نشد", 404);
    const property = process.env.GA4_CAMPAIGN_PROPERTY_ID?.trim() ?? "";
    const from = campaign.advertAt ?? campaign.startsAt;
    if (!/^[1-9]\d+$/.test(property) || !from || campaign.state === "draft" || Date.parse(from) > Date.now()) {
      return ok({ metrics: null });
    }
    const filter = (fieldName: string, value: string) => ({
      filter: { fieldName, stringFilter: { matchType: "EXACT", value, caseSensitive: true } },
    });
    try {
      const client = await googleAuth.getClient();
      const run = async (metric: string, event?: string) => {
        const campaignFilter = filter("customEvent:storefront_campaign_id", id);
        const dimensionFilter = event ? { andGroup: { expressions: [campaignFilter, filter("eventName", event)] } } : campaignFilter;
        const { data } = await client.request({
          url: "https://analyticsdata.googleapis.com/v1beta/properties/" + property + ":runReport",
          method: "POST", timeout: 5000,
          data: {
            dateRanges: [{ startDate: date.format(new Date(Date.parse(from) - 86_400_000)), endDate: "today" }],
            dimensions: [{ name: "eventName" }], metrics: [{ name: metric }], dimensionFilter, limit: 100,
          },
        });
        const parsed = responseSchema.parse(data);
        if (parsed.metadata?.subjectToThresholding || parsed.metadata?.dataLossFromOtherRow) return {};
        return Object.fromEntries((parsed.rows ?? []).flatMap((row) => {
          const key = row.dimensionValues[0]?.value;
          const amount = Number(row.metricValues[0]?.value);
          return key && Number.isFinite(amount) && amount >= 0 ? [[key, amount]] : [];
        }));
      };
      const count = await run("eventCount");
      const sales = count.purchase ? await run("customEvent:value_toman", "purchase").catch(() => ({} as Record<string, number>)) : {};
      const impressions = count.view_promotion;
      const clicks = count.select_promotion;
      const metrics = {
        impressions, clicks, ctr: impressions && clicks !== undefined ? 100 * clicks / impressions : undefined,
        landings: count.campaign_landing_view, signups: count.sign_up, orders: count.purchase,
        sales: sales.purchase,
      };
      return ok({ metrics: Object.values(metrics).some((value) => value !== undefined) ? metrics : null });
    } catch {
      return ok({ metrics: null });
    }
  });
}

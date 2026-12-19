import { NextResponse } from "next/server";
import { freshSnapshot } from "@/lib/campaigns/storefront";

export const dynamic = "force-dynamic";

export async function GET() {
  const headers = { "Cache-Control": "private, no-store, max-age=0" };
  try {
    return NextResponse.json(await freshSnapshot(), { headers });
  } catch {
    return NextResponse.json({ error: "Campaign status unavailable" }, { status: 503, headers });
  }
}

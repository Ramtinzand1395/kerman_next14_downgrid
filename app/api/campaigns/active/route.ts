import { NextResponse } from "next/server";
import { snapshot } from "@/lib/campaigns/storefront";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(await snapshot(), {
    headers: { "Cache-Control": "private, no-store, max-age=0" },
  });
}

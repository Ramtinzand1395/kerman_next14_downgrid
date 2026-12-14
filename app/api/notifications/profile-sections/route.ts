import { NextResponse } from "next/server";
import { getNotificationSession } from "@/lib/notifications/session";
import { getProfileUnreadCounts } from "@/lib/notifications/service";

export const dynamic = "force-dynamic";

export async function GET() {
  const actor = await getNotificationSession();
  if (!actor) return NextResponse.json({ error: "ابتدا وارد حساب کاربری شوید." }, { status: 401 });
  const counts = await getProfileUnreadCounts(actor.session.user.id);
  return NextResponse.json({ counts }, { headers: { "Cache-Control": "private, no-store" } });
}

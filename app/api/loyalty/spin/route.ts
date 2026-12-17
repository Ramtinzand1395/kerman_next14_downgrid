import { z } from "zod";
import { fail, ok, parseBody, requireUser, withRateLimit } from "@/lib/loyalty/api";
import { getSpinStatus, spin } from "@/lib/loyalty/spin.service";

export const dynamic = "force-dynamic";
const requestSchema = z.object({ requestId: z.uuid() });

export async function GET() {
  const auth = await requireUser();
  if ("error" in auth) return auth.error;
  const response = ok(await getSpinStatus(auth.userId));
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export async function POST(req: Request) {
  const auth = await requireUser();
  if ("error" in auth) return auth.error;
  const limited = withRateLimit(`spin:${auth.userId}`, { limit: 12, windowMs: 60_000 });
  if (limited) return limited;
  const { data, error } = await parseBody(req, requestSchema);
  if (error || !data) return error ?? fail("درخواست نامعتبر است");
  try {
    const result = await spin(auth.userId, data.requestId);
    return result.ok ? ok(result) : fail(result.error, result.status);
  } catch (error) {
    console.error("Spin transaction failed", error);
    return fail("گردونه در دسترس نیست؛ برای بازیابی نتیجه دوباره تلاش کنید", 503);
  }
}

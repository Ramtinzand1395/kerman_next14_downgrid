import mongoose from "mongoose";
import Address from "@/model/Address";
import { fail, ok, requireAdmin } from "@/lib/loyalty/api";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const { id } = await params;
  if (!mongoose.isValidObjectId(id)) return fail("شناسه کاربر معتبر نیست", 400);

  const addresses = await Address.find({ userId: id }).sort({ createdAt: -1 })
    .select("province city address plaque unit postalCode recipientName phone isDefault").lean();
  const response = ok(addresses);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

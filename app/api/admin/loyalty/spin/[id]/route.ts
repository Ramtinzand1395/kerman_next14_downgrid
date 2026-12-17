// app/api/admin/loyalty/spin/[id]/route.ts
import { checkSpinPrize } from "@/lib/loyalty/spin.service";
import { SpinPrize } from "@/model/Loyalty Club/SpinHistory";
import { fail, ok, parseBody, requireAdmin } from "@/lib/loyalty/api";
import { spinPrizeUpdateSchema } from "@/validations/loyalty.validation";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: Request, ctx: Ctx) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const { id } = await ctx.params;
  const { data, error } = await parseBody(req, spinPrizeUpdateSchema);
  if (error) return error;
  const current = await SpinPrize.findById(id).lean();
  if (!current) return fail("جایزه یافت نشد", 404);
  const invalid = await checkSpinPrize({ ...current, ...data });
  if (invalid) return fail(invalid, 422);
  const doc = await SpinPrize.findOneAndUpdate(
    { _id: id, updatedAt: current.updatedAt },
    { $set: data! },
    { returnDocument: "after" },
  );
  if (!doc) return fail("جایزه تغییر کرده است. فهرست را دوباره بارگذاری کنید.", 409);
  return ok(doc);
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const { id } = await ctx.params;
  // SpinHistory points to this record and already has a display snapshot.
  const doc = await SpinPrize.findByIdAndUpdate(
    id,
    { $set: { isActive: false } },
    { returnDocument: "after" },
  );
  if (!doc) return fail("جایزه یافت نشد", 404);
  return ok({ done: true });
}

// app/api/admin/loyalty/wallet/route.ts
// GET: جستجو/مشاهده کیف پول کاربران — POST: هدیه اعتبار — PATCH: تعدیل دستی
import { NextRequest } from "next/server";
import Wallet from "@/model/Loyalty Club/Wallet";
import { fail, ok, parseBody, requireAdmin } from "@/lib/loyalty/api";
import { credit, debit } from "@/lib/loyalty/wallet.service";
import { adminAdjustSchema, adminGiftSchema } from "@/validations/loyalty.validation";
import { getSettings } from "@/lib/loyalty/experience.service";
import { createHash } from "node:crypto";
import { accountMutationIsSameOrigin } from "@/lib/account-email";
import User from "@/model/User";
import { storeCustomerMobile } from "@/lib/store-customer-account";
import { notifyUser } from "@/lib/notifications/service";

export async function GET(req: NextRequest) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;

  const rawMobile = req.nextUrl.searchParams.get("mobile");
  if (rawMobile !== null) {
    const mobile = storeCustomerMobile(rawMobile);
    if (!mobile) return fail("شماره موبایل معتبر نیست.", 422);
    const user = await User.findOne({ mobile }).select("username mobile").lean();
    if (!user) return fail("کاربری با این شماره موبایل پیدا نشد.", 404);
    const wallet = await Wallet.findOne({ user: user._id }).select("balance -_id").lean();
    return ok({ user, balance: wallet?.balance ?? 0 });
  }

  const userId = req.nextUrl.searchParams.get("userId");
  if (userId) {
    const wallet = await Wallet.findOne({ user: userId }).populate("user", "username mobile").lean();
    return ok(wallet);
  }

  const page = Math.max(1, Number(req.nextUrl.searchParams.get("page")) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.nextUrl.searchParams.get("limit")) || 20));
  const [items, total] = await Promise.all([
    Wallet.find().sort({ balance: -1 }).skip((page - 1) * limit).limit(limit).populate("user", "username mobile").lean(),
    Wallet.countDocuments(),
  ]);
  return ok({ items, total, page, pages: Math.ceil(total / limit) });
}

function mutationRequest(req: Request, actor: string, payload: object) {
  const request = req.headers.get("Idempotency-Key")?.trim();
  if (!request || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(request)) return null;
  return {
    idempotencyKey: "admin-wallet:" + request.toLowerCase(),
    requestFingerprint: createHash("sha256").update(JSON.stringify([req.method, actor, payload])).digest("hex"),
  };
}

// هدیه اعتبار
export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;

  if (!accountMutationIsSameOrigin(req)) return fail("درخواست نامعتبر است.", 403);
  const { data, error } = await parseBody(req, adminGiftSchema);
  if (error) return error;
  const request = mutationRequest(req, auth.userId, data!);
  if (!request) return fail("شناسه عملیات کیف پول الزامی است.", 400);
  if (!await User.exists({ _id: data!.userId })) return fail("کاربر یافت نشد.", 404);

  const settings = await getSettings();
  const expiresAt =
    data!.expiresInDays && data!.expiresInDays > 0
      ? new Date(Date.now() + data!.expiresInDays * 86_400_000)
      : settings.wallet.giftExpiryDays > 0
        ? new Date(Date.now() + settings.wallet.giftExpiryDays * 86_400_000)
        : undefined;

  const result = await credit({
    userId: data!.userId,
    amount: data!.amount,
    type: "gift",
    ...request,
    description: data!.description ?? "هدیه مدیریت",
    expiresAt,
    performedBy: auth.userId,
    notify: {
      title: "هدیه دریافت کردید",
      message: `مبلغ ${data!.amount.toLocaleString("fa-IR")} تومان هدیه به کیف پول شما اضافه شد.${data!.description ? ` ${data!.description}` : ""}`,
    },
  });

  if (!result.ok) return fail(result.error ?? "خطا در اعطای هدیه", result.conflict ? 409 : 400);
  return ok({ balance: result.balance });
}

// تعدیل دستی (مثبت یا منفی)
export async function PATCH(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;

  if (!accountMutationIsSameOrigin(req)) return fail("درخواست نامعتبر است.", 403);
  const { data, error } = await parseBody(req, adminAdjustSchema);
  if (error) return error;
  const request = mutationRequest(req, auth.userId, data!);
  if (!request) return fail("شناسه عملیات کیف پول الزامی است.", 400);
  if (!await User.exists({ _id: data!.userId })) return fail("کاربر یافت نشد.", 404);

  const result =
    data!.amount > 0
      ? await credit({
          userId: data!.userId,
          amount: data!.amount,
          type: "admin_adjust",
          ...request,
          description: data!.description,
          performedBy: auth.userId,
          notify: null,
        })
      : await debit({
          userId: data!.userId,
          amount: Math.abs(data!.amount),
          type: "admin_adjust",
          ...request,
          description: data!.description,
          performedBy: auth.userId,
        });

        

  if (!result.ok) return fail(result.error ?? "خطا در تعدیل", result.conflict ? 409 : 400);
  await notifyUser({
    userId: data!.userId,
    title: "موجودی کیف پول اصلاح شد",
    message: `موجودی کیف پول شما توسط مدیریت ${data!.amount > 0 ? "افزایش" : "کاهش"} یافت (${Math.abs(data!.amount).toLocaleString("fa-IR")} تومان).${data!.description ? ` ${data!.description}` : ""}`,
    type: "WALLET_ADJUSTED",
    category: "wallet",
    link: "/my-profile?step=8",
    priority: "high",
    senderType: "admin",
    senderId: auth.userId,
    eventKey: "WALLET_ADJUSTED:" + request.idempotencyKey,
  }).catch(() => undefined);
  return ok({ balance: result.balance });
}

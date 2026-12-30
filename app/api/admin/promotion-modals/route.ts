import { ok, fail, parseBody, requireAdmin } from "@/lib/loyalty/api";
import PromotionView from "@/model/PromotionView";
import PromotionModal from "@/model/PromotionModal";
import Coupon from "@/model/Loyalty Club/Coupon";
import { promotionSchema } from "@/validations/promotion.validation";

export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  if (auth.role !== "superadmin") return fail("دسترسی غیرمجاز", 403);
  const [items, coupons] = await Promise.all([
    PromotionModal.find({ deletedAt: null }).sort({ priority: -1, createdAt: -1 })
      .populate("coupon", "code title isActive perUserLimit value type").lean(),
    Coupon.find({ perUserLimit: 1, isActive: true }).sort({ createdAt: -1 })
      .limit(200).select("code title type value minPurchaseAmount maxDiscountAmount products categories expiresAt").lean(),
  ]);
  const reports = await PromotionView.aggregate([
    { $match: { promotion: { $in: items.map(item => item._id) } } },
    { $group: {
      _id: "$promotion", viewers: { $sum: 1 }, views: { $sum: "$views" },
      clicks: { $sum: "$clicks" }, closes: { $sum: "$closes" },
      mobile: { $sum: "$mobile" }, mobileClicks: { $sum: "$mobileClicks" }, mobileCloses: { $sum: "$mobileCloses" },
    } },
  ]);
  const breakdown = await PromotionView.aggregate([
    { $match: { promotion: { $in: items.map(item => item._id) } } },
    { $project: { promotion: 1, entries: { $objectToArray: "$pages" } } },
    { $unwind: "$entries" },
    { $group: { _id: { promotion: "$promotion", page: "$entries.k" }, count: { $sum: "$entries.v" } } },
  ]);
  const stats = new Map(reports.map(row => [String(row._id), { ...row, pages: {} }]));
  for (const row of breakdown) stats.get(String(row._id.promotion)).pages[row._id.page] = row.count;
  return ok({ items: items.map(item => ({ ...item, stats: stats.get(String(item._id)) })), coupons });
}

export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  if (auth.role !== "superadmin") return fail("دسترسی غیرمجاز", 403);
  const { data, error } = await parseBody(req, promotionSchema);
  if (error) return error;
  const coupon = data!.coupon && await Coupon.findOne({ _id: data!.coupon, perUserLimit: 1 });
  if (data!.coupon && !coupon) return fail("برای این پیام، کدی با محدودیت یک بار برای هر کاربر انتخاب کنید.", 422);
  return ok(await PromotionModal.create(data!), 201);
}

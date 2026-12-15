import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import dbConnect from "@/lib/mongodb";
import { invalidateLandingTaxonomy } from "@/lib/landing-taxonomy-cache";
import Tag from "@/model/Tag";
import Product from "@/model/Product";

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "کاربر وارد نشده" }, { status: 401 });
    }

    if (session.user.role !== "superadmin") {
      return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 403 });
    }

    const { id } = await params;

    if (!id || !id.match(/^[0-9a-fA-F]{24}$/)) {
      return NextResponse.json({ error: "آی‌دی نامعتبر است" }, { status: 400 });
    }

    const tag = await Tag.findById(id).select("_id").lean();
    if (!tag) {
      return NextResponse.json({ error: "برچسب پیدا نشد" }, { status: 404 });
    }

    // A tag is optional on products; remove its references before deletion.
    await Product.updateMany({ tags: id }, { $pull: { tags: id } });
    await Tag.deleteOne({ _id: id });
    invalidateLandingTaxonomy();

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: "خطا در حذف دسته" }, { status: 500 });
  }
}

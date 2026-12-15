import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { authOptions } from "../../auth/[...nextauth]/options";
import dbConnect from "@/lib/mongodb";
import { invalidateLandingTaxonomy } from "@/lib/landing-taxonomy-cache";
import Category from "@/model/Category";
import mongoose from "mongoose";
import { isRetiredGamingCategory } from "@/lib/catalog/category-seo";

// GET
export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  await dbConnect();
  const session = await getServerSession(authOptions);

  if (!session?.user) {
    return NextResponse.json({ error: "کاربر وارد نشده" }, { status: 401 });
  }

  if (session.user.role !== "superadmin") {
    return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 403 });
  }

  try {
    const categories = await Category.find()
      .populate("parent")
      .sort({ _id: -1 }); // چون Prisma از id استفاده می‌کرد، اینجا _id

    return NextResponse.json(categories.filter(({ slug, name }) => !isRetiredGamingCategory(slug) && !isRetiredGamingCategory(name)));
  } catch (err) {
    console.error(err);
    return NextResponse.json(
      { error: "مشکل در دریافت دسته‌ها" },
      { status: 500 }
    );
  }
}

// POST
export async function POST(req: Request) {
  await dbConnect();
  const session = await getServerSession(authOptions);

  if (!session?.user) {
    return NextResponse.json({ error: "کاربر وارد نشده" }, { status: 401 });
  }

  if (session.user.role !== "superadmin") {
    return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 403 });
  }

  try {
    const body = await req.json();
    if ([body.name, body.slug].some((value) => typeof value === "string" && isRetiredGamingCategory(value))) {
      return NextResponse.json({ error: "این دسته‌بندی از کاتالوگ حذف شده است." }, { status: 409 });
    }
    const parentId = body.parentId ? String(body.parentId).trim() : null;
    if (parentId && !mongoose.isValidObjectId(parentId)) {
      return NextResponse.json(
        { error: "دسته‌بندی والد نامعتبر است" },
        { status: 400 },
      );
    }
    const parent = parentId ? await Category.findById(parentId).select("slug name").lean() : null;
    if (parentId && (!parent || isRetiredGamingCategory(parent.slug) || isRetiredGamingCategory(parent.name))) {
      return NextResponse.json(
        { error: "دسته‌بندی والد وجود ندارد" },
        { status: 400 },
      );
    }

    const newCategory = await Category.create({
      name: body.name,
      slug: body.slug,
      parent: parentId,
    });

    invalidateLandingTaxonomy();
    return NextResponse.json(newCategory);
  } catch (err) {
    console.error(err);
    return NextResponse.json(
      { error: "دسته‌بندی ساخته نشد؛ دوباره تلاش کنید." },
      { status: 500 }
    );
  }
}

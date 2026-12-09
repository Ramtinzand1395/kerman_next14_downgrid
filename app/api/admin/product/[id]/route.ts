import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import dbConnect from "@/lib/mongodb";
import Product from "@/model/Product";
import { validateCatalogReferences, resolveUsedConsoleTagIds } from "@/lib/catalogReferences";
import { notifyLowInventory } from "@/lib/notifications/events";
import {
  buildProductWriteInput,
  isNonNegativeSafeInteger,
  ProductInputValidationError,
  resolveOnlineStock,
} from "@/lib/productInput";
import { findCatalogIdentityConflict } from "@/lib/catalogIdentity";
import {
  collectCatalogIdentities,
  differenceCatalogIdentities,
} from "@/lib/pos/catalog-identities";
import {
  saveProductWithCatalogChange,
  appendCatalogChange,
  runCatalogTransaction,
  softDeleteProductWithCatalogChange,
} from "@/lib/pos/catalog-outbox";
import { BarcodeError } from "@/lib/pos/barcode-registry";
import { hasInventoryStateChanged } from "@/lib/pos/catalog-changes";
import { getOnlineStock, usesOnlineStock, type Stock } from "@/lib/product-inventory";
import { accountMutationIsSameOrigin } from "@/lib/account-email";

type InventoryLineInput = { variantId?: string; stock?: unknown; onlineStock?: unknown };

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: "کاربر وارد نشده" }, { status: 401 });
  if (session.user.role !== "superadmin" || !accountMutationIsSameOrigin(req)) {
    return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 403 });
  }
  const { id } = await params;
  const body = await req.json().catch(() => null);
  const version = body?.expectedInventoryVersion;
  const lines: InventoryLineInput[] = body?.items;
  if (!/^[0-9a-f]{24}$/i.test(id) || !isNonNegativeSafeInteger(version) ||
      !Array.isArray(lines) || !lines.length || lines.some(line => !line || !isNonNegativeSafeInteger(line.stock))) {
    return NextResponse.json({ error: "اطلاعات موجودی نامعتبر است." }, { status: 400 });
  }

  try {
    return await runCatalogTransaction(async (transaction) => {
      const product = await Product.findOne({ _id: id, deletedAt: null }).session(transaction);
      if (!product) return NextResponse.json({ error: "محصول پیدا نشد." }, { status: 404 });
      if ((product.inventoryVersion ?? 0) !== version || version >= Number.MAX_SAFE_INTEGER) {
        return NextResponse.json({ error: "موجودی محصول تغییر کرده است. فهرست را تازه‌سازی کنید." }, { status: 409 });
      }

      const multi = product.productType === "multi";
      const seen = new Set<string>();
      for (const line of lines) {
        const key = line.variantId ?? "";
        const item = multi && /^[0-9a-f]{24}$/i.test(key) ? product.variants.id(key) : !multi && !key ? product : null;
        if (!item || seen.has(String(item._id)) || !isNonNegativeSafeInteger(line.stock)) {
          throw new ProductInputValidationError("stock", "کالا یا مدل انتخاب‌شده معتبر نیست.");
        }
        seen.add(String(item._id));
        if (usesOnlineStock(product)) {
          item.onlineStock = resolveOnlineStock(line.onlineStock, line.stock, getOnlineStock(product, item));
        }
        item.stock = line.stock;
      }
      if (product.condition === "used" && product.stock > 0) product.usedUnitSoldAt = undefined;
      if (!product.isModified()) return NextResponse.json({ ok: true });

      product.inventoryVersion = version + 1;
      await product.save({ session: transaction, validateModifiedOnly: true });
      await appendCatalogChange({ product, eventType: "updated", changes: ["inventory"], source: "admin" }, transaction);
      return NextResponse.json({ ok: true });
    });
  } catch (error) {
    if (error instanceof ProductInputValidationError || (error as Error).name === "ValidationError") {
      return NextResponse.json({ error: "موجودی‌ها باید عدد صحیح نامنفی باشند و موجودی آنلاین از انبار بیشتر نباشد." }, { status: 400 });
    }
    console.error("[inventory] quick update failed", error);
    return NextResponse.json({ error: "ویرایش موجودی انجام نشد." }, { status: 500 });
  }
}
export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await dbConnect();

    const { id } = await params;
    if (!id || !id.match(/^[0-9a-fA-F]{24}$/)) {
      return NextResponse.json({ error: "آی‌دی نامعتبر است" }, { status: 400 });
    }
    const session = await getServerSession(authOptions);
    if (!session?.user)
      return NextResponse.json({ error: "کاربر وارد نشده" }, { status: 401 });

    if (session.user.role !== "superadmin")
      return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 403 });

    const body = await req.json();
    const catalogReferences = await validateCatalogReferences(
      body?.category,
      body?.tags,
    );
    if (!catalogReferences.ok) {
      return NextResponse.json(
        { error: catalogReferences.error, field: catalogReferences.error.includes("برچسب") ? "tags" : "category" },
        { status: 400 },
      );
    }
    const product = await Product.findById(id).select("+purchasePrices");
    if (!product) {
      return NextResponse.json({ error: "محصول پیدا نشد" }, { status: 404 });
    }

    const existingVariantIds = (product.variants ?? []).map((variant: any) =>
      String(variant._id),
    );
    const {
      productData: validatedProductData,
      removedVariantIds,
      purchasePrices,
    } = buildProductWriteInput(body, {
      mode: "update",
      categorySlug: catalogReferences.categorySlug,
      previousCondition: product.condition,
      previousReport: product.usedConsole?.toObject({ flattenMaps: true }),
      previousDigital: product.isDigital,
      productId: id,
      existingVariantIds,
      existingPurchasePrices: product.purchasePrices,
      existingOnlineStock: new Map([
        ["single", getOnlineStock(product)],
        ...(product.variants ?? []).map((variant: Stock & { _id: unknown }) => [String(variant._id), getOnlineStock(product, variant)] as const),
      ]),
      existingDefaultVariantId: product.defaultVariantId
        ? String(product.defaultVariantId)
        : null,
    });

    if (validatedProductData.condition === "used" && !validatedProductData.sku) {
      validatedProductData.sku = product.sku || `SKU-${product._id}`;
    }
    const previousProduct = product.toObject({ depopulate: true });
    const previousStatus = product.status;
    const nextProduct = { ...previousProduct, ...validatedProductData };
    const isStockChanged = hasInventoryStateChanged(
      previousProduct,
      nextProduct,
    );

    const previousCosts: Map<string, number> = product.purchasePrices ?? new Map();
    const costsChanged = previousCosts.size !== Object.keys(purchasePrices).length ||
      Object.entries(purchasePrices).some(([key, value]) => previousCosts.get(key) !== value);

    const automaticTags = await resolveUsedConsoleTagIds(
      catalogReferences.categorySlug,
      catalogReferences.tagIds,
      validatedProductData.condition,
      product.condition,
    );
    if (validatedProductData.status === "published" && automaticTags.missing.length > 0) {
      throw new ProductInputValidationError("tags", "تگ‌های خودکار کنسول در فهرست تگ‌ها موجود نیستند: " + automaticTags.missing.join("، ") + ". ابتدا تگ‌ها را از بخش مدیریت تگ‌ها ایجاد کنید.");
    }

    const productData = {
      ...validatedProductData,
      ...(costsChanged ? { purchasePrices } : {}),
      category: catalogReferences.categoryId,
      tags: automaticTags.tagIds,
      catalogRevision: (product.catalogRevision ?? 0) + 1,
      ...(isStockChanged
        ? { inventoryVersion: (product.inventoryVersion ?? 0) + 1 }
        : {}),
    };

    const changedIdentities = differenceCatalogIdentities(
      collectCatalogIdentities(productData),
      collectCatalogIdentities(product.toObject()),
    );
    const identityConflict = await findCatalogIdentityConflict(
      changedIdentities,
      id,
    );
    if (identityConflict) {
      return NextResponse.json(
        {
          error:
            identityConflict.kind === "sku"
              ? `SKU (${identityConflict.value}) قبلاً برای محصول دیگری استفاده شده است.`
              : `بارکد (${identityConflict.value}) قبلاً برای محصول دیگری استفاده شده است.`,
        },
        { status: 409 },
      );
    }

    const version = product.inventoryVersion ?? 0;
    if (body.expectedInventoryVersion !== undefined && body.expectedInventoryVersion !== version) {
      return NextResponse.json({ error: "موجودی محصول تغییر کرده است. فرم را دوباره باز کنید." }, { status: 409 });
    }
    product.$where = { inventoryVersion: version === 0 ? { $in: [0, null] } : version };
    product.$locals.removedVariantIds = removedVariantIds;
    if (productData.stock > 0 || productData.condition !== "used") product.usedUnitSoldAt = undefined;
    product.set(productData);
    const Update = await saveProductWithCatalogChange({
      product,
      previous: previousProduct,
    });

    if (
      Update?.status === "published" &&
      Number(Update.stock) <= 5 &&
      (isStockChanged || previousStatus !== "published")
    ) {
      await notifyLowInventory([Update._id]).catch((error) =>
        console.error("[notifications] product inventory event failed:", error),
      );
    }
    return NextResponse.json(Update);
  } catch (err: any) {
    if (err instanceof BarcodeError) {
      return NextResponse.json({ error: "ثبت بارکد محصول امکان‌پذیر نیست.", code: err.code }, { status: err.status });
    }
    console.error("❌ Product Update Error:", err);

    if (err?.name === "DocumentNotFoundError" || err?.name === "VersionError") {
      return NextResponse.json({ error: "دستگاه تغییر کرده است. فرم را دوباره باز کنید." }, { status: 409 });
    }
    if (err instanceof ProductInputValidationError) {
      return NextResponse.json({ error: err.message, field: err.field }, { status: 400 });
    }

    // خطاهای اعتبارسنجی Mongoose را به پیام فارسی تبدیل می‌کنیم
    if (err?.name === "ValidationError" && err?.errors) {
      const fieldNames: Record<string, string> = {
        title: "عنوان محصول",
        slug: "نامک (slug)",
        mainImage: "تصویر اصلی",
        category: "دسته‌بندی",
        price: "قیمت",
        stock: "موجودی",
        brand: "برند",
        description: "توضیحات",
        purchasePrice: "قیمت خرید",
        discountPrice: "قیمت تخفیف",
        sku: "SKU",
        barcode: "بارکد",
        variants: "مدل‌های محصول",
        usedConsole: "گزارش تست دستگاه",
        faqs: "پرسش و پاسخ محصول",
        specifications: "مشخصات فنی",
        images: "گالری تصاویر",
        seoTitle: "عنوان سئو",
        metaDescription: "توضیحات سئو",
      };

      const messages = Object.values(err.errors).map((e: any) => {
        const path = String(e.path || "");
        const label = fieldNames[path] ||
          (path.startsWith("faqs") ? "سوالات متداول" :
          path.startsWith("specifications") ? "مشخصات فنی" :
          path.startsWith("variants") ? "مدل‌های محصول" : path || "اطلاعات محصول");
        if (e.kind === "required") return `${label} الزامی است؛ آن را تکمیل کنید.`;
        if (e.kind === "min" || e.kind === "max") return `مقدار «${label}» خارج از محدوده مجاز است.`;
        if (e.kind === "enum") return `مقدار «${label}» از گزینه‌های معتبر انتخاب نشده است.`;
        return `مقدار «${label}» قابل ذخیره نیست. نوع و مقدار این فیلد را بررسی کنید.`;
      });

      return NextResponse.json(
        { error: messages.join("، "), field: Object.keys(err.errors)[0] || "body" },
        { status: 400 },
      );
    }

    // خطای تکراری بودن (مثلاً slug یا sku تکراری)
    if (err?.code === 11000) {
      const field = Object.keys(err?.keyPattern || {})[0];
      const label =
        field === "slug" ? "آدرس محصول (اسلاگ)" : field === "sku" ? "SKU" : field === "barcode" ? "بارکد" : "شناسه محصول";
      return NextResponse.json(
        { error: `${label} قبلاً استفاده شده است. مقدار جدیدی وارد کنید.`, field: field || "slug" },
        { status: 400 },
      );
    }

    return NextResponse.json(
      { error: "به‌روزرسانی محصول در سرور ناموفق بود. اطلاعات فرم محفوظ است؛ اتصال سرور و پایگاه داده را بررسی کنید یا دوباره تلاش کنید." },
      { status: 500 },
    );
  }
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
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

    const product = await softDeleteProductWithCatalogChange(id);
    if (!product) {
      return NextResponse.json({ error: "محصول پیدا نشد" }, { status: 404 });
    }

    // Soft deletion deliberately keeps the Product document and every order,
    // payment, coupon, cashback, comment, and favorite reference intact.
    // Public and POS catalog queries exclude deletedAt, while the outbox emits
    // a remove event for already-synced POS clients.
    return NextResponse.json({ success: true, deletedAt: product.deletedAt });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: "خطا در حذف محصول" }, { status: 500 });
  }
}

# مهاجرت دسته‌بندی لوازم گیمینگ

اسکریپت با Node.js 24 اجرا می‌شود. `CATEGORY_MIGRATION_URI` را در محیط اجرا روی MongoDB موردنظر تنظیم کنید و نام همان دیتابیس را صریحاً بدهید. اجرای Apply و Rollback به replica set نیاز دارد.

```powershell
node scripts/migrate-gaming-accessories.mjs --database kerman_local
node scripts/migrate-gaming-accessories.mjs --database kerman_local --mapping product-category-map.json
node scripts/migrate-gaming-accessories.mjs --database kerman_local --mapping product-category-map.json --apply
node scripts/migrate-gaming-accessories.mjs --database kerman_local --rollback
```

دو فرمان اول پیش‌نمایش هستند. گزارش، دسته‌های حذف‌شدنی، فرزندان منتقل‌شدنی، محصولات مستقیم و محصولات زیرمجموعه را مشخص می‌کند. در فایل نگاشت، برای هر شناسهٔ محصول مستقیم، اسلاگ دستهٔ مقصد موجود و مرتبط را وارد کنید. اگر حتی یک محصول مقصد معتبر نداشته باشد، Apply متوقف می‌شود. وابستگی‌های گزارش‌شده در کوپن، کش‌بک و کمپین‌های باز را قبل از تغییر ساختار بررسی کنید.

Apply والد زیرمجموعه‌ها را به `accessories` تغییر می‌دهد، نگاشت تأییدشدهٔ محصولات مستقیم را اعمال می‌کند و دستهٔ قدیمی را حذف می‌کند. مسیرهای محصول و زیرمجموعه‌ها با اسلاگ فعلی کار می‌کنند. نسخهٔ پشتیبان اسناد تغییرکرده پیش از تغییر در مجموعهٔ `catalog_migration_backups` همان دیتابیس و در همان تراکنش ثبت می‌شود. Rollback آخرین اجرای موفق را برمی‌گرداند. اگر بعد از اجرا دستهٔ محصول یا والد زیرمجموعه تغییر کرده باشد، Rollback متوقف می‌شود تا ویرایش بعدی بازنویسی نشود.

مسیر قدیمی `/category/gaming-accessories` و نام‌های فارسی و انگلیسی آن در مسیر دسته‌بندی یا فیلتر `/products?category=…` با ۳۰۱ به `/category/accessories` می‌رسند. فیلترهای دیگر حفظ می‌شوند و شمارهٔ صفحه از ابتدا محاسبه می‌شود. نسخهٔ قدیمی دسته در Sitemap درج نمی‌شود. پس از انتشارِ تأییدشده، همین مسیرها، مقصد ۳۰۱ و `/sitemap.xml` را در Search Console بررسی کنید.

"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import { canAccessDashboardPath } from "@/lib/dashboard-access";
import Link from "@/app/components/navigation/NavigationFeedback";
import {
  Home,
  Users,
  Layers3,
  Tag,
  Menu,
  X,
  ShoppingBag,
  PlusCircle,
  FilePenLine,
  Newspaper,
  ChevronDown,
  Sparkles,
  Megaphone,
  PanelTop,
  Package,
  ReceiptText,
  ClipboardList,
  Trophy,
  Bell,
  CalendarClock,
  MessageSquareText,
  Truck,
  Gamepad2,
  PanelRightClose,
  PanelRightOpen,
} from "lucide-react";
import AddProductDrawer from "./drawers/AddProductDrawer";
import AddCategoryDrawer from "./drawers/AddCategoryDrawer";
import AddTagDrawer from "./drawers/AddTagDrawer";

type DrawerAction = "addProduct" | "addCategory" | "addTag";

interface NavItem {
  label: string;
  icon: typeof Home;
  href?: string;
  action?: DrawerAction;
  children?: NavItem[];
}

const navItems: NavItem[] = [
  { label: "نمای کلی", href: "/dashboard", icon: Layers3 },
  { label: "نظرات", href: "/dashboard/reviews", icon: MessageSquareText },
  { label: "اعلان‌ها", href: "/dashboard/notifications", icon: Bell },
  { label: "وبلاگ", href: "/dashboard/blogs", icon: Newspaper },
  { label: "تنظیمات ارسال", href: "/dashboard/shipping", icon: Truck },
  {
    label: "فروش و سفارش‌ها", icon: ClipboardList,
    children: [
      { label: "سفارش‌های محصول", href: "/dashboard/orders", icon: ShoppingBag },
      { label: "فروش‌های صندوق", href: "/dashboard/pos-sales", icon: ReceiptText },
    ],
  },
  {
    label: "خدمات بازی", icon: Gamepad2,
    children: [
      { label: "سفارش‌های دستی", href: "/dashboard/store-order", icon: FilePenLine },
      { label: "نوبت‌ها", href: "/dashboard/appointments", icon: CalendarClock },
    ],
  },
  {
    label: "محصولات", icon: Package,
    children: [
      { label: "فهرست محصولات", href: "/dashboard/products", icon: ShoppingBag },
      { label: "افزودن محصول", action: "addProduct", icon: PlusCircle },
      { label: "دسته‌بندی‌ها", action: "addCategory", icon: Layers3 },
      { label: "برچسب‌ها", action: "addTag", icon: Tag },
    ],
  },
  {
    label: "مشتریان و کاربران", icon: Users,
    children: [
      { label: "کاربران", href: "/dashboard/users", icon: Users },
      { label: "باشگاه و کیف پول", href: "/dashboard/loyalty", icon: Trophy },
    ],
  },
  {
    label: "بازاریابی", icon: Megaphone,
    children: [
      { label: "کمپین‌ها", href: "/dashboard/campaigns", icon: Sparkles },
      { label: "پیام‌های تبلیغاتی سایت", href: "/dashboard/promotion-modals", icon: PanelTop },
    ],
  },
];

function matchesPath(path: string, href?: string) {
  return path === href || (!!href && href !== "/dashboard" && href !== "/" && path.startsWith(href + "/"));
}

export default function DashboardSidebar() {
  const pathname = usePathname();
  const { data: session } = useSession();
  const role = session?.user?.role;

  const visibleNavItems = navItems.flatMap((item): NavItem[] => {
    if (role === "superadmin") return [item];
    if (role !== "admin") return [];
    if (item.children) {
      return item.children.filter(child => child.href && canAccessDashboardPath(role, child.href));
    }
    return item.href && canAccessDashboardPath(role, item.href) ? [item] : [];
  });
  const [expanded, setExpanded] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [openMenus, setOpenMenus] = useState<string[]>(["فروش و سفارش‌ها"]);
  const [activeDrawer, setActiveDrawer] = useState<DrawerAction | null>(null);
  const showLabels = expanded || mobileOpen;

  useEffect(() => {
    setMobileOpen(false);
    const group = navItems.find(item => item.children?.some(child => matchesPath(pathname, child.href)));
    if (group) setOpenMenus(prev => prev.includes(group.label) ? prev : [...prev, group.label]);
  }, [pathname]);

  useEffect(() => {
    if (!mobileOpen) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileOpen(false);
    };
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, []);

  const toggleMenu = (label: string) => {
    setOpenMenus((prev) =>
      prev.includes(label) ? prev.filter((item) => item !== label) : [...prev, label]
    );
  };

  const handleAction = (action?: DrawerAction) => {
    setMobileOpen(false);
    if (action) setActiveDrawer(action);
  };

  const closeDrawer = () => setActiveDrawer(null);
  const handleLinkClick = () => setMobileOpen(false);
  return (
    <>
      <button
        title="باز کردن منو" aria-expanded={mobileOpen} aria-controls="admin-sidebar"
        onClick={() => setMobileOpen(true)}
        className="fixed right-3 top-3 z-50 rounded-xl border border-teal-200 bg-white p-2.5 text-teal-700 shadow-lg md:hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-600"
      >
        <Menu className="h-5 w-5" />
      </button>

      {mobileOpen && (
        <div
          onClick={() => setMobileOpen(false)}
          className="fixed inset-0 z-40 bg-slate-950/45 backdrop-blur-sm md:hidden"
        />
      )}

      <aside id="admin-sidebar"
        className={`dashboard-sidebar fixed right-0 top-0 z-50 shrink-0 h-full flex-col overflow-hidden md:static md:flex
        ${expanded ? "md:w-72" : "md:w-20"}
        ${mobileOpen ? "flex w-72 max-w-[90vw]" : "hidden"}`}
      >
        <div className="flex min-h-[76px] items-center justify-between gap-2 border-b border-slate-100 px-4 py-4">
          <div className={showLabels ? "flex min-w-0 items-center gap-3" : "hidden"}>
            <span aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-teal-100 bg-teal-50 text-teal-700">
              <Gamepad2 className="h-6 w-6" />
            </span>
            {showLabels && (
              <div className="min-w-0 text-right">
                <p className="truncate text-[11px] font-medium tracking-wide text-slate-500">مدیریت فروشگاه</p>
                <h2 className="truncate text-base font-black text-slate-900">Kerman <span className="text-teal-700">Atari</span></h2>
              </div>
            )}
          </div>
          <button type="button" title={expanded ? "جمع کردن منو" : "باز کردن منو"} aria-label={expanded ? "جمع کردن منو" : "باز کردن منو"}
            onClick={() => setExpanded(prev => !prev)} className="hidden rounded-lg p-2 text-slate-500 transition hover:bg-slate-100 hover:text-teal-700 md:inline-flex">
            {expanded ? <PanelRightClose className="h-5 w-5" /> : <PanelRightOpen className="h-5 w-5" />}
          </button>
          <button type="button" title="بستن منو" aria-label="بستن منو" onClick={() => setMobileOpen(false)}
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 md:hidden">
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav aria-label="منوی مدیریت" className="min-h-0 flex-1 space-y-1 overflow-y-auto px-3 py-5 text-sm">
          {visibleNavItems.map((item) => {
            const isOpen = openMenus.includes(item.label);
            const directActive = matchesPath(pathname, item.href);
            const childActive = item.children?.some(child => matchesPath(pathname, child.href) || (!!child.action && child.action === activeDrawer));

            if (item.children) {
              return (
                <div key={item.label} className="rounded-xl bg-slate-50/70">
                  <button
                    title={item.label}
                    aria-expanded={isOpen}
                    onClick={() => {
                      if (!showLabels) {
                        setExpanded(true);
                        if (isOpen) return;
                      }
                      toggleMenu(item.label);
                    }}
                    className={`flex w-full items-center justify-between rounded-lg px-3 min-h-11 font-bold transition-colors ${
                      childActive ? "bg-teal-50 text-teal-800" : "text-slate-600 hover:bg-teal-50 hover:text-teal-800"
                    }`}
                  >
                    <span className="flex items-center gap-3">
                      <item.icon className="h-5 w-5 shrink-0" />
                      {showLabels && item.label}
                    </span>

                    {showLabels && (
                      <ChevronDown className={`h-5 w-5 shrink-0 transition ${isOpen ? "rotate-180" : ""}`} />
                    )}
                  </button>

                  {showLabels && isOpen && (
                    <div className="mt-1 space-y-1 mr-4 border-r border-teal-100 pr-2">
                      {item.children.map((sub) => {
                        const isActive = matchesPath(pathname, sub.href);

                        if (sub.action) {
                          return (
                            <button
                              key={sub.label}
                              onClick={() => handleAction(sub.action)}
                              className="flex w-full items-center gap-3 rounded-lg px-3 min-h-11 text-right text-slate-600 transition hover:bg-teal-50 hover:text-teal-800"
                            >
                              <sub.icon className="h-5 w-5 shrink-0" />
                              {showLabels && sub.label}
                            </button>
                          );
                        }

                        return (
                          <Link
                            key={sub.label}
                            href={sub.href!}
                            aria-current={isActive ? "page" : undefined}
                            onClick={handleLinkClick}
                            className={`flex items-center gap-3 rounded-lg px-3 min-h-11 transition-colors ${
                              isActive
                                ? "border-r-2 border-teal-600 bg-teal-50 text-teal-800 font-bold"
                                : "text-slate-600 hover:bg-teal-50 hover:text-teal-800"
                            }`}
                          >
                            <sub.icon className="h-5 w-5 shrink-0" />
                            {showLabels && sub.label}
                          </Link>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            }

            return (
              <Link
                key={item.label}
                href={item.href!}
                title={item.label}
                aria-current={directActive ? "page" : undefined}
                onClick={handleLinkClick}
                className={`flex items-center gap-3 rounded-xl px-3 min-h-11 transition-colors ${
                  directActive
                    ? "border-r-2 border-teal-600 bg-teal-50 text-teal-800 font-bold"
                    : "text-slate-600 hover:bg-teal-50 hover:text-teal-800"
                }`}
              >
                <item.icon className="h-5 w-5 shrink-0" />
                {showLabels && item.label}

              </Link>
            );
          })}
        </nav>
        {(role === "admin" || role === "superadmin") && (
          <div className="shrink-0 border-t border-slate-100 p-3">
            <Link
              href="/"
              onClick={handleLinkClick}
              title="بازگشت به سایت"
              aria-label="بازگشت به سایت"
              className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-teal-700 text-sm font-bold text-white hover:bg-teal-800"
            >
              <Home className="h-5 w-5 shrink-0" />
              {showLabels && "بازگشت به سایت"}
            </Link>
          </div>
        )}
      </aside>

      {activeDrawer === "addProduct" && <AddProductDrawer onClose={closeDrawer} />}
      {activeDrawer === "addCategory" && <AddCategoryDrawer onClose={closeDrawer} />}
      {activeDrawer === "addTag" && <AddTagDrawer onClose={closeDrawer} />}
    </>
  );
}

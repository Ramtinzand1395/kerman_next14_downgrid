"use client";

import {
  CalendarClock,
  ClipboardList,
  Dices,
  Gift,
  Heart,
  KeyRound,
  MapPinHouse,
  LogOut,
  MessageCircle,
  MessageSquareText,
  ShoppingBasket,
  Trophy,
  UserRound,
  WalletCards,
  type LucideIcon,
} from "lucide-react";
import { signOut, useSession } from "next-auth/react";
import { useEffect, useState } from "react";
import { NOTIFICATION_UPDATED_EVENT } from "@/app/components/notifications/events";
import type { ProfileUnreadCounts } from "@/lib/notifications/profile-sections";
import Link from "@/app/components/navigation/NavigationFeedback";
import { PROFILE_STEPS, profileRoute, type ProfileSection } from "@/lib/profileRoutes";

const entries: { section: ProfileSection; title: string; icon: LucideIcon }[] = [
  { section: "profile", title: "اطلاعات شخصی", icon: UserRound },
  { section: "orders", title: "سفارش‌های محصولات", icon: ShoppingBasket },
  { section: "services", title: "نوبت‌ها و خدمات من", icon: ClipboardList },
  { section: "accounts", title: "اکانت‌های من", icon: KeyRound },
  { section: "appointments", title: "دریافت نوبت", icon: CalendarClock },
  { section: "wallet", title: "کیف پول و پرداخت", icon: WalletCards },
  { section: "addresses", title: "آدرس‌ها", icon: MapPinHouse },
  { section: "favorites", title: "علاقه‌مندی‌ها", icon: Heart },
  { section: "comments", title: "نظرات من", icon: MessageSquareText },
  { section: "loyalty", title: "باشگاه مشتریان", icon: Trophy },
  { section: "spin", title: "گردونه شانس", icon: Dices },
  { section: "conversations", title: "گفتگوهای پشتیبانی", icon: MessageCircle },
];

export default function Sidebar({ activeStep, onSelect }: { activeStep?: number; onSelect?: () => void }) {
  const { data: session } = useSession();
  const userId = session?.user?.id;
  const [unread, setUnread] = useState<{ userId: string; counts: ProfileUnreadCounts }>();

  useEffect(() => {
    if (!userId) return;
    let active: AbortController | undefined;
    const refresh = async () => {
      active?.abort();
      const controller = new AbortController();
      active = controller;
      try {
        const response = await fetch("/api/notifications/profile-sections", { signal: controller.signal, cache: "no-store" });
        if (response.ok) {
          const { counts } = await response.json();
          if (!controller.signal.aborted) setUnread({ userId, counts });
        }
      } catch {
        // Keep the last count while the request is offline.
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 45_000);
    window.addEventListener("focus", refresh);
    window.addEventListener(NOTIFICATION_UPDATED_EVENT, refresh);
    return () => {
      active?.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener(NOTIFICATION_UPDATED_EVENT, refresh);
    };
  }, [userId]);

  return (
    <nav
      aria-label="منوی پنل کاربری"
      className={onSelect ? "" : "hidden h-fit min-w-0 self-start rounded-2xl border border-slate-200/80 bg-white p-2 shadow-sm lg:sticky lg:top-32 lg:col-start-1 lg:row-start-1 lg:block lg:p-4 lg:text-right"}
    >
      <ul className={`grid grid-cols-2 gap-1.5 ${onSelect ? "" : "lg:grid-cols-1"}`}>
        {entries.map(({ section, title, icon: Icon }) => {
          const isActive = activeStep === PROFILE_STEPS[section];
          const count = unread?.userId === userId ? unread?.counts[section] ?? 0 : 0;
          return (
            <li key={section} className="min-w-0">
              <Link
                href={profileRoute(section)}
                scroll={false} onClick={onSelect}
                prefetch={false}
                aria-current={isActive ? "page" : undefined}
                className={`flex min-h-11 items-center gap-2 rounded-xl border px-2.5 py-2 text-xs font-semibold leading-5 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 sm:text-sm ${
                  isActive
                    ? "border-indigo-700 bg-indigo-700 text-white"
                    : "border-transparent bg-slate-50 text-slate-700 hover:border-indigo-200 hover:bg-indigo-50 hover:text-indigo-800"
                }`}
              >
                <Icon aria-hidden="true" className={`h-4 w-4 shrink-0 ${isActive ? "" : "text-indigo-600"}`} />
                <span className="min-w-0 [overflow-wrap:anywhere]">{title}</span>
                {count > 0 && <span className="mr-auto shrink-0 rounded-full bg-rose-600 px-2 py-0.5 text-[11px] font-bold text-white" aria-label={`${count.toLocaleString("fa-IR")} اعلان خوانده‌نشده`}>{count.toLocaleString("fa-IR")}</span>}
              </Link>
            </li>
          );
        })}
        <li className="min-w-0">
          <Link href={profileRoute("loyalty")} scroll={false} onClick={onSelect} prefetch={false} className="flex min-h-11 items-center gap-2 rounded-xl border border-indigo-100 bg-indigo-50 px-2.5 py-2 text-xs font-semibold leading-5 text-indigo-800 hover:border-indigo-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 sm:text-sm">
            <Gift aria-hidden="true" className="h-4 w-4 shrink-0" />
            <span className="min-w-0 [overflow-wrap:anywhere]">دعوت از دوستان</span>
          </Link>
        </li>
        <li className={onSelect ? "min-w-0" : "min-w-0 xl:hidden"}>
          <button
            type="button"
            onClick={() => { void signOut({ callbackUrl: "/" }); }}
            className="flex min-h-11 w-full items-center gap-2 rounded-xl bg-slate-50 px-2.5 py-2 text-start text-xs font-semibold leading-5 text-red-600 hover:bg-red-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 sm:text-sm"
          >
            <LogOut aria-hidden="true" className="h-4 w-4 shrink-0" />
            خروج از حساب
          </button>
        </li>
      </ul>
    </nav>
  );
}

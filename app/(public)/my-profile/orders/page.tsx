import type { Metadata } from "next";
import ProfilePanel from "../ProfilePanel";
import MyStoreOrders from "../MyStoreOrders";

export const metadata: Metadata = { title: "سفارش‌های محصولات", robots: { index: false, follow: false } };

export default function ProductOrdersPage() {
  return <ProfilePanel section="orders"><h1 className="mb-4 text-lg font-black text-slate-900">سفارش‌های محصولات</h1><MyStoreOrders /></ProfilePanel>;
}

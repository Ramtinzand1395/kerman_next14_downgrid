import { Suspense } from "react";
import type { Metadata } from "next";
import { PageLoading } from "@/app/components/loading/LoadingSystem";
import ProfilePanel from "../ProfilePanel";
import MyGameOrders from "../MyGameOrders";

export const metadata: Metadata = { title: "نوبت‌ها و خدمات من", robots: { index: false, follow: false } };

export default function MyServicesPage() {
  return <ProfilePanel section="services"><Suspense fallback={<PageLoading />}><MyGameOrders /></Suspense></ProfilePanel>;
}

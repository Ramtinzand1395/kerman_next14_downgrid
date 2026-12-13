export const dynamic = "force-dynamic";

import type { Metadata } from "next";
import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import { Suspense } from "react";
import CartPage from "./CartPage";
import { PageLoading } from "@/app/components/loading/LoadingSystem";
import { getStoreShippingSettings } from "@/lib/shippingSettings";
import { findCheckoutAppointment, isPayableAppointment } from "@/lib/appointments/checkout";
import { serviceCheckoutPath } from "@/lib/profileRoutes";
import dbConnect from "@/lib/mongodb";

export const metadata: Metadata = {
  alternates: {
    canonical: "/cart",
  },
  robots: {
    index: false,
    follow: false,
  },
};

interface CartPageProps {
  searchParams?: {
    step?: string | string[];
    appointment?: string;
  };
}

export default async function page({ searchParams }: CartPageProps) {
  const session = await getServerSession(authOptions);
  const appointmentId = typeof searchParams?.appointment === "string" && /^[a-f0-9]{24}$/i.test(searchParams.appointment)
    ? searchParams.appointment.toLowerCase() : undefined;

  if (!session) {
    const requestedStep = Array.isArray(searchParams?.step)
      ? searchParams.step[0]
      : searchParams?.step;
    const safeStep = ["1", "2", "3"].includes(requestedStep ?? "")
      ? requestedStep
      : undefined;
    const callbackUrl = appointmentId ? serviceCheckoutPath(appointmentId) : safeStep ? `/cart?step=${safeStep}` : "/cart";

    redirect(`/auth/login?callbackUrl=${encodeURIComponent(callbackUrl)}`);
  }
  const shippingSettings = await getStoreShippingSettings();
  if (appointmentId) await dbConnect();
  const appointment = appointmentId && session.user?.id ? await findCheckoutAppointment(appointmentId, session.user.id) : null;
  const service = appointment && isPayableAppointment(appointment) && appointment.payment?.status !== "paid"
    ? { id: String(appointment._id), amount: appointment.pricing.finalAmount, fulfillment: appointment.fulfillment, trackingCode: appointment.trackingCode }
    : null;

  return (
    <Suspense fallback={<PageLoading />}>
      <CartPage shippingSettings={shippingSettings} service={service} invalidService={Boolean(searchParams?.appointment && !service)} />
    </Suspense>
  );
}

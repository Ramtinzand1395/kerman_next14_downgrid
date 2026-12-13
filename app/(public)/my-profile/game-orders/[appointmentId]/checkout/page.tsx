import { redirect } from "next/navigation";
import { serviceCheckoutPath } from "@/lib/profileRoutes";

export default function LegacyServiceCheckoutPage({ params }: { params: { appointmentId: string } }) {
  redirect(serviceCheckoutPath(params.appointmentId));
}

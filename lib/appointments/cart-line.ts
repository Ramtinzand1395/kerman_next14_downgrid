import type { findCheckoutAppointment } from "./checkout";
import { installationKnownGameTotal, installationFeeFromQuote, isCopyInstallation } from "./games";

export type ServiceCartLine = {
  kind: "service";
  id: string;
  serviceType: string;
  device: string;
  fulfillment: string;
  trackingCode: string;
  description: string;
  gameNames: string[];
  gameCount: number;
  servicePrice: number;
  gamePrice?: number | null;
  installationPrice?: number | null;
  courierFee: number;
  discount: number;
  amount: number;
};

export function appointmentCartLine(appointment: NonNullable<Awaited<ReturnType<typeof findCheckoutAppointment>>>): ServiceCartLine {
  const { pricing } = appointment;
  const amount = pricing.finalAmount;
  const discount = Math.max(pricing.totalDiscountAmount ?? 0, pricing.discountAmount ?? 0,
    (pricing.serviceDiscountAmount ?? 0) + (pricing.shippingDiscountAmount ?? 0));
  const courierFee = pricing.shippingBaseAmount ?? (pricing.shippingFinalAmount ?? 0) + (pricing.shippingDiscountAmount ?? 0);
  const games = appointment.selectedGames ?? [];
  const servicePrice = pricing.serviceBaseAmount ?? pricing.baseAmount ?? Math.max(0, amount + discount - courierFee);
  const gamePrice = isCopyInstallation(appointment) ? installationKnownGameTotal(games) : undefined;
  return {
    kind: "service",
    id: String(appointment._id),
    serviceType: appointment.serviceType,
    device: appointment.device,
    fulfillment: appointment.fulfillment,
    trackingCode: appointment.trackingCode,
    description: appointment.description ?? "",
    gameNames: games.slice(0, 4).map(({ name }: { name: string }) => name),
    gameCount: games.length,
    servicePrice,
    gamePrice,
    installationPrice: isCopyInstallation(appointment) ? installationFeeFromQuote(games, servicePrice) : undefined,
    courierFee,
    discount,
    amount,
  };
}

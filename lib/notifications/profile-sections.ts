import { PROFILE_STEPS, type ProfileSection } from "../profileRoutes.ts";

export type ProfileUnreadCounts = Partial<Record<ProfileSection, number>>;

type NotificationDestination = {
  link?: string | null;
  entityType?: string | null;
  category?: string | null;
};

export function profileNotificationSection({ link, entityType, category }: NotificationDestination): ProfileSection | undefined {
  if (typeof link === "string" && link.startsWith("/") && !link.startsWith("//")) {
    const url = new URL(link, "https://profile.invalid");
    if (url.pathname === "/my-profile") {
      const step = url.searchParams.get("step");
      if (step === "5" || step === "7") return url.searchParams.get("ordersTab") === "games" ? "services" : "orders";
      const section = (Object.keys(PROFILE_STEPS) as ProfileSection[]).find((key) => String(PROFILE_STEPS[key]) === step);
      if (section) return section;
    }
    if (/^\/my-profile\/(?:services|game-orders)(?:\/|$)/.test(url.pathname)) return "services";
    if (/^\/my-profile\/orders(?:\/|$)/.test(url.pathname)) return "orders";
    if (/^\/my-profile\/accounts(?:\/|$)/.test(url.pathname)) return "accounts";
  }
  switch (entityType) {
    case "Appointment": return "services";
    case "Order": return category === "wallet" ? "wallet" : "orders";
    case "Comment": return "comments";
    case "DeliveryReview":
    case "ServiceReview": return "services";
    case "SupportConversation":
    case "ContactMessage": return "conversations";
    case "WalletTransaction": return "wallet";
    case "CustomerGameOrder": return "services";
  }
  switch (category) {
    case "request": return "services";
    case "order": return "orders";
    case "payment":
    case "wallet": return "wallet";
    case "account": return "profile";
    case "loyalty": return "loyalty";
    case "support": return "conversations";
  }
}

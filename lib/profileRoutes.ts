export const PROFILE_STEPS = {
  profile: 1,
  favorites: 2,
  addresses: 3,
  comments: 4,
  orders: 5,
  appointments: 6,
  services: 7,
  wallet: 8,
  loyalty: 9,
  spin: 10,
  conversations: 11,
  accounts: 12,
} as const;

export type ProfileSection = keyof typeof PROFILE_STEPS;

export const serviceCheckoutPath = (id: string) => `/cart?appointment=${encodeURIComponent(id)}`;
export const serviceCartKey = "checkout:appointment";

export function profileRoute(
  section: ProfileSection,
  params: Record<string, string | null | undefined> = {},
) {
  const pathname = section === "orders" ? "/my-profile/orders"
    : section === "services" ? "/my-profile/services" : "/my-profile";
  const search = new URLSearchParams(pathname === "/my-profile" ? { step: String(PROFILE_STEPS[section]) } : {});
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  return search.size ? `${pathname}?${search}` : pathname;
}

export function legacyProfileOrdersPath(search: URLSearchParams) {
  const step = Number(search.get("step"));
  if (step !== PROFILE_STEPS.orders && step !== PROFILE_STEPS.services) return null;
  const target = profileRoute(search.get("ordersTab") === "games" ? "services" : "orders");
  const params = new URLSearchParams(search);
  params.delete("step");
  params.delete("ordersTab");
  return params.size ? `${target}?${params}` : target;
}

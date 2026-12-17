import { Iran } from "provinces-and-cities";

export type ShippingMethod =
  | "kerman_local"
  | "national_collect"
  | "tipax"
  | "post_pishtaz";
export type ShippingPaymentTiming = "online" | "on_delivery";
export type ShippingFeeStatus = "fixed" | "pending_carrier";

export interface ShippingDestination {
  province: unknown;
  city: unknown;
  postalCode?: unknown;
  address?: unknown;
}

export class InvalidShippingDestinationError extends Error {
  constructor(message = "آدرس ارسال معتبر نیست.") {
    super(message);
    this.name = "InvalidShippingDestinationError";
  }
}

export type ShippingPaymentType = "PREPAID" | "COLLECT";

export const KERMAN_SHIPPING_COST = 150_000;
const KERMAN_LOCAL_SHIPPING_TITLE = "ارسال به شهرستان کرمان";
const COLLECT_SHIPPING_LABEL = "پس‌کرایه";
const LOCAL_SHIPPING_DESCRIPTION = formatLocalShippingPolicyText(KERMAN_SHIPPING_COST);
export const COLLECT_SHIPPING_NOTE =
  "هزینه حمل هنگام تحویل و طبق تعرفه شرکت حمل‌ونقل دریافت می‌شود.";

type CarrierCollectSetting = {
  enabled: boolean;
  title: string;
  description: string;
};

export const DEFAULT_LOCAL_DISPATCH_TIME = "12:00";
export const SHIPPING_CLOCK_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface StoreShippingSettings {
  version: 1;
  localDelivery: {
    dispatchTime?: string;
    enabled: boolean;
    feeToman: number;
    title: string;
    description: string;
  };
  nationalCollect: {
    enabled: boolean;
    availableForLocalAddresses: boolean;
    title: string;
    description: string;
  };
  tipax: CarrierCollectSetting;
  postPishtaz: CarrierCollectSetting;
  coverage: {
    province: string;
    cities: string[];
    postalCodePrefixes: string[];
  };
}

export const DEFAULT_SHIPPING_SETTINGS: StoreShippingSettings = {
  version: 1,
  localDelivery: {
    dispatchTime: DEFAULT_LOCAL_DISPATCH_TIME,
    enabled: true,
    feeToman: KERMAN_SHIPPING_COST,
    title: KERMAN_LOCAL_SHIPPING_TITLE,
    description: LOCAL_SHIPPING_DESCRIPTION,
  },
  nationalCollect: {
    enabled: true,
    availableForLocalAddresses: true,
    title: "ارسال سراسری پس‌کرایه",
    description: COLLECT_SHIPPING_NOTE,
  },
  tipax: {
    enabled: false,
    title: "ارسال با تیپاکس",
    description: COLLECT_SHIPPING_NOTE,
  },
  postPishtaz: {
    enabled: false,
    title: "ارسال با پست پیشتاز",
    description: COLLECT_SHIPPING_NOTE,
  },
  coverage: {
    province: "کرمان",
    cities: ["کرمان"],
    postalCodePrefixes: [],
  },
};

export function formatLocalShippingPolicyText(feeToman: number): string {
  return `هزینه ارسال در محدوده تحت پوشش: ${feeToman.toLocaleString("fa-IR")} تومان.`;
}

export class ShippingMethodUnavailableError extends Error {
  constructor() {
    super("روش ارسال انتخاب‌شده برای این آدرس در دسترس نیست.");
    this.name = "ShippingMethodUnavailableError";
  }
}

/**
 * Normalizes Persian/Arabic strings:
 * - Trims leading/trailing whitespace
 * - Unifies Arabic Kaf (ك) to Persian Kaf (ک)
 * - Unifies Arabic Yeh (ي) to Persian Yeh (ی)
 * - Strips zero-width characters and Arabic diacritics
 * - Normalizes multiple consecutive whitespace to a single space
 */
export function normalizeCityName(name: unknown): string {
  if (typeof name !== "string") return "";
  return name
    .trim()
    .toLowerCase()
    .replace(/[\u200B-\u200D\uFEFF]/g, "") // ZWNJ, ZWJ, BOM
    .replace(/\u064A/g, "\u06CC") // Arabic Yeh -> Persian Yeh (ي -> ی)
    .replace(/\u0643/g, "\u06A9") // Arabic Kaf -> Persian Kaf (ك -> ک)
    .replace(/[\u064B-\u065F]/g, "") // Diacritics (fatha, damma, etc.)
    .replace(/\s+/g, " ")
    .trim();
}

export interface ShippingCalculation {
  dispatchTime?: string;
  method: ShippingMethod;
  title: string;
  feeToman: number | null;
  /** Legacy alias. New code should use feeToman. */
  cost: number | null;
  paymentTiming: ShippingPaymentTiming;
  feeStatus: ShippingFeeStatus;
  paymentType: ShippingPaymentType;
  isKerman: boolean;
  label: string;
  description: string;
}

export type FreeShippingReason = "loyalty_minimum" | "spin_reward";

export const freeShippingLabels: Record<FreeShippingReason, string> = {
  loyalty_minimum: "ارسال رایگان به دلیل رسیدن به حداقل خرید باشگاه",
  spin_reward: "ارسال رایگان با جایزه گردونه شانس",
};

export interface OrderShippingSnapshot {
  dispatchTime?: string;
  freeReason?: FreeShippingReason;
  method: ShippingMethod;
  title: string;
  feeToman: number | null;
  paymentTiming: ShippingPaymentTiming;
  feeStatus: ShippingFeeStatus;
  destinationCity: string;
  addressSnapshot: Record<string, unknown>;
  trackingCode?: string | null;
}

function digits(value: unknown) {
  return String(value ?? "")
    .replace(/[۰-۹]/g, (character) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(character)))
    .replace(/[^0-9]/g, "");
}

export function isValidIranDestination(destination: ShippingDestination): boolean {
  const province = normalizeCityName(destination?.province);
  const city = normalizeCityName(destination?.city);
  if (!province || !city) return false;

  return Iran.main.some(
    (entry) =>
      normalizeCityName(entry.name) === province &&
      entry.cities.some((entryCity) => normalizeCityName(entryCity) === city),
  );
}

export function assertValidShippingDestination(destination: ShippingDestination) {
  if (!isValidIranDestination(destination)) {
    throw new InvalidShippingDestinationError();
  }
}

function isDestinationInLocalCoverage(
  destination: ShippingDestination,
  settings: StoreShippingSettings = DEFAULT_SHIPPING_SETTINGS,
): boolean {
  if (!isValidIranDestination(destination)) return false;
  const provinceMatches =
    normalizeCityName(destination.province) === normalizeCityName(settings.coverage.province);
  const cityMatches = settings.coverage.cities.some(
    (city) => normalizeCityName(city) === normalizeCityName(destination.city),
  );
  if (!provinceMatches || !cityMatches) return false;

  const prefixes = settings.coverage.postalCodePrefixes.map(digits).filter(Boolean);
  if (prefixes.length === 0) return true;
  const postalCode = digits(destination.postalCode);
  return postalCode.length === 10 && prefixes.some((prefix) => postalCode.startsWith(prefix));
}

export function getAvailableShippingMethods(
  destination: ShippingDestination,
  settings: StoreShippingSettings = DEFAULT_SHIPPING_SETTINGS,
): ShippingCalculation[] {
  assertValidShippingDestination(destination);
  const isLocal = isDestinationInLocalCoverage(destination, settings);
  const methods: ShippingCalculation[] = [];

  // Kerman fixed-price delivery is a baseline checkout method. Keep it
  // available even when an older persisted settings document contains
  // `enabled: false`, which previously made the option disappear entirely.
  if (isLocal) {
    const fee = settings.localDelivery.feeToman;
    methods.push({
      method: "kerman_local",
      dispatchTime: settings.localDelivery.dispatchTime ?? DEFAULT_LOCAL_DISPATCH_TIME,
      title: settings.localDelivery.title,
      feeToman: fee,
      cost: fee,
      paymentTiming: "online",
      feeStatus: "fixed",
      paymentType: "PREPAID",
      isKerman: true,
      label: `${fee.toLocaleString("fa-IR")} تومان`,
      description: formatLocalShippingPolicyText(fee),
    });
  }

  if (
    settings.nationalCollect.enabled &&
    (!isLocal || settings.nationalCollect.availableForLocalAddresses)
  ) {
    methods.push({
      method: "national_collect",
      title: settings.nationalCollect.title,
      feeToman: null,
      cost: null,
      paymentTiming: "on_delivery",
      feeStatus: "pending_carrier",
      paymentType: "COLLECT",
      isKerman: isLocal,
      label: COLLECT_SHIPPING_LABEL,
      description: settings.nationalCollect.description,
    });
  }

  const carrierMethods: Array<{
    method: "tipax" | "post_pishtaz";
    setting: CarrierCollectSetting;
  }> = [
    { method: "tipax", setting: settings.tipax },
    { method: "post_pishtaz", setting: settings.postPishtaz },
  ];
  for (const carrier of carrierMethods) {
    if (!carrier.setting.enabled) continue;
    methods.push({
      method: carrier.method,
      title: carrier.setting.title,
      feeToman: null,
      cost: null,
      paymentTiming: "on_delivery",
      feeStatus: "pending_carrier",
      paymentType: "COLLECT",
      isKerman: isLocal,
      label: "محاسبه توسط شرکت حمل‌ونقل",
      description: carrier.setting.description,
    });
  }

  return methods;
}

/**
 * Calculates shipping details based on destination.
 * - Kerman city: the configured fixed fee, PREPAID
 * - All other cities and provinces: unknown carrier fee, COLLECT (پس‌کرایه)
 */
export function calculateShippingInfo(
  destination: ShippingDestination,
  method?: ShippingMethod | null,
  settings: StoreShippingSettings = DEFAULT_SHIPPING_SETTINGS,
): ShippingCalculation {
  const available = getAvailableShippingMethods(destination, settings);
  const selected = method
    ? available.find((option) => option.method === method)
    : available[0];
  if (!selected) throw new ShippingMethodUnavailableError();
  return selected;
}

export function shippingForServiceCart(selection: ShippingCalculation, hasService: boolean): ShippingCalculation {
  if (!hasService || selection.method !== "kerman_local") return selection;
  return { ...selection, dispatchTime: undefined, feeToman: 0, cost: 0, label: "۰ تومان", description: "هزینهٔ پیک در مبلغ سفارش خدمات لحاظ شده است." };
}

export function createOrderShippingSnapshot(
  selection: ShippingCalculation,
  addressSnapshot: Record<string, unknown>,
): OrderShippingSnapshot {
  return {
    method: selection.method,
    ...(selection.dispatchTime ? { dispatchTime: selection.dispatchTime } : {}),
    title: selection.title,
    feeToman: selection.feeToman,
    paymentTiming: selection.paymentTiming,
    feeStatus: selection.feeStatus,
    destinationCity: String(addressSnapshot.city ?? ""),
    addressSnapshot,
  };
}

/**
 * Formats shipping display for UI across orders, admin dashboard, and profiles.
 * Preserves backward compatibility for legacy orders where shippingPaymentType was not recorded.
 */
export function formatOrderShippingDisplay(order: {
  shipping?: Partial<OrderShippingSnapshot> | null;
  shippingCost?: number | null;
  shippingPaymentType?: string | null;
}): {
  title: string;
  label: string;
  subtext?: string;
  isCollect: boolean;
  feeToman: number | null;
  trackingCode?: string | null;
} {
  if (order.shipping?.freeReason) return {
    title: order.shipping.title || "ارسال",
    label: freeShippingLabels[order.shipping.freeReason],
    isCollect: false, feeToman: 0, trackingCode: order.shipping.trackingCode,
  };
  if (order.shipping?.method === "tipax" || order.shipping?.method === "post_pishtaz") {
    const setting = order.shipping.method === "tipax"
      ? DEFAULT_SHIPPING_SETTINGS.tipax
      : DEFAULT_SHIPPING_SETTINGS.postPishtaz;
    return {
      title: order.shipping.title || setting.title,
      label: "محاسبه توسط شرکت حمل‌ونقل",
      subtext: COLLECT_SHIPPING_NOTE,
      isCollect: true,
      feeToman: null,
      trackingCode: order.shipping.trackingCode || null,
    };
  }
  if (order.shipping?.method === "national_collect") {
    return {
      title: order.shipping.title || DEFAULT_SHIPPING_SETTINGS.nationalCollect.title,
      label: "طبق تعرفه شرکت حمل‌ونقل",
      subtext: COLLECT_SHIPPING_NOTE,
      isCollect: true,
      feeToman: null,
      trackingCode: order.shipping.trackingCode || null,
    };
  }
  if (order.shipping?.method === "kerman_local") {
    const storedFee = order.shipping.feeToman;
    if (typeof storedFee !== "number" || !Number.isSafeInteger(storedFee) || storedFee < 0 || (storedFee === 0 && order.shipping.feeStatus !== "fixed")) {
      return {
        title: order.shipping.title || DEFAULT_SHIPPING_SETTINGS.localDelivery.title,
        label: "هزینه در داده سفارش ثبت نشده",
        subtext: "این مقدار نامشخص به معنی ارسال رایگان نیست.",
        isCollect: false,
        feeToman: null,
      };
    }
    return {
      title: order.shipping.title || DEFAULT_SHIPPING_SETTINGS.localDelivery.title,
      label: `${storedFee.toLocaleString("fa-IR")} تومان`,
      isCollect: false,
      feeToman: storedFee,
      trackingCode: order.shipping.trackingCode || null,
    };
  }
  if (order?.shippingPaymentType === "COLLECT") {
    return {
      title: DEFAULT_SHIPPING_SETTINGS.nationalCollect.title,
      label: "طبق تعرفه شرکت حمل‌ونقل",
      subtext: COLLECT_SHIPPING_NOTE,
      isCollect: true,
      feeToman: null,
    };
  }

  const cost = Number(order?.shippingCost);

  if (order?.shippingPaymentType === "PREPAID" || cost > 0) {
    return {
      title: "ارسال با هزینه ثبت‌شده",
      label: `${cost.toLocaleString("fa-IR")} تومان`,
      isCollect: false,
      feeToman: cost,
    };
  }

  return {
    title: "روش ارسال سفارش قدیمی",
    label: "در داده سفارش ثبت نشده",
    subtext: "هزینه نامشخص این سفارش قدیمی به معنی ارسال رایگان نیست.",
    isCollect: false,
    feeToman: null,
  };
}

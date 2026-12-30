import StoreShippingSettings from "@/model/StoreShippingSettings";
import dbConnect from "@/lib/mongodb";
import {
  DEFAULT_SHIPPING_SETTINGS,
  DEFAULT_LOCAL_DISPATCH_TIME,
  SHIPPING_CLOCK_PATTERN,
  formatLocalShippingPolicyText,
  type StoreShippingSettings as StoreShippingSettingsValue,
} from "@/lib/shipping";

const text = (value: unknown, fallback: string) =>
  typeof value === "string" && value.trim() ? value.trim() : fallback;

export function normalizeShippingSettings(value: any): StoreShippingSettingsValue {
  const fee = Number(value?.localDelivery?.feeToman ?? NaN);
  const localFee = Number.isSafeInteger(fee) && fee >= 0 ? fee : DEFAULT_SHIPPING_SETTINGS.localDelivery.feeToman;
  const localTitle = text(
    value?.localDelivery?.title,
    DEFAULT_SHIPPING_SETTINGS.localDelivery.title,
  );
  return {
    version: 1,
    localDelivery: {
      // Fixed-price Kerman delivery is a required baseline method. Historical
      // settings may still contain `false`; normalize those records safely at
      // read time without requiring a production data migration.
      enabled: true,
      dispatchTime: typeof value?.localDelivery?.dispatchTime === "string" && SHIPPING_CLOCK_PATTERN.test(value.localDelivery.dispatchTime)
        ? value.localDelivery.dispatchTime : DEFAULT_LOCAL_DISPATCH_TIME,
      feeToman: localFee,
      title:
        localTitle === "ارسال شهری کرمان"
          ? DEFAULT_SHIPPING_SETTINGS.localDelivery.title
          : localTitle,
      // Historical prose can contain an obsolete price. The numeric fee is authoritative.
      description: formatLocalShippingPolicyText(localFee),
    },
    nationalCollect: {
      enabled: value?.nationalCollect?.enabled !== false,
      availableForLocalAddresses:
        value?.nationalCollect?.availableForLocalAddresses !== false,
      title: text(
        value?.nationalCollect?.title,
        DEFAULT_SHIPPING_SETTINGS.nationalCollect.title,
      ),
      description: text(
        value?.nationalCollect?.description,
        DEFAULT_SHIPPING_SETTINGS.nationalCollect.description,
      ),
    },
    tipax: {
      enabled: value?.tipax?.enabled === true,
      title: text(value?.tipax?.title, DEFAULT_SHIPPING_SETTINGS.tipax.title),
      description: text(value?.tipax?.description, DEFAULT_SHIPPING_SETTINGS.tipax.description),
    },
    postPishtaz: {
      enabled: value?.postPishtaz?.enabled === true,
      title: text(value?.postPishtaz?.title, DEFAULT_SHIPPING_SETTINGS.postPishtaz.title),
      description: text(
        value?.postPishtaz?.description,
        DEFAULT_SHIPPING_SETTINGS.postPishtaz.description,
      ),
    },
    coverage: {
      province: text(value?.coverage?.province, "کرمان"),
      cities:
        Array.isArray(value?.coverage?.cities) && value.coverage.cities.length
          ? value.coverage.cities.map(String).map((item: string) => item.trim()).filter(Boolean)
          : ["کرمان"],
      postalCodePrefixes: Array.isArray(value?.coverage?.postalCodePrefixes)
        ? value.coverage.postalCodePrefixes
            .map(String)
            .map((item: string) => item.replace(/\D/g, ""))
            .filter(Boolean)
        : [],
    },
  };
}

export async function getStoreShippingSettings(): Promise<StoreShippingSettingsValue> {
  await dbConnect();
  const stored = await StoreShippingSettings.findOne({ key: "global" }).lean();
  return normalizeShippingSettings(stored || DEFAULT_SHIPPING_SETTINGS);
}

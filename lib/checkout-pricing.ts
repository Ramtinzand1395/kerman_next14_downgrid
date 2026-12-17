import { getOnlineStock, getProductOnlineStock } from "@/lib/product-inventory";
import Address from "@/model/Address";
import Product from "@/model/Product";
import User from "@/model/User";
import mongoose from "mongoose";
import { createAddressSnapshot } from "@/lib/addressSnapshot";
import { validateCoupon } from "@/lib/loyalty/coupon.service";
import { createStoreIdentitySnapshot } from "@/lib/storeIdentity";
import {
  calculateShippingInfo,
  shippingForServiceCart,
  createOrderShippingSnapshot,
  type ShippingMethod,
} from "@/lib/shipping";
import SpinHistory from "@/model/Loyalty Club/SpinHistory";
import { getSettings } from "@/lib/loyalty/experience.service";
import type { FreeShippingReason } from "@/lib/shipping";
import { getStoreShippingSettings } from "@/lib/shippingSettings";
import {
  getVariantAttributeSelections,
  isVariantMappedForSale,
} from "@/lib/variantSelector";

interface CheckoutItem {
  productId: string;
  quantity: number;
  variantId?: string;
}

export type CheckoutPayload = {
  addressId?: string;
  items?: CheckoutItem[];
  couponCode?: string;
  shippingMethod?: ShippingMethod;
  analytics?: unknown;
};

export async function qualifiesForFreeShipping(amount: number, method: "postal" | "courier") {
  const rule = (await getSettings()).freeShipping;
  return !!(rule?.enabled && rule[method] && amount >= rule.minimumToman);
}

export async function findSpinShippingReward(user: string, session?: mongoose.ClientSession) {
  const reward = await SpinHistory.findOne({
    user, applied: true, "prizeSnapshot.type": "free_shipping", shippingReservation: null, shippingUsedAt: null,
  }).sort({ createdAt: 1, _id: 1 }).select("_id").session(session ?? null).lean();
  return reward ? String(reward._id) : undefined;
}

export class CheckoutPricingError extends Error {}

export async function priceCheckout(userId: string, payload: CheckoutPayload, session?: mongoose.ClientSession, hasValidatedService = false) {
  if (
    !Array.isArray(payload.items) ||
    payload.items.length === 0 || payload.items.length > 100
  ) {
    throw new CheckoutPricingError("درخواست سفارش نامعتبر است.");
  }

  const buyer = await User.findById(userId)
    .select("username mobile")
    .session(session ?? null).lean();
  if (!buyer) {
    throw new CheckoutPricingError("اطلاعات خریدار یافت نشد.");
  }

  const normalizedItems = payload.items
    .map((item) => ({
      productId: item?.productId,
      quantity: Number(item?.quantity),
      variantId: item?.variantId,
    }))
    .filter(
      (item) =>
        mongoose.isValidObjectId(item.productId) &&
        (!item.variantId || mongoose.isValidObjectId(item.variantId)) &&
        Number.isSafeInteger(item.quantity) && item.quantity <= 999 &&
        item.quantity > 0,
    );

  if (normalizedItems.length !== payload.items.length) {
    throw new CheckoutPricingError("اطلاعات اقلام سفارش نامعتبر است.");
  }

  const uniqueProductIds = [
    ...new Set(normalizedItems.map((item) => item.productId)),
  ];
  const products = await Product.find({
    _id: { $in: uniqueProductIds },
    status: "published",
    deletedAt: null,
  })
    .select("isDigital isOnlineGame title sku mainImage price discountPrice stock productType variants variantSelector category")
    .session(session ?? null).lean();

  const digitalOnly = products.length > 0 && products.every((product) => product.isDigital === true);
  if (!digitalOnly && !mongoose.isValidObjectId(payload.addressId)) {
    throw new CheckoutPricingError("شناسه آدرس معتبر نیست.");
  }

  const address = digitalOnly ? null : await Address.findOne({
    _id: payload.addressId,
    userId: userId,
  }).session(session ?? null).lean();

  if (!digitalOnly && !address) {
    throw new CheckoutPricingError("آدرس انتخابی معتبر نیست.");
  }

  if (products.length !== uniqueProductIds.length) {
    throw new CheckoutPricingError("برخی از محصولات نامعتبر، ناموجود یا غیرفعال هستند.");
  }

  const productMap = new Map(
    products.map((product) => [String(product._id), product]),
  );

  const requestedQtyByVariant = new Map<string, number>();
  const requestedQtyByProduct = new Map<string, number>();
  for (const item of normalizedItems) {
    if (item.variantId) {
      const vKey = `${item.productId}:${item.variantId}`;
      requestedQtyByVariant.set(
        vKey,
        (requestedQtyByVariant.get(vKey) || 0) + item.quantity,
      );
    }
    requestedQtyByProduct.set(
      item.productId,
      (requestedQtyByProduct.get(item.productId) || 0) + item.quantity,
    );
  }

  const checkoutItems = normalizedItems.map((item) => {
    const product = productMap.get(item.productId);
    if (!product) throw new Error("PRODUCT_NOT_FOUND");

    const isMulti = product.productType === "multi";

    if (isMulti) {
      if (!item.variantId) {
        throw new Error("VARIANT_REQUIRED");
      }

      const selectedVariant = (product.variants || []).find(
        (variant: any) => String(variant._id) === String(item.variantId),
      );

      if (!selectedVariant) throw new Error("INVALID_VARIANT");
      if (selectedVariant.isActive === false) throw new Error("INACTIVE_VARIANT");
      if (!isVariantMappedForSale(product.variantSelector as any, String(selectedVariant._id))) {
        throw new Error("INVALID_VARIANT");
      }

      const totalVariantQty =
        requestedQtyByVariant.get(`${item.productId}:${item.variantId}`) ||
        item.quantity;
      if (getOnlineStock(product, selectedVariant) < totalVariantQty) {
        throw new Error("INSUFFICIENT_STOCK");
      }

      const totalProductQty =
        requestedQtyByProduct.get(item.productId) || item.quantity;
      if (getProductOnlineStock(product) < totalProductQty) {
        throw new Error("INSUFFICIENT_STOCK");
      }

      const unitOriginalPrice = Number(selectedVariant.price || 0);
      const unitDiscountPrice =
        selectedVariant.discountPrice === null ||
        selectedVariant.discountPrice === undefined
          ? null
          : Number(selectedVariant.discountPrice);
      const unitEffectivePrice = unitDiscountPrice ?? unitOriginalPrice;

      return {
        product: item.productId,
        isOnlineGame: product.isDigital === true && product.isOnlineGame === true,
        productTitle: product.title,
        productImage: product.mainImage,
        productSku: product.sku || null,
        variantId: selectedVariant._id,
        variantTitle: selectedVariant.title,
        variantSku: selectedVariant.sku || null,
        variantAttributes: getVariantAttributeSelections(
          product.variantSelector as any,
          String(selectedVariant._id),
        ),
        price: unitOriginalPrice,
        discountPrice: unitDiscountPrice,
        quantity: item.quantity,
        total: unitEffectivePrice * item.quantity,
      };
    }

    const totalProductQty =
      requestedQtyByProduct.get(item.productId) || item.quantity;
    if (getProductOnlineStock(product) < totalProductQty) {
      throw new Error("INSUFFICIENT_STOCK");
    }

    const unitOriginalPrice = Number(product.price || 0);
    const unitDiscountPrice =
      product.discountPrice === null || product.discountPrice === undefined
        ? null
        : Number(product.discountPrice);
    const unitEffectivePrice = unitDiscountPrice ?? unitOriginalPrice;

    return {
      product: item.productId,
      isOnlineGame: product.isDigital === true && product.isOnlineGame === true,
        productTitle: product.title,
      productImage: product.mainImage,
      productSku: product.sku || null,
      variantId: null,
      variantTitle: null,
      variantSku: null,
      price: unitOriginalPrice,
      discountPrice: unitDiscountPrice,
      quantity: item.quantity,
      total: unitEffectivePrice * item.quantity,
    };
  });

  const addressSnapshot = !address ? undefined : createAddressSnapshot(address, {
    name: buyer.username,
    mobile: buyer.mobile,
  });

  const shippingInfo = !address ? null : shippingForServiceCart(calculateShippingInfo({
    province: address.province,
    city: address.city,
    postalCode: address.postalCode,
    address: address.address,
  }, payload.shippingMethod, await getStoreShippingSettings()), hasValidatedService);
  const totalPrice = checkoutItems.reduce((acc, item) => acc + item.total, 0);

  const couponItems = normalizedItems.map((item, index) => ({
        productId: item.productId,
        amount: checkoutItems[index].total,
        categoryIds: productMap.get(item.productId)?.category
          ? [String(productMap.get(item.productId)!.category)]
          : [],
      }));

  // ── کوپن تخفیف (باشگاه مشتریان) ──
  let couponCode: string | null = null;
  let couponDiscount = 0;
  const rawCoupon = typeof payload.couponCode === "string" ? payload.couponCode.trim() : "";
  if (rawCoupon) {
    const validation = await validateCoupon({
      code: rawCoupon,
      userId: userId,
      orderAmount: totalPrice,
      items: couponItems,
    }, session);
    if (!validation.ok) {
      throw new CheckoutPricingError(validation.error);
    }
    couponCode = validation.coupon!.code;
    couponDiscount = validation.discountAmount!;
  }

  let freeReason: FreeShippingReason | undefined;
  let spinShippingRewardId: string | undefined;
  if (shippingInfo && shippingInfo.feeToman !== 0) {
    if (await qualifiesForFreeShipping(totalPrice - couponDiscount, shippingInfo.method === "kerman_local" ? "courier" : "postal")) {
      freeReason = "loyalty_minimum";
    } else {
      spinShippingRewardId = await findSpinShippingReward(userId, session);
      if (spinShippingRewardId) freeReason = "spin_reward";
    }
  }
  const shippingCost = freeReason ? 0 : shippingInfo ? shippingInfo.feeToman : 0;
  const shippingPaymentType = freeReason ? "PREPAID" : shippingInfo?.paymentType ?? "PREPAID";
  const shipping = shippingInfo && addressSnapshot ? createOrderShippingSnapshot(shippingInfo, addressSnapshot) : undefined;
  if (shipping && freeReason) Object.assign(shipping, {
    freeReason, feeToman: 0, feeStatus: "fixed", paymentTiming: "online",
  });
  const finalPrice = totalPrice - couponDiscount + (shippingCost ?? 0);


  if (!checkoutItems.every((item) => [item.price, item.discountPrice ?? 0, item.total]
    .every((value) => Number.isSafeInteger(value) && value >= 0))
    || ![totalPrice, finalPrice, couponDiscount, shippingCost ?? 0, finalPrice * 10]
      .every((value) => Number.isSafeInteger(value) && value >= 0)) {
    throw new CheckoutPricingError("مبلغ سفارش معتبر نیست.");
  }

  return {
    address: digitalOnly ? undefined : payload.addressId,
    addressSnapshot,
    buyerSnapshot: { name: String(buyer.username || "کاربر"), mobile: String(buyer.mobile || "") },
    sellerSnapshot: createStoreIdentitySnapshot(),
    items: checkoutItems,
    totalPrice, shippingCost, shippingPaymentType, shipping, finalPrice, couponCode, couponDiscount,
    couponItems, spinShippingRewardId,
    appointmentShippingDiscount: undefined as number | undefined,
    appointmentShippingReason: undefined as FreeShippingReason | undefined,
  };
}

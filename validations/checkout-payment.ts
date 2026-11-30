import { z } from "zod";

const id = z.string().regex(/^[0-9a-f]{24}$/i);
export const checkoutPayloadSchema = z.object({
  addressId: id.optional(),
  shippingMethod: z.enum(["kerman_local", "national_collect", "tipax", "post_pishtaz"]).nullish(),
  couponCode: z.string().max(64).optional(),
  items: z.array(z.object({
    productId: id, variantId: id.optional(), quantity: z.number().int().min(1).max(999),
  }).strict()).min(1).max(100),
  analytics: z.unknown().optional(),
}).strict();

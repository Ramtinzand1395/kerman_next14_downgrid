import { z } from "zod";

export const shippingFee = z.union([
  z.number(),
  z.string().regex(/^[0-9]+$/).transform(Number),
]).pipe(z.number().int().min(0).max(100_000_000));

import { z } from "zod";

export const checkoutPriceSnapshotSchema = z.object({
  version: z.literal(1),
  currency: z.string().length(3),
  taxMode: z.literal("exclusive"),
  catalogAmount: z.number().int().nonnegative().safe(),
  netAmount: z.number().int().nonnegative().safe(),
  creditGrant: z.object({ credits: z.number().int().positive().safe(), bonus: z.number().int().nonnegative().safe() }).optional(),
  discount: z.object({ code: z.string(), basisPoints: z.number().int().min(0).max(10_000) }).nullable(),
});

/** Freeze the server-resolved agreement before calling the provider. */
export function checkoutPriceSnapshot(product: { price: number; currency: string; credits?: number; bonus?: number }, discount?: { code: string; value: string } | null) {
  const basisPoints = discount ? Math.round(Number(discount.value) * 100) : 0;
  if (!Number.isSafeInteger(basisPoints) || basisPoints < 0 || basisPoints > 10_000) throw new Error("Invalid checkout discount");
  return checkoutPriceSnapshotSchema.parse({
    version: 1, currency: product.currency, taxMode: "exclusive", catalogAmount: product.price,
    netAmount: product.price - Math.round(product.price * basisPoints / 10_000),
    ...(product.credits === undefined ? {} : { creditGrant: { credits: product.credits, bonus: product.bonus ?? 0 } }),
    discount: discount ? { code: discount.code, basisPoints } : null,
  });
}

export function readCheckoutPriceSnapshot(metadata: unknown) {
  if (!metadata || typeof metadata !== "object" || !("priceSnapshot" in metadata)) return null;
  // An invalid persisted agreement must be investigated, never silently repriced.
  return checkoutPriceSnapshotSchema.parse(metadata.priceSnapshot);
}

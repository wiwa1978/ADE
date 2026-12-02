import { z } from "zod";

export function parseHistoricalProductBindings(raw: string | undefined, products: readonly { key: string; providerProductIds: Record<string, string> }[]): Record<string, string> {
  if (!raw) return {};
  const aliases = z.record(z.string().regex(/^pdt_[A-Za-z0-9]+$/), z.string().min(1)).parse(JSON.parse(raw));
  for (const [productId, planKey] of Object.entries(aliases)) {
    if (!products.some(product => product.key === planKey)) throw new Error(`Historical product ${productId} references unknown plan ${planKey}`);
    const current = products.find(product => Object.values(product.providerProductIds).includes(productId));
    if (current && current.key !== planKey) throw new Error(`Historical product ${productId} conflicts with the active catalog`);
  }
  return aliases;
}

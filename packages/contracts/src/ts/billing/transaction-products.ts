export type TransactionFulfillmentType = "entitlement";

export type TransactionProductDefinition = {
  price: number;
  currency: string;
  providerProductIds: Record<string, string>;
  active: boolean;
  fulfillmentType: TransactionFulfillmentType;
  name: string;
  description?: string;
};

export type TransactionProductConfig = Record<string, TransactionProductDefinition>;

export function validateTransactionProductProviderIds(
  products: ReadonlyArray<TransactionProductDefinition & { key: string }>,
  provider: string,
) {
  const seen = new Set<string>();
  for (const product of products) {
    if (!product.active) continue;
    const productId = product.providerProductIds[provider]?.trim();
    if (!productId) {
      throw new Error(`Missing active transaction product id for ${provider}: ${product.key}`);
    }
    if (seen.has(productId)) {
      throw new Error(`Duplicate active transaction product id for ${provider}: ${productId}`);
    }
    seen.add(productId);
  }
}

export type TransactionProductKey = string;
export type TransactionProduct = TransactionProductDefinition & { key: string };

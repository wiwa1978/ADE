import type { CapabilityDefinition } from "./api";

export type BillingMode = "credits" | "subscriptions" | "transactions";

export type ProductPricedDefinition = {
  key: string;
  price: number;
  currency: string;
  providerProductIds: Record<string, string>;
};

export type ProductCreditDefinition = ProductPricedDefinition & {
  credits: number;
};

export type ProductTransactionDefinition = ProductPricedDefinition & {
  active: boolean;
  name: string;
  description?: string;
  fulfillmentType: string;
};

export type ProductSubscriptionDefinition = ProductPricedDefinition & {
  interval: "month" | "year";
  features?: readonly string[];
};

/**
 * Platform surfaces a product may switch off without deleting the code behind them.
 *
 * Every flag is enforced server-side, not merely reported to the frontends: a disabled surface
 * answers 404, so an unused boilerplate feature stops being reachable attack surface while
 * remaining upgradable with the rest of the platform.
 */
export type PlatformFeatureFlag = "notifications" | "discounts" | "vouchers";

export type PlatformProductDefinition = {
  id: string;
  displayName: string;
  billing: {
    enabled: boolean;
    mode: BillingMode | null;
    maxCredits?: number;
    /** Local development only; production startup rejects this bypass. */
    developmentBypass?: boolean;
    credits?: readonly ProductCreditDefinition[];
    subscriptions?: readonly ProductSubscriptionDefinition[];
    transactions?: readonly ProductTransactionDefinition[];
  };
  /** Omitted flags stay enabled; the product only names the surfaces it switches off. */
  features?: Partial<Record<PlatformFeatureFlag, boolean>>;
  capabilities: readonly CapabilityDefinition[];
};

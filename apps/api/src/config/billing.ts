import type { BillingCatalog } from "@platform/contracts/wire";

import type { PlatformProductDefinition } from "@platform/module-contracts";

import { productDefinition } from "../composition/product-definition";
import { paymentConfigSchema } from "./payment-policy";
import { parseHistoricalProductBindings } from "./provider-catalog";

const definition: PlatformProductDefinition = productDefinition;
export const creditBillingConfig = {
  maxCredits: definition.billing.maxCredits ?? 10_000,
  features: Object.fromEntries(definition.capabilities.flatMap(capability =>
    capability.consumption === "credits" && capability.creditCost !== undefined ? [[capability.key, capability.creditCost]] : [])),
};

export type CreditPackage = {
  key: string;
  credits: number;
  price: number;
  currency: string;
  providerProductIds: Record<string, string>;
  bonus: number;
  popular: boolean;
  name?: string;
  description?: string;
};
export type SubscriptionPlan = {
  key: string;
  price: number;
  currency: string;
  interval: "month" | "year";
  providerProductIds: Record<string, string>;
  popular: boolean;
  features: readonly string[];
};
export type TransactionProduct = {
  key: string;
  price: number;
  currency: string;
  providerProductIds: Record<string, string>;
  active: boolean;
  fulfillmentType: "entitlement";
  name: string;
  description?: string;
};

// Older derivatives may retain a hand-written definition. Missing public configuration
// has a sandbox-only default; enabled production catalogs still require explicit brands/IDs.
export const paymentConfig = paymentConfigSchema.parse("payments" in definition.billing ? definition.billing.payments : {});
export const developmentBillingBypass = definition.billing.developmentBypass ?? false;
export const creditPackages: readonly CreditPackage[] = productDefinition.billing.credits;
export const subscriptionPlans: readonly SubscriptionPlan[] = productDefinition.billing.subscriptions;
const legacyProviderBindings = parseHistoricalProductBindings(JSON.stringify(paymentConfig.dodo[paymentConfig.environment].historicalProductIds), subscriptionPlans);
export const transactionProducts: readonly TransactionProduct[] = productDefinition.billing.transactions;

/**
 * The provider's `product_id` is what the customer is actually billed for. Checkout metadata is
 * written once and never re-derived, so after a mid-cycle plan change it still names the old plan.
 * Every renewal path - subscription webhook and renewal payment alike - therefore resolves the
 * plan from the billed product, using explicit historical aliases for retired products. Unknown provider IDs are refused.
 */
export function subscriptionPlanForProductId(productId: string | null | undefined): SubscriptionPlan | null {
  if (!productId) return null;
  return subscriptionPlans.find((plan) => (Object.values(plan.providerProductIds).includes(productId) || legacyProviderBindings[productId] === plan.key)) ?? null;
}

/**
 * Client-facing projection of the product catalog.
 *
 * This is the single source of truth the frontends read (via
 * `GET /me/application-config`). `providerProductIds` is stripped: the browser
 * never needs payment-provider product identifiers, and `POST /payments/checkout`
 * resolves them server-side from the key alone.
 */
export const billingCatalog: BillingCatalog = {
  credits: creditPackages.map(({ key, credits, price, currency, bonus, popular, name, description }) => ({
    key, credits, price, currency, bonus, popular, ...(name ? { name } : {}), ...(description ? { description } : {}),
  })),
  subscriptions: subscriptionPlans.map(({ key, price, currency, interval, popular, features }) => ({
    key, price, currency, interval, popular, features: [...features],
  })),
  transactions: transactionProducts.map(({ key, name, description, price, currency, active, fulfillmentType }) => ({
    key, name, description, price, currency, active, fulfillmentType,
  })),
};

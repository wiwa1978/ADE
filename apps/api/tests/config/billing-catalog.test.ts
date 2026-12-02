import { describe, expect, it } from "vitest";

import { billingCatalog, creditPackages, subscriptionPlans, transactionProducts } from "../../src/config/billing";
import { productDefinition } from "../../src/composition/product-definition";

/**
 * Regression guard for the catalog fork that blocked 100% of subscription
 * checkouts: `@platform/contracts` shipped a placeholder Bronze/Silver/Gold
 * catalog that the web app rendered, while `POST /payments/checkout` only ever
 * accepted the product's own ProMonthly/ProYearly keys.
 *
 * The catalog now has exactly one definition (`productDefinition.billing`) and
 * is served to the frontends over the wire. These tests assert that nothing
 * reintroduces a second source.
 */
describe("billing catalog", () => {
  it("derives every catalog from the product definition", () => {
    expect(creditPackages).toEqual(productDefinition.billing.credits);
    expect(subscriptionPlans).toEqual(productDefinition.billing.subscriptions);
    expect(transactionProducts).toEqual(productDefinition.billing.transactions);
  });

  it("serves exactly the keys the checkout endpoint accepts", () => {
    expect(billingCatalog.subscriptions.map((plan) => plan.key)).toEqual(subscriptionPlans.map((plan) => plan.key));
    expect(billingCatalog.credits.map((pkg) => pkg.key)).toEqual(creditPackages.map((pkg) => pkg.key));
    expect(billingCatalog.transactions.map((product) => product.key)).toEqual(transactionProducts.map((product) => product.key));
  });

  it("preserves the charged price and currency of every served entry", () => {
    for (const plan of billingCatalog.subscriptions) {
      const source = subscriptionPlans.find((entry) => entry.key === plan.key)!;
      expect({ price: plan.price, currency: plan.currency, interval: plan.interval })
        .toEqual({ price: source.price, currency: source.currency, interval: source.interval });
    }

    for (const pkg of billingCatalog.credits) {
      const source = creditPackages.find((entry) => entry.key === pkg.key)!;
      expect({ price: pkg.price, currency: pkg.currency, credits: pkg.credits, bonus: pkg.bonus })
        .toEqual({ price: source.price, currency: source.currency, credits: source.credits, bonus: source.bonus });
    }
  });

  it("never leaks provider product identifiers to the client", () => {
    const serialized = JSON.stringify(billingCatalog);

    expect(serialized).not.toContain("providerProductIds");
    for (const entry of [...creditPackages, ...subscriptionPlans, ...transactionProducts]) {
      for (const providerProductId of Object.values(entry.providerProductIds)) {
        expect(serialized).not.toContain(providerProductId);
      }
    }
  });

  it("keeps the active billing mode's catalog non-empty", () => {
    const active = {
      credits: billingCatalog.credits,
      subscriptions: billingCatalog.subscriptions,
      transactions: billingCatalog.transactions,
    }[productDefinition.billing.mode];

    expect(active.length).toBeGreaterThan(0);
  });

  it("uses unique keys within each catalog", () => {
    for (const entries of [billingCatalog.credits, billingCatalog.subscriptions, billingCatalog.transactions]) {
      const keys = entries.map((entry) => entry.key);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });
});

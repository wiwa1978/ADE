import { describe, expect, it, vi } from "vitest";
import { parseHistoricalProductBindings } from "../../src/config/provider-catalog";
import { createDodoPaymentProvider } from "../../src/modules/payments/providers/dodo";

describe("deployment payment catalog", () => {
  it("recognizes multiple retired product IDs without reassigning current plans", () => {
    const plans = [{ key: "Premium", providerProductIds: { dodo: "pdt_current" } }, { key: "Annual", providerProductIds: { dodo: "pdt_annual" } }];
    expect(parseHistoricalProductBindings('{"pdt_old1":"Premium","pdt_old2":"Premium"}', plans)).toEqual({ pdt_old1: "Premium", pdt_old2: "Premium" });
    expect(() => parseHistoricalProductBindings('{"pdt_old":"Unknown"}', plans)).toThrow("unknown plan");
    expect(() => parseHistoricalProductBindings('{"pdt_current":"Annual"}', plans)).toThrow("conflicts");
  });
  it("verifies actual amount, tax convention and billing cadence before live checkout", async () => {
    const price = { price: 799, currency: "EUR", type: "recurring_price", payment_frequency_count: 1, payment_frequency_interval: "Month", subscription_period_count: 100, subscription_period_interval: "Year", tax_inclusive: false, discount: 0 };
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ brand_id: "brnd_subscriptions", price }));
    const provider = createDodoPaymentProvider({ environment: "live_mode", appUrl: "https://example.test", apiKey: "fixture", brands: { subscriptions: "brnd_subscriptions" } });
    await expect(provider.verifyProductContract!({ billingMode: "subscriptions", productId: "pdt_live", amount: 799, currency: "EUR", interval: "month" })).resolves.toBeUndefined();
    await expect(provider.verifyProductContract!({ billingMode: "subscriptions", productId: "pdt_live", amount: 79, currency: "EUR", interval: "month" })).rejects.toThrow("differs");
    price.subscription_period_count = 1;
    price.subscription_period_interval = "Month";
    await expect(provider.verifyProductContract!({ billingMode: "subscriptions", productId: "pdt_live", amount: 799, currency: "EUR", interval: "month" })).rejects.toThrow("differs");
    price.subscription_period_interval = "Year";
    price.payment_frequency_interval = "Year";
    await expect(provider.verifyProductContract!({ billingMode: "subscriptions", productId: "pdt_live", amount: 799, currency: "EUR", interval: "year" })).rejects.toThrow("differs");
    price.subscription_period_count = 100;
    price.payment_frequency_interval = "Month";
    price.tax_inclusive = true;
    await expect(provider.verifyProductContract!({ billingMode: "subscriptions", productId: "pdt_live", amount: 799, currency: "EUR", interval: "month" })).rejects.toThrow("differs");
    expect(fetcher.mock.calls[0]?.[0]).toBe("https://live.dodopayments.com/products/pdt_live");
  });
});

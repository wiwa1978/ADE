import { describe, expect, it } from "vitest";

import { assertPaymentProviderUsable } from "../../../src/modules/payments/provider-validation";
import type { BillingMode, PaymentProvider, PaymentProviderCapabilities } from "../../../src/modules/payments/provider";
import { createDodoPaymentProvider } from "../../../src/modules/payments/providers/dodo";
import { createStripePaymentProvider } from "../../../src/modules/payments/providers/stripe";

const BILLING_MODES: BillingMode[] = ["credits", "subscriptions", "transactions"];

function capabilities(overrides: { checkout?: boolean } = {}): PaymentProviderCapabilities {
  return {
    checkout: overrides.checkout ?? true,
    customerPortal: false,
    invoices: false,
    refunds: false,
    discounts: false,
    finance: {
      payments: false,
      subscriptions: false,
      refunds: false,
      ledger: false,
      discounts: false,
      products: false,
      disputes: false,
      payouts: false,
      paymentLineItems: false,
    },
  };
}

function provider(name: string, overrides?: Parameters<typeof capabilities>[0]): PaymentProvider {
  return {
    name,
    capabilities: capabilities(overrides),
    createCheckoutUrl: () => "https://checkout.test/session",
  };
}

function dodoProvider(options: { apiKey?: string } = {}) {
  return createDodoPaymentProvider({
    apiKey: options.apiKey,
    environment: "test_mode",
    appUrl: "https://app.test",
    brands: {
      credits: "brnd_credits",
      subscriptions: "brnd_subscriptions",
      transactions: "brnd_transactions",
    },
  });
}

describe("assertPaymentProviderUsable", () => {
  it("accepts the configured dodo provider for every billing mode", () => {
    const dodo = dodoProvider({ apiKey: "test-key" });

    for (const mode of BILLING_MODES) {
      expect(() => assertPaymentProviderUsable({
        provider: dodo,
        billingModes: [mode],
        webhookProviders: ["dodo"],
      })).not.toThrow();
    }

    expect(() => assertPaymentProviderUsable({
      provider: dodo,
      billingModes: BILLING_MODES,
      webhookProviders: ["dodo"],
    })).not.toThrow();
  });

  // A deployment with no provider credentials can still sell through static checkout links, and
  // every local and system-test run is exactly that. Blocking it would trade one production
  // hazard for a broken development environment, and a finance API that is absent already makes
  // the reconciliation job fail loudly once an hour.
  it("accepts a dodo provider that has no credentials for its finance API", () => {
    expect(() => assertPaymentProviderUsable({
      provider: dodoProvider(),
      billingModes: BILLING_MODES,
      webhookProviders: ["dodo"],
    })).not.toThrow();
  });

  it("rejects the stripe provider naming the missing checkout capability and the missing webhook dispatcher", () => {
    let message = "";
    try {
      assertPaymentProviderUsable({
        provider: createStripePaymentProvider(),
        billingModes: ["credits"],
        webhookProviders: ["dodo"],
      });
      expect.unreachable("expected the stripe provider to be rejected");
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain("stripe");
    expect(message).toContain("capabilities.checkout is false");
    expect(message).toContain("POST /payments/webhooks/stripe");
    expect(message).toContain("registered dispatchers: dodo");
  });

  it("only requires transaction checkout support when transactions are an active billing mode", () => {
    const subscriptionsOnly = provider("partial");

    expect(() => assertPaymentProviderUsable({
      provider: subscriptionsOnly,
      billingModes: ["credits", "subscriptions"],
      webhookProviders: ["partial"],
    })).not.toThrow();

    expect(() => assertPaymentProviderUsable({
      provider: subscriptionsOnly,
      billingModes: ["transactions"],
      webhookProviders: ["partial"],
    })).toThrow(/billing mode "transactions" needs createTransactionCheckoutUrl/);
  });

  it("reports every failure in a single error", () => {
    let message = "";
    try {
      assertPaymentProviderUsable({
        provider: provider("broken", { checkout: false }),
        billingModes: BILLING_MODES,
        webhookProviders: [],
      });
      expect.unreachable("expected the broken provider to be rejected");
    } catch (error) {
      message = (error as Error).message;
    }

    const reasons = message.split("\n").filter((line) => line.startsWith("- "));
    expect(reasons).toEqual([
      expect.stringContaining("capabilities.checkout is false"),
      expect.stringContaining("registered dispatchers: none"),
      expect.stringContaining("needs createTransactionCheckoutUrl"),
    ]);
  });
});

import type { BillingMode, PaymentProvider } from "./provider";

export type PaymentProviderUsabilityInput = {
  provider: PaymentProvider;
  billingModes: readonly BillingMode[];
  webhookProviders: readonly string[];
};

/**
 * The extra provider method a billing mode needs beyond `capabilities.checkout`. Only the
 * transaction flow has one: `createTransactionCheckoutUrl` is optional on `PaymentProvider`, so
 * a provider can satisfy the type and still have no way to sell a one-off product.
 *
 * Reconciliation capability is deliberately not checked here: an unconfigured finance API makes
 * the hourly job throw and record `billing.reconciliation.failed`, which is already loud, whereas
 * a deployment with no provider credentials is a legitimate local and staging configuration.
 */
const checkoutMethodForBillingMode = {
  credits: null,
  subscriptions: null,
  transactions: "createTransactionCheckoutUrl",
} as const satisfies Record<BillingMode, keyof PaymentProvider | null>;

/**
 * Turns a provider that cannot transact into a boot failure instead of a customer-facing
 * checkout failure. Without this, selecting such a provider is accepted at startup and only
 * surfaces when a real customer clicks buy, in production, as an opaque provider error — and
 * webhook-driven fulfilment silently never happens at all.
 *
 * Every reason is collected before throwing so an operator repairs the configuration in one
 * pass rather than rebooting once per defect.
 *
 * `webhookProviders` is passed in because webhook dispatchers are registered where the payments
 * module is built, not on the provider itself; discovering them here would require importing the
 * composition root and inverting the dependency.
 */
export function assertPaymentProviderUsable(input: PaymentProviderUsabilityInput): void {
  const { provider, billingModes, webhookProviders } = input;
  const reasons: string[] = [];

  if (!provider.capabilities.checkout) {
    reasons.push("capabilities.checkout is false, so no customer can be sold anything");
  }

  if (!webhookProviders.includes(provider.name)) {
    const registered = webhookProviders.length > 0 ? webhookProviders.join(", ") : "none";
    reasons.push(
      `no webhook dispatcher is registered for "${provider.name}", so POST /payments/webhooks/${provider.name} returns 404 and paid orders are never fulfilled (registered dispatchers: ${registered})`,
    );
  }

  for (const mode of new Set(billingModes)) {
    const method = checkoutMethodForBillingMode[mode];
    if (method && typeof provider[method] !== "function") {
      reasons.push(
        `billing mode "${mode}" needs ${method}, which this provider does not implement`,
      );
    }
  }

  if (reasons.length === 0) {
    return;
  }

  throw new Error(
    `Payment provider "${provider.name}" cannot serve the configured product:\n${reasons.map((reason) => `- ${reason}`).join("\n")}`,
  );
}

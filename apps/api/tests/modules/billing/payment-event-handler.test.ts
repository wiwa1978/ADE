import "../../support/mock-billing-catalog";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/observability/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), audit: vi.fn() },
}));

import { applicationConfig } from "../../../src/config/application";
import { subscriptionPlans, type CreditPackage } from "../../../src/config/billing";
import { createPaymentEventHandler } from "../../../src/modules/billing/payment-event-handler";
import { checkoutPriceSnapshot } from "../../../src/modules/billing/checkout-pricing";
import { logger } from "../../../src/observability/logger";

const originalBillingMode = applicationConfig.billing.mode;
const starterPlan = subscriptionPlans.find((plan) => plan.key === "ProMonthly")!;
const starterPlanProductId = starterPlan.providerProductIds.dodo;
const discountedPlanPrice = starterPlan.price - Math.round((starterPlan.price * 1000) / 10_000);
const bronzeCreditPackage: CreditPackage = {
  key: "bronze",
  credits: 100,
  price: 1000,
  currency: "EUR",
  providerProductIds: { dodo: "pdt_1" },
  bonus: 0,
  popular: false,
};

afterEach(() => {
  (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = originalBillingMode;
});

function createBillingDeps() {
  return {
    getUserById: vi.fn().mockResolvedValue({ id: "user-1" }),
    processCreditPurchase: vi.fn().mockResolvedValue({}),
    processCreditRefund: vi.fn().mockResolvedValue({}),
    processCreditDisputeLoss: vi.fn().mockResolvedValue({}),
  };
}

function createTransactionDeps() {
  return {
    handleTransactionPayment: vi.fn().mockResolvedValue({}),
    processTransactionRefund: vi.fn().mockResolvedValue({}),
    processTransactionDispute: vi.fn().mockResolvedValue({}),
  };
}

function createDiscountDeps(value = "10.00") {
  return {
    findByCode: vi.fn().mockResolvedValue({ code: "SAVE10", type: "percentage" as const, value }),
  };
}

function createCheckoutIntent(overrides: Record<string, unknown> = {}) {
  return {
    id: "intent-1",
    userId: "user-1",
    billingMode: "credits",
    packageKey: "bronze",
    planKey: null,
    productId: "pdt_1",
    discountCode: null,
    referenceId: "checkout-ref-1",
    paymentId: null,
    status: "pending",
    metadata: null,
    createdAt: new Date("2026-04-30T10:00:00.000Z"),
    updatedAt: new Date("2026-04-30T10:00:00.000Z"),
    completedAt: null,
    failedAt: null,
    ...overrides,
  };
}

function createCheckoutIntentDeps(intent = createCheckoutIntent()) {
  return {
    create: vi.fn(),
    claim: vi.fn(),
    attachCheckoutUrl: vi.fn().mockResolvedValue({}),
    markCreationUncertain: vi.fn().mockResolvedValue({}),
    findByIdempotencyKey: vi.fn().mockResolvedValue(null),
    findByReferenceId: vi.fn().mockResolvedValue(intent),
    markPending: vi.fn().mockResolvedValue({}),
    markCompleted: vi.fn().mockResolvedValue({}),
    markFailed: vi.fn().mockResolvedValue({}),
    markExpired: vi.fn().mockResolvedValue({}),
    failPendingByReferenceIds: vi.fn().mockResolvedValue({ failed: 0 }),
    expireStalePending: vi.fn().mockResolvedValue({ expired: 0 }),
  };
}

function createSubscriptionIntent(overrides: Record<string, unknown> = {}) {
  return createCheckoutIntent({
    billingMode: "subscriptions",
    packageKey: null,
    planKey: starterPlan.key,
    productId: starterPlanProductId,
    ...overrides,
  });
}

describe("payment event handler billing modes", () => {
  it.each([
    { catalogPrice: 1200, discount: { code: "OLD-OFFER", value: "25" }, gross: 1089, tax: 189, net: 900 },
    { catalogPrice: 799, discount: { code: "FREE-MONTH", value: "100" }, gross: 0, tax: 0, net: 0 },
  ])("settles a null-cart subscription invoice using its frozen agreement ($net net)", async ({ catalogPrice, discount, gross, tax, net }) => {
    Reflect.set(applicationConfig.billing, "mode", "subscriptions");
    const discounts = createDiscountDeps("99");
    const recordSubscriptionPayment = vi.fn().mockResolvedValue({});
    const checkoutIntents = createCheckoutIntentDeps(createSubscriptionIntent({
      discountCode: discount.code,
      metadata: { priceSnapshot: checkoutPriceSnapshot({ price: catalogPrice, currency: "EUR" }, discount) },
    }));
    const handler = createPaymentEventHandler({ creditPackages: [], billing: createBillingDeps(), checkoutIntents, discounts, subscriptions: { recordSubscriptionPayment, handleSubscriptionWebhook: vi.fn() } });
    await expect(handler({
      provider: "dodo", eventType: "payment.succeeded", paymentId: "pay_frozen", subscriptionId: "sub_frozen",
      currency: "EUR", totalAmount: gross, taxAmount: tax,
      metadata: { userId: "user-1", billingMode: "subscriptions", planKey: starterPlan.key, productId: starterPlanProductId, checkoutReferenceId: "checkout-ref-1", discountCode: discount.code }, raw: {},
    })).resolves.toBeUndefined();
    expect(discounts.findByCode).not.toHaveBeenCalled();
    expect(recordSubscriptionPayment).toHaveBeenCalledWith(expect.objectContaining({ pricing: { priceExclVat: net, priceInclVat: gross, vatAmount: tax, currency: "EUR" } }));
    expect(checkoutIntents.markCompleted).toHaveBeenCalledOnce();
  });

  it.each([0, -1, 799.5, Number.MAX_SAFE_INTEGER + 1])("rejects an initial invoice amount %s that does not satisfy its agreement", async totalAmount => {
    Reflect.set(applicationConfig.billing, "mode", "subscriptions");
    const recordSubscriptionPayment = vi.fn();
    const checkoutIntents = createCheckoutIntentDeps(createSubscriptionIntent({ metadata: { priceSnapshot: checkoutPriceSnapshot(starterPlan) } }));
    const handler = createPaymentEventHandler({ creditPackages: [], billing: createBillingDeps(), checkoutIntents, subscriptions: { recordSubscriptionPayment, handleSubscriptionWebhook: vi.fn() } });
    await expect(handler({
      provider: "dodo", eventType: "payment.succeeded", paymentId: "pay_invalid", productId: starterPlanProductId,
      currency: "EUR", totalAmount, taxAmount: 0,
      metadata: { userId: "user-1", billingMode: "subscriptions", planKey: starterPlan.key, productId: starterPlanProductId, checkoutReferenceId: "checkout-ref-1" }, raw: {},
    })).rejects.toThrow(/invalid total amount|price agreement/);
    expect(recordSubscriptionPayment).not.toHaveBeenCalled();
  });

  it("settles the frozen credit quantity even after the storefront mode and package quantity change", async () => {
    Reflect.set(applicationConfig.billing, "mode", "subscriptions");
    const billing = createBillingDeps();
    const checkoutIntents = createCheckoutIntentDeps(createCheckoutIntent({ metadata: { priceSnapshot: checkoutPriceSnapshot({ price: 1000, currency: "EUR", credits: 7, bonus: 2 }) } }));
    const handler = createPaymentEventHandler({ creditPackages: [{ ...bronzeCreditPackage, credits: 99, bonus: 10 }], billing, checkoutIntents });
    await handler({ provider: "dodo", eventType: "payment.succeeded", paymentId: "pay_frozen_credits", productId: "pdt_1", metadata: { userId: "user-1", billingMode: "credits", packageKey: "bronze", productId: "pdt_1", checkoutReferenceId: "checkout-ref-1" }, currency: "EUR", totalAmount: 1000, taxAmount: 0, raw: {} });
    expect(billing.processCreditPurchase).toHaveBeenCalledWith("user-1", "bronze", "pay_frozen_credits", "completed", undefined, expect.anything(), expect.objectContaining({ creditGrant: { credits: 7, bonus: 2 } }));
  });

  it("processes a historical credit refund after switching storefront modes", async () => {
    Reflect.set(applicationConfig.billing, "mode", "transactions");
    const billing = createBillingDeps();
    const handler = createPaymentEventHandler({ creditPackages: [bronzeCreditPackage], billing });
    await handler({ provider: "dodo", eventType: "refund.succeeded", paymentId: "old-credit-payment", refundId: "refund-old", metadata: { billingMode: "credits" }, raw: {} });
    expect(billing.processCreditRefund).toHaveBeenCalledWith("old-credit-payment", "refund-old");
  });

  it("routes subscription events to the subscription webhook handler with the verified event time", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "subscriptions";
    const billing = createBillingDeps();
    const handleSubscriptionWebhook = vi.fn().mockResolvedValue(undefined);
    const signatureTimestamp = new Date("2026-05-01T12:00:00.000Z");
    const handler = createPaymentEventHandler({
      creditPackages: [],
      billing,
      subscriptions: { handleSubscriptionWebhook },
    });

    await handler({
      provider: "dodo",
      eventType: "subscription.active",
      paymentId: "sub_1",
      subscriptionId: "sub_1",
      signatureTimestamp,
      raw: {
        data: {
          subscription_id: "sub_1",
          product_id: "pdt_subscription_starter",
          status: "active",
          metadata: { userId: "user-1", planKey: "starter" },
        },
      },
    });

    expect(handleSubscriptionWebhook).toHaveBeenCalledWith(
      {
        event_type: "subscription.active",
        data: {
          subscription_id: "sub_1",
          product_id: "pdt_subscription_starter",
          status: "active",
          metadata: { userId: "user-1", planKey: "starter" },
        },
      },
      { eventTimestamp: signatureTimestamp },
    );
  });

  it("passes a null event time when the webhook carried no verified timestamp", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "subscriptions";
    const handleSubscriptionWebhook = vi.fn().mockResolvedValue(undefined);
    const handler = createPaymentEventHandler({
      creditPackages: [],
      billing: createBillingDeps(),
      subscriptions: { handleSubscriptionWebhook },
    });

    await handler({
      provider: "dodo",
      eventType: "subscription.renewed",
      paymentId: "sub_1",
      raw: { data: { subscription_id: "sub_1" } },
    });

    expect(handleSubscriptionWebhook).toHaveBeenCalledWith(expect.anything(), { eventTimestamp: null });
  });

  it("records subscription payments when subscription mode payment succeeds", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "subscriptions";
    const billing = createBillingDeps();
    const recordSubscriptionPayment = vi.fn().mockResolvedValue({});
    const checkoutIntents = createCheckoutIntentDeps(createSubscriptionIntent());
    const handler = createPaymentEventHandler({
      creditPackages: [],
      billing,
      checkoutIntents,
      subscriptions: {
        handleSubscriptionWebhook: vi.fn(),
        recordSubscriptionPayment,
      },
    });

    await handler({
      provider: "dodo",
      eventType: "payment.succeeded",
      paymentId: "pay_sub_1",
      productId: starterPlanProductId,
      subscriptionId: "sub_1",
      metadata: {
        billingMode: "subscriptions",
        userId: "user-1",
        planKey: starterPlan.key,
        productId: starterPlanProductId,
        checkoutReferenceId: "checkout-ref-1",
      },
      customerId: "cus_1",
      currency: "EUR",
      totalAmount: starterPlan.price + 210,
      taxAmount: 210,
      raw: {},
    });

    expect(recordSubscriptionPayment).toHaveBeenCalledWith({
      userId: "user-1",
      planKey: starterPlan.key,
      paymentId: "pay_sub_1",
      paymentStatus: "completed",
      providerCustomerId: "cus_1",
      providerSubscriptionId: "sub_1",
      dodoCustomerId: "cus_1",
      dodoSubscriptionId: "sub_1",
      pricing: {
        priceExclVat: starterPlan.price,
        priceInclVat: starterPlan.price + 210,
        vatAmount: 210,
        currency: "EUR",
      },
    });
    expect(billing.processCreditPurchase).not.toHaveBeenCalled();
  });

  it("records subscription renewals whose checkout intent is already completed under another payment", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "subscriptions";
    const recordSubscriptionPayment = vi.fn().mockResolvedValue({});
    const getUserSubscription = vi.fn().mockResolvedValue({ providerSubscriptionId: "sub_1" });
    const checkoutIntents = createCheckoutIntentDeps(createSubscriptionIntent({
      status: "completed",
      paymentId: "pay_sub_1",
    }));
    const handler = createPaymentEventHandler({
      creditPackages: [],
      billing: createBillingDeps(),
      checkoutIntents,
      subscriptions: {
        handleSubscriptionWebhook: vi.fn(),
        getUserSubscription,
        recordSubscriptionPayment,
      },
    });

    await handler({
      provider: "dodo",
      eventType: "payment.succeeded",
      paymentId: "pay_sub_renewal",
      productId: starterPlanProductId,
      subscriptionId: "sub_1",
      metadata: {
        billingMode: "subscriptions",
        userId: "user-1",
        planKey: starterPlan.key,
        productId: starterPlanProductId,
        checkoutReferenceId: "checkout-ref-1",
      },
      customerId: "cus_1",
      currency: "EUR",
      totalAmount: starterPlan.price,
      taxAmount: 139,
      raw: {},
    });

    expect(getUserSubscription).toHaveBeenCalledWith("user-1");
    expect(recordSubscriptionPayment).toHaveBeenCalledWith(expect.objectContaining({
      paymentId: "pay_sub_renewal",
      planKey: starterPlan.key,
      providerSubscriptionId: "sub_1",
      dodoSubscriptionId: "sub_1",
    }));
    expect(checkoutIntents.markCompleted).not.toHaveBeenCalled();
  });

  it("records a renewal under the billed plan after a mid-cycle plan change", async () => {
    // Checkout metadata is frozen at signup, so after an upgrade it still names the old plan.
    // Resolving from it would mismatch the billed product and dead-letter every later renewal.
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "subscriptions";
    const upgradedPlan = subscriptionPlans.find((plan) => plan.key === "ProYearly")!;
    const recordSubscriptionPayment = vi.fn().mockResolvedValue({});
    const checkoutIntents = createCheckoutIntentDeps(createSubscriptionIntent({
      status: "completed",
      paymentId: "pay_sub_1",
    }));
    const handler = createPaymentEventHandler({
      creditPackages: [],
      billing: createBillingDeps(),
      checkoutIntents,
      subscriptions: {
        handleSubscriptionWebhook: vi.fn(),
        getUserSubscription: vi.fn().mockResolvedValue({ providerSubscriptionId: "sub_1" }),
        recordSubscriptionPayment,
      },
    });

    await handler({
      provider: "dodo",
      eventType: "payment.succeeded",
      paymentId: "pay_sub_upgraded_renewal",
      productId: upgradedPlan.providerProductIds.dodo,
      subscriptionId: "sub_1",
      metadata: {
        billingMode: "subscriptions",
        userId: "user-1",
        planKey: starterPlan.key,
        productId: starterPlanProductId,
        checkoutReferenceId: "checkout-ref-1",
      },
      customerId: "cus_1",
      currency: "EUR",
      totalAmount: upgradedPlan.price,
      taxAmount: 1387,
      raw: {},
    });

    expect(recordSubscriptionPayment).toHaveBeenCalledWith(expect.objectContaining({
      paymentId: "pay_sub_upgraded_renewal",
      planKey: upgradedPlan.key,
    }));
  });

  it("records an owned signed renewal independently of current catalog pricing", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "subscriptions";
    const recordSubscriptionPayment = vi.fn().mockResolvedValue({});
    const handler = createPaymentEventHandler({
      creditPackages: [],
      billing: createBillingDeps(),
      checkoutIntents: createCheckoutIntentDeps(createSubscriptionIntent({
        status: "completed",
        paymentId: "pay_sub_1",
      })),
      subscriptions: {
        handleSubscriptionWebhook: vi.fn(),
        getUserSubscription: vi.fn().mockResolvedValue({ providerSubscriptionId: "sub_1" }),
        recordSubscriptionPayment,
      },
    });

    await expect(handler({
      provider: "dodo",
      eventType: "payment.succeeded",
      paymentId: "pay_sub_overcharge",
      productId: starterPlanProductId,
      subscriptionId: "sub_1",
      metadata: {
        billingMode: "subscriptions",
        userId: "user-1",
        planKey: "ProYearly",
        checkoutReferenceId: "checkout-ref-1",
      },
      customerId: "cus_1",
      currency: "EUR",
      totalAmount: starterPlan.price + 1,
      taxAmount: 139,
      raw: {},
    })).resolves.toBeUndefined();
    expect(recordSubscriptionPayment).toHaveBeenCalledTimes(1);
  });

  it("records subscription renewals that carry no checkout intent reference", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "subscriptions";
    const recordSubscriptionPayment = vi.fn().mockResolvedValue({});
    const checkoutIntents = createCheckoutIntentDeps(null as never);
    const handler = createPaymentEventHandler({
      creditPackages: [],
      billing: createBillingDeps(),
      checkoutIntents,
      subscriptions: {
        handleSubscriptionWebhook: vi.fn(),
        getUserSubscription: vi.fn().mockResolvedValue({ providerSubscriptionId: "sub_1" }),
        recordSubscriptionPayment,
      },
    });

    await handler({
      provider: "dodo",
      eventType: "payment.succeeded",
      paymentId: "pay_sub_renewal_2",
      productId: starterPlanProductId,
      subscriptionId: "sub_1",
      metadata: {
        billingMode: "subscriptions",
        userId: "user-1",
        planKey: starterPlan.key,
        productId: starterPlanProductId,
      },
      currency: "EUR",
      totalAmount: starterPlan.price,
      taxAmount: 0,
      raw: {},
    });

    expect(recordSubscriptionPayment).toHaveBeenCalledWith(expect.objectContaining({ paymentId: "pay_sub_renewal_2" }));
    expect(checkoutIntents.findByReferenceId).not.toHaveBeenCalled();
  });

  it("records an owned signed renewal independently of current catalog pricing", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "subscriptions";
    const recordSubscriptionPayment = vi.fn().mockResolvedValue({});
    const handler = createPaymentEventHandler({
      creditPackages: [],
      billing: createBillingDeps(),
      checkoutIntents: createCheckoutIntentDeps(null as never),
      subscriptions: {
        handleSubscriptionWebhook: vi.fn(),
        getUserSubscription: vi.fn().mockResolvedValue({ providerSubscriptionId: "sub_1" }),
        recordSubscriptionPayment,
      },
    });

    await expect(handler({
      provider: "dodo",
      eventType: "payment.succeeded",
      paymentId: "pay_sub_renewal_3",
      productId: starterPlanProductId,
      subscriptionId: "sub_1",
      metadata: {
        billingMode: "subscriptions",
        userId: "user-1",
        planKey: starterPlan.key,
        productId: starterPlanProductId,
      },
      currency: "EUR",
      totalAmount: starterPlan.price + 1,
      taxAmount: 0,
      raw: {},
    })).resolves.toBeUndefined();

    expect(recordSubscriptionPayment).toHaveBeenCalledTimes(1);
  });

  it("refuses a fresh payment id whose subscription is unknown locally", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "subscriptions";
    const recordSubscriptionPayment = vi.fn().mockResolvedValue({});
    const handler = createPaymentEventHandler({
      creditPackages: [],
      billing: createBillingDeps(),
      checkoutIntents: createCheckoutIntentDeps(createSubscriptionIntent({
        status: "completed",
        paymentId: "pay_sub_1",
      })),
      subscriptions: {
        handleSubscriptionWebhook: vi.fn(),
        getUserSubscription: vi.fn().mockResolvedValue({ providerSubscriptionId: "sub_other" }),
        recordSubscriptionPayment,
      },
    });

    await expect(handler({
      provider: "dodo",
      eventType: "payment.succeeded",
      paymentId: "pay_sub_forged",
      productId: starterPlanProductId,
      subscriptionId: "sub_1",
      metadata: {
        billingMode: "subscriptions",
        userId: "user-1",
        planKey: starterPlan.key,
        productId: starterPlanProductId,
        checkoutReferenceId: "checkout-ref-1",
      },
      currency: "EUR",
      totalAmount: starterPlan.price,
      taxAmount: 0,
      raw: {},
    })).rejects.toThrow("is completed");

    expect(recordSubscriptionPayment).not.toHaveBeenCalled();
  });

  it("requires a matching pending checkout intent before completing credit payments", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "credits";
    const billing = createBillingDeps();
    const checkoutIntents = createCheckoutIntentDeps(null as never);
    const handler = createPaymentEventHandler({
      creditPackages: [bronzeCreditPackage],
      billing,
      checkoutIntents,
    });

    await expect(handler({
      provider: "dodo",
      eventType: "payment.succeeded",
      paymentId: "pay_1",
      productId: "pdt_1",
      metadata: {
        userId: "user-1",
        billingMode: "credits",
        packageKey: "bronze",
        productId: "pdt_1",
        checkoutReferenceId: "checkout-ref-1",
      },
      currency: "EUR",
      totalAmount: 1000,
      taxAmount: 0,
      raw: {},
    })).rejects.toThrow(/checkout intent/);

    expect(checkoutIntents.findByReferenceId).toHaveBeenCalledWith("checkout-ref-1");
    expect(billing.processCreditPurchase).not.toHaveBeenCalled();
    expect(checkoutIntents.markCompleted).not.toHaveBeenCalled();
  });

  it("validates checkout intent metadata and completes credit payments", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "credits";
    const billing = createBillingDeps();
    const checkoutIntents = createCheckoutIntentDeps(createCheckoutIntent());
    const handler = createPaymentEventHandler({
      creditPackages: [bronzeCreditPackage],
      billing,
      checkoutIntents,
    });

    await handler({
      provider: "dodo",
      eventType: "payment.succeeded",
      paymentId: "pay_1",
      productId: "pdt_1",
      metadata: {
        userId: "user-1",
        billingMode: "credits",
        packageKey: "bronze",
        productId: "pdt_1",
        checkoutReferenceId: "checkout-ref-1",
      },
      customerId: "cus_1",
      currency: "EUR",
      totalAmount: 1000,
      taxAmount: 0,
      raw: {},
    });

    expect(billing.processCreditPurchase).toHaveBeenCalledWith(
      "user-1",
      "bronze",
      "pay_1",
      "completed",
      "cus_1",
      {
        priceExclVat: 1000,
        priceInclVat: 1000,
        vatAmount: 0,
        currency: "EUR",
      },
      {
        provider: "dodo",
        customerId: "cus_1",
      },
    );
    expect(checkoutIntents.markCompleted).toHaveBeenCalledWith({ id: "intent-1", paymentId: "pay_1" });
  });

  it("reprices discounted credit payments from the intent discount instead of skipping the assertion", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "credits";
    const billing = createBillingDeps();
    const discounts = createDiscountDeps();
    const checkoutIntents = createCheckoutIntentDeps(createCheckoutIntent({ discountCode: "SAVE10" }));
    const handler = createPaymentEventHandler({
      creditPackages: [bronzeCreditPackage],
      billing,
      checkoutIntents,
      discounts,
    });

    await handler({
      provider: "dodo",
      eventType: "payment.succeeded",
      paymentId: "pay_discounted",
      productId: "pdt_1",
      metadata: {
        userId: "user-1",
        billingMode: "credits",
        packageKey: "bronze",
        productId: "pdt_1",
        discountCode: "SAVE10",
        checkoutReferenceId: "checkout-ref-1",
      },
      customerId: "cus_1",
      currency: "EUR",
      totalAmount: 900,
      taxAmount: 0,
      raw: {},
    });

    expect(discounts.findByCode).toHaveBeenCalledWith("SAVE10");
    expect(billing.processCreditPurchase).toHaveBeenCalledWith(
      "user-1",
      "bronze",
      "pay_discounted",
      "completed",
      "cus_1",
      expect.objectContaining({ priceInclVat: 900 }),
      expect.any(Object),
    );
    expect(checkoutIntents.markCompleted).toHaveBeenCalledWith({ id: "intent-1", paymentId: "pay_discounted" });
  });

  it("refuses a discounted credit payment that settled below the repriced amount", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "credits";
    const billing = createBillingDeps();
    const handler = createPaymentEventHandler({
      creditPackages: [bronzeCreditPackage],
      billing,
      checkoutIntents: createCheckoutIntentDeps(createCheckoutIntent({ discountCode: "SAVE10" })),
      discounts: createDiscountDeps(),
    });

    await expect(handler({
      provider: "dodo",
      eventType: "payment.succeeded",
      paymentId: "pay_underpaid",
      productId: "pdt_1",
      metadata: {
        userId: "user-1",
        billingMode: "credits",
        packageKey: "bronze",
        productId: "pdt_1",
        discountCode: "SAVE10",
        checkoutReferenceId: "checkout-ref-1",
      },
      currency: "EUR",
      totalAmount: 1,
      taxAmount: 0,
      raw: {},
    })).rejects.toThrow("expected amount 900, received 1");

    expect(billing.processCreditPurchase).not.toHaveBeenCalled();
  });

  it("refuses a discounted credit payment whose code is not in the local discounts table", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "credits";
    const billing = createBillingDeps();
    const discounts = { findByCode: vi.fn().mockResolvedValue(null) };
    const handler = createPaymentEventHandler({
      creditPackages: [bronzeCreditPackage],
      billing,
      checkoutIntents: createCheckoutIntentDeps(createCheckoutIntent({ discountCode: "GHOST" })),
      discounts,
    });

    await expect(handler({
      provider: "dodo",
      eventType: "payment.succeeded",
      paymentId: "pay_ghost",
      productId: "pdt_1",
      metadata: {
        userId: "user-1",
        billingMode: "credits",
        packageKey: "bronze",
        productId: "pdt_1",
        discountCode: "GHOST",
        checkoutReferenceId: "checkout-ref-1",
      },
      currency: "EUR",
      totalAmount: 1,
      taxAmount: 0,
      raw: {},
    })).rejects.toThrow("discount code is not recognised");

    expect(billing.processCreditPurchase).not.toHaveBeenCalled();
  });

  it("does not retry duplicate completed credit payment events for the same payment", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "credits";
    const billing = createBillingDeps();
    const checkoutIntents = createCheckoutIntentDeps(createCheckoutIntent({ status: "completed", paymentId: "pay_1" }));
    const handler = createPaymentEventHandler({
      creditPackages: [bronzeCreditPackage],
      billing,
      checkoutIntents,
    });

    await handler({
      provider: "dodo",
      eventType: "payment.succeeded",
      paymentId: "pay_1",
      productId: "pdt_1",
      metadata: {
        userId: "user-1",
        billingMode: "credits",
        packageKey: "bronze",
        productId: "pdt_1",
        checkoutReferenceId: "checkout-ref-1",
      },
      currency: "EUR",
      totalAmount: 1000,
      taxAmount: 0,
      raw: {},
    });

    expect(billing.processCreditPurchase).not.toHaveBeenCalled();
    expect(checkoutIntents.markCompleted).not.toHaveBeenCalled();
  });

  it("validates checkout intent metadata and records discounted subscription payments", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "subscriptions";
    const billing = createBillingDeps();
    const checkoutIntents = createCheckoutIntentDeps(createSubscriptionIntent({ discountCode: "SAVE10" }));
    const recordSubscriptionPayment = vi.fn().mockResolvedValue({});
    const handler = createPaymentEventHandler({
      creditPackages: [],
      billing,
      checkoutIntents,
      discounts: createDiscountDeps(),
      subscriptions: {
        handleSubscriptionWebhook: vi.fn(),
        recordSubscriptionPayment,
      },
    });

    await handler({
      provider: "dodo",
      eventType: "payment.succeeded",
      paymentId: "pay_sub_1",
      productId: starterPlanProductId,
      subscriptionId: "sub_1",
      metadata: {
        billingMode: "subscriptions",
        userId: "user-1",
        planKey: starterPlan.key,
        discountCode: "SAVE10",
        productId: starterPlanProductId,
        checkoutReferenceId: "checkout-ref-1",
      },
      customerId: "cus_1",
      currency: "EUR",
      totalAmount: discountedPlanPrice,
      taxAmount: 0,
      raw: {},
    });

    expect(recordSubscriptionPayment).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      planKey: starterPlan.key,
      paymentId: "pay_sub_1",
      paymentStatus: "completed",
    }));
    expect(checkoutIntents.markCompleted).toHaveBeenCalledWith({ id: "intent-1", paymentId: "pay_sub_1" });
  });

  it("rejects undiscounted subscription payments with unexpected amounts", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "subscriptions";
    const billing = createBillingDeps();
    const checkoutIntents = createCheckoutIntentDeps(createSubscriptionIntent({ discountCode: null }));
    const recordSubscriptionPayment = vi.fn().mockResolvedValue({});
    const handler = createPaymentEventHandler({
      creditPackages: [],
      billing,
      checkoutIntents,
      subscriptions: {
        handleSubscriptionWebhook: vi.fn(),
        recordSubscriptionPayment,
      },
    });

    await expect(handler({
      provider: "dodo",
      eventType: "payment.succeeded",
      paymentId: "pay_sub_bad_amount",
      productId: starterPlanProductId,
      subscriptionId: "sub_1",
      metadata: {
        billingMode: "subscriptions",
        userId: "user-1",
        planKey: starterPlan.key,
        productId: starterPlanProductId,
        checkoutReferenceId: "checkout-ref-1",
      },
      customerId: "cus_1",
      currency: "EUR",
      totalAmount: 500,
      taxAmount: 50,
      raw: {},
    })).rejects.toThrow("expected amount");

    expect(recordSubscriptionPayment).not.toHaveBeenCalled();
    expect(checkoutIntents.markCompleted).not.toHaveBeenCalled();
  });

  it("routes transaction payment success to transaction fulfillment", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "transactions";
    const billing = createBillingDeps();
    const transactions = createTransactionDeps();
    const handler = createPaymentEventHandler({
      creditPackages: [],
      billing,
      transactions,
    });

    await handler({
      provider: "dodo",
      eventType: "payment.succeeded",
      paymentId: "pay_tx_1",
      metadata: {
        billingMode: "transactions",
        userId: "user-1",
        orderId: "order-1",
        checkoutReferenceId: "checkout-ref-1",
      },
      customerId: "cus_1",
      cartItems: [{ productId: "pdt_basic", quantity: 2 }],
      currency: "EUR",
      totalAmount: 1000,
      taxAmount: 0,
      raw: {},
    });

    expect(transactions.handleTransactionPayment).toHaveBeenCalledWith({
      userId: "user-1",
      orderId: "order-1",
      checkoutReferenceId: "checkout-ref-1",
      paymentId: "pay_tx_1",
      paymentStatus: "completed",
      providerCustomerId: "cus_1",
      currency: "EUR",
      totalAmount: 1000,
      taxAmount: 0,
      cartItems: [{ productId: "pdt_basic", quantity: 2 }],
    });
    expect(billing.processCreditPurchase).not.toHaveBeenCalled();
  });

  it.each<Record<string, string> | undefined>([undefined, {}, { billingMode: "transactions" }])("routes full transaction refunds with metadata %j to local reconciliation", async (metadata) => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "transactions";
    const transactions = createTransactionDeps();
    const handler = createPaymentEventHandler({
      creditPackages: [],
      billing: createBillingDeps(),
      transactions,
    });

    await handler({
      provider: "dodo",
      eventType: "refund.succeeded",
      paymentId: "pay_tx_1",
      refundId: "refund_tx_1",
      // Dodo refunds created outside our API do not inherit payment metadata.
      metadata,
      raw: {},
    });

    expect(transactions.processTransactionRefund).toHaveBeenCalledWith("pay_tx_1", "refund_tx_1");
  });

  it.each(["credits", "transactions", "subscriptions"] as const)("routes failed refunds to the %s request store", async mode => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = mode;
    const creditState = vi.fn();
    const transactionState = vi.fn();
    const subscriptionState = vi.fn();
    const handler = createPaymentEventHandler({
      creditPackages: [], billing: { ...createBillingDeps(), recordRefundState: creditState },
      transactions: { ...createTransactionDeps(), recordRefundState: transactionState },
      subscriptions: { handleSubscriptionWebhook: vi.fn(), recordRefundState: subscriptionState },
    });
    await handler({ provider: "dodo", eventType: "refund.failed", paymentId: "pay-failed", refundId: "ref-failed", metadata: { refund_attempt_id: "attempt-1" }, raw: {} });
    const expected = mode === "credits" ? creditState : mode === "transactions" ? transactionState : subscriptionState;
    expect(expected).toHaveBeenCalledWith({ paymentId: "pay-failed", refundId: "ref-failed", attemptId: "attempt-1", status: "failed" });
    for (const other of [creditState, transactionState, subscriptionState].filter(handler => handler !== expected)) expect(other).not.toHaveBeenCalled();
  });

  it("fails closed for partial transaction refunds", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "transactions";
    const transactions = createTransactionDeps();
    const handler = createPaymentEventHandler({
      creditPackages: [],
      billing: createBillingDeps(),
      transactions,
    });

    await expect(handler({
      provider: "dodo",
      eventType: "refund.succeeded",
      paymentId: "pay_tx_1",
      refundIsPartial: true,
      metadata: { billingMode: "transactions" },
      raw: {},
    })).rejects.toThrow("partial transaction refunds require manual reconciliation");
    expect(transactions.processTransactionRefund).not.toHaveBeenCalled();
  });

  it("reverses lost disputes through the transaction path in transaction mode", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "transactions";
    const billing = createBillingDeps();
    const transactions = createTransactionDeps();
    const handler = createPaymentEventHandler({
      creditPackages: [],
      billing,
      transactions,
    });

    await handler({
      provider: "dodo",
      eventType: "dispute.lost",
      paymentId: "pay_tx_1",
      disputeId: "dp_1",
      disputeStatus: "lost",
      metadata: { billingMode: "transactions" },
      raw: {},
    });

    expect(transactions.processTransactionDispute).toHaveBeenCalledWith("pay_tx_1", "dp_1", "lost");
    expect(billing.processCreditDisputeLoss).not.toHaveBeenCalled();
  });

  it("reverses lost disputes through the transaction path even when the payload carries no billing mode", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "transactions";
    const billing = createBillingDeps();
    const transactions = createTransactionDeps();
    const handler = createPaymentEventHandler({
      creditPackages: [],
      billing,
      transactions,
    });

    await handler({
      provider: "dodo",
      eventType: "dispute.accepted",
      paymentId: "pay_tx_2",
      disputeId: "dp_2",
      disputeStatus: "accepted",
      raw: {},
    });

    expect(transactions.processTransactionDispute).toHaveBeenCalledWith("pay_tx_2", "dp_2", "accepted");
    expect(billing.processCreditDisputeLoss).not.toHaveBeenCalled();
  });

  it("ignores non-reversal dispute events in transaction mode", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "transactions";
    const transactions = createTransactionDeps();
    const handler = createPaymentEventHandler({
      creditPackages: [],
      billing: createBillingDeps(),
      transactions,
    });

    await handler({
      provider: "dodo",
      eventType: "dispute.opened",
      paymentId: "pay_tx_3",
      disputeId: "dp_3",
      metadata: { billingMode: "transactions" },
      raw: {},
    });

    expect(transactions.processTransactionDispute).not.toHaveBeenCalled();
  });

  it("keeps reversing lost disputes through credits in credit mode", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "credits";
    const billing = createBillingDeps();
    const transactions = createTransactionDeps();
    const handler = createPaymentEventHandler({
      creditPackages: [],
      billing,
      transactions,
    });

    await handler({
      provider: "dodo",
      eventType: "dispute.lost",
      paymentId: "pay_1",
      disputeId: "dp_1",
      disputeStatus: "lost",
      raw: {},
    });

    expect(billing.processCreditDisputeLoss).toHaveBeenCalledWith("pay_1", "dp_1", "lost");
    expect(transactions.processTransactionDispute).not.toHaveBeenCalled();
  });

  it("records subscription refunds instead of demanding credit billing", async () => {
    // Falling through to the credits branch threw "Billing mode disabled: credits" and
    // dead-lettered every refund on the active subscriptions mode.
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "subscriptions";
    const billing = createBillingDeps();
    const recordSubscriptionPaymentReversal = vi.fn().mockResolvedValue("reversed");
    const handler = createPaymentEventHandler({
      creditPackages: [],
      billing,
      subscriptions: { handleSubscriptionWebhook: vi.fn(), recordSubscriptionPaymentReversal },
    });

    await handler({
      provider: "dodo",
      eventType: "refund.succeeded",
      paymentId: "pay_sub_1",
      refundId: "refund_sub_1",
      metadata: { billingMode: "subscriptions" },
      raw: {},
    });

    expect(recordSubscriptionPaymentReversal).toHaveBeenCalledWith({
      paymentId: "pay_sub_1",
      kind: "refund",
      referenceId: "refund_sub_1",
    });
    expect(billing.processCreditRefund).not.toHaveBeenCalled();
  });

  it("reverses lost subscription disputes and stays idempotent on replay", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "subscriptions";
    const billing = createBillingDeps();
    const recordSubscriptionPaymentReversal = vi.fn()
      .mockResolvedValueOnce("reversed")
      .mockResolvedValueOnce("already_reversed");
    const handler = createPaymentEventHandler({
      creditPackages: [],
      billing,
      subscriptions: { handleSubscriptionWebhook: vi.fn(), recordSubscriptionPaymentReversal },
    });
    const event = {
      provider: "dodo",
      eventType: "dispute.lost" as const,
      paymentId: "pay_sub_2",
      disputeId: "dp_sub_2",
      disputeStatus: "lost",
      metadata: { billingMode: "subscriptions" },
      raw: {},
    };

    await handler(event);
    await handler(event);

    expect(recordSubscriptionPaymentReversal).toHaveBeenCalledWith({
      paymentId: "pay_sub_2",
      kind: "dispute",
      referenceId: "dp_sub_2",
      reversalStatus: "lost",
    });
    expect(recordSubscriptionPaymentReversal).toHaveBeenCalledTimes(2);
    expect(billing.processCreditDisputeLoss).not.toHaveBeenCalled();
  });

  it("ignores non-reversal dispute events in subscription mode", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "subscriptions";
    const recordSubscriptionPaymentReversal = vi.fn();
    const handler = createPaymentEventHandler({
      creditPackages: [],
      billing: createBillingDeps(),
      subscriptions: { handleSubscriptionWebhook: vi.fn(), recordSubscriptionPaymentReversal },
    });

    await handler({
      provider: "dodo",
      eventType: "dispute.opened",
      paymentId: "pay_sub_3",
      disputeId: "dp_sub_3",
      metadata: { billingMode: "subscriptions" },
      raw: {},
    });

    expect(recordSubscriptionPaymentReversal).not.toHaveBeenCalled();
  });
});

describe("payment event logging", () => {
  it("emits one structured log per settled payment event", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "credits";
    const info = vi.mocked(logger.info);
    const handler = createPaymentEventHandler({
      creditPackages: [bronzeCreditPackage],
      billing: createBillingDeps(),
      checkoutIntents: createCheckoutIntentDeps(createCheckoutIntent()),
    });

    await handler({
      provider: "dodo",
      providerEventId: "evt_1",
      eventType: "payment.succeeded",
      paymentId: "pay_1",
      productId: "pdt_1",
      metadata: {
        userId: "user-1",
        billingMode: "credits",
        packageKey: "bronze",
        productId: "pdt_1",
        checkoutReferenceId: "checkout-ref-1",
      },
      currency: "EUR",
      totalAmount: 1000,
      taxAmount: 0,
      raw: {},
    });

    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith({
      providerEventId: "evt_1",
      paymentId: "pay_1",
      userId: "user-1",
      billingMode: "credits",
      eventType: "payment.succeeded",
      amount: 1000,
      currency: "EUR",
      outcome: "credits_purchase_recorded",
    }, "billing.payment_event");
  });

  it("logs a failed outcome and rethrows when the event is refused", async () => {
    (applicationConfig as { billing: { mode: "credits" | "subscriptions" | "transactions" } }).billing.mode = "credits";
    const error = vi.mocked(logger.error);
    const handler = createPaymentEventHandler({
      creditPackages: [bronzeCreditPackage],
      billing: createBillingDeps(),
      checkoutIntents: createCheckoutIntentDeps(null as never),
    });

    await expect(handler({
      provider: "dodo",
      providerEventId: "evt_2",
      eventType: "payment.succeeded",
      paymentId: "pay_2",
      productId: "pdt_1",
      metadata: {
        userId: "user-1",
        billingMode: "credits",
        packageKey: "bronze",
        productId: "pdt_1",
        checkoutReferenceId: "checkout-ref-1",
      },
      currency: "EUR",
      totalAmount: 1000,
      taxAmount: 0,
      raw: {},
    })).rejects.toThrow(/checkout intent/);

    expect(error).toHaveBeenCalledWith(expect.objectContaining({
      providerEventId: "evt_2",
      paymentId: "pay_2",
      userId: "user-1",
      billingMode: "credits",
      outcome: "failed",
    }), "billing.payment_event");
  });
});

describe("product payment event hook", () => {
  const event = { provider: "dodo", eventType: "payment.succeeded", paymentId: "pay_1", raw: {} } as never;

  it("calls the product hook for every event and never lets it block billing", async () => {
    const onPaymentEvent = vi.fn().mockRejectedValue(new Error("product failure"));
    const handler = createPaymentEventHandler({ creditPackages: [], billing: createBillingDeps() as never, onPaymentEvent });
    await handler(event).catch(() => undefined);
    expect(onPaymentEvent).toHaveBeenCalledWith(event);
    expect(logger.error).not.toHaveBeenCalledWith(expect.stringContaining("product failure"));
  });
});

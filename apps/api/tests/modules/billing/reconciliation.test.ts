import "../../support/mock-billing-catalog";
import { describe, expect, it, vi, type Mock } from "vitest";

vi.mock("../../../src/observability/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), audit: vi.fn() },
}));

import { logger } from "../../../src/observability/logger";
import { createBillingReconciliationService } from "../../../src/modules/billing/reconciliation";

const NOW = new Date("2026-08-30T12:00:00.000Z");
const HOUR_MS = 60 * 60 * 1000;
const SETTLED_AT = new Date(NOW.getTime() - 48 * HOUR_MS);
const JUST_NOW = new Date(NOW.getTime() - 60_000);

function query(result: unknown[]) {
  const chain: Record<string, unknown> = {};
  chain.from = () => chain;
  chain.where = () => chain;
  chain.limit = () => chain;
  chain.then = (resolve: (value: unknown[]) => unknown, reject: (error: unknown) => unknown) => Promise.resolve(result).then(resolve, reject);
  return chain;
}

function createDb(results: unknown[][] = []) {
  let index = 0;
  return { select: vi.fn(() => query(results[index++] ?? [])) };
}

function createProvider(overrides: Record<string, unknown> = {}) {
  return {
    name: "dodo" as const,
    capabilities: { checkout: true, customerPortal: false, invoices: false, refunds: false, discounts: false, finance: {} },
    createCheckoutUrl: vi.fn(),
    finance: {
      listPayments: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
      listSubscriptions: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
      ...overrides,
    },
  } as never;
}

type RepairFakes = {
  upsertUserSubscription: Mock;
  recordSubscriptionPaymentReversal: Mock;
  expireCheckoutIntent: Mock;
};

function createRepair(overrides: Partial<RepairFakes> = {}): RepairFakes {
  return {
    upsertUserSubscription: vi.fn().mockResolvedValue({}),
    recordSubscriptionPaymentReversal: vi.fn().mockResolvedValue("reversed"),
    expireCheckoutIntent: vi.fn().mockResolvedValue({}),
    ...overrides,
  };
}

function createService(
  results: unknown[][] = [],
  providerOverrides: Record<string, unknown> = {},
  recordOperationalEvent?: Mock,
  repair = createRepair(),
) {
  return createBillingReconciliationService({
    db: createDb(results) as never,
    paymentProvider: createProvider(providerOverrides),
    now: () => NOW,
    recordOperationalEvent,
    repair,
  });
}

describe("billing reconciliation", () => {
  it("paginates provider inventories and reports provider-only payments", async () => {
    const listPayments = vi.fn()
      .mockResolvedValueOnce({ items: [{ paymentId: "pay-1", status: "completed" }], nextCursor: "next" })
      .mockResolvedValueOnce({ items: [{ paymentId: "pay-2", status: "completed" }], nextCursor: null });

    const result = await createService([], { listPayments }).reconcileProviderBillingState();

    expect(listPayments).toHaveBeenCalledTimes(2);
    expect(listPayments).toHaveBeenLastCalledWith(expect.objectContaining({ createdAtGte: result.windowStart.toISOString() }));
    expect(result.counts.providerPayments).toBe(2);
    expect(result.issues).toEqual([
      expect.objectContaining({ type: "missing_local_payment", resourceId: "pay-1" }),
      expect.objectContaining({ type: "missing_local_payment", resourceId: "pay-2" }),
    ]);
  });

  it("batches credit, subscription, transaction, and subscription drift checks", async () => {
    const service = createService([
      [{ paymentId: "local-only", status: "completed", createdAt: SETTLED_AT, creditsGrantedAt: null }],
      [],
      [],
      [{ providerSubscriptionId: "sub-1", dodoSubscriptionId: null, status: "active" }],
      [],
      [{ paymentId: "pay-1", status: "pending" }],
      [],
      [],
      [{ providerSubscriptionId: "sub-1", dodoSubscriptionId: null, status: "active" }],
    ], {
      listPayments: vi.fn().mockResolvedValue({ items: [{ paymentId: "pay-1", status: "completed" }], nextCursor: null }),
      listSubscriptions: vi.fn().mockResolvedValue({ items: [{ subscriptionId: "sub-1", status: "cancelled" }], nextCursor: null }),
    });

    const result = await service.reconcileProviderBillingState();

    expect(result.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "payment_status_mismatch", resourceId: "pay-1", localResourceType: "credit_purchase" }),
      expect.objectContaining({ type: "missing_provider_payment", resourceId: "local-only" }),
      expect.objectContaining({ type: "subscription_status_mismatch", resourceId: "sub-1" }),
    ]));
  });

  it("reports granted credit purchases that have no purchase ledger entry", async () => {
    const service = createService([
      [
        { paymentId: "pay-granted", status: "completed", createdAt: SETTLED_AT, creditsGrantedAt: SETTLED_AT },
        { paymentId: "pay-unledgered", status: "completed", createdAt: SETTLED_AT, creditsGrantedAt: SETTLED_AT },
      ],
      [],
      [],
      [],
      [],
      [{ referenceId: "pay-granted" }],
    ]);

    const result = await service.reconcileProviderBillingState();

    expect(result.counts.grantedCreditPurchases).toBe(2);
    expect(result.issues).toContainEqual(expect.objectContaining({
      type: "missing_credit_grant",
      resourceId: "pay-unledgered",
      localResourceType: "credit_purchase",
    }));
    expect(result.issues).not.toContainEqual(expect.objectContaining({ type: "missing_credit_grant", resourceId: "pay-granted" }));
  });

  it("reports checkout intents left pending past the stale window", async () => {
    const service = createService([
      [],
      [],
      [],
      [],
      [{ referenceId: "ref-1", billingMode: "credits", createdAt: SETTLED_AT }],
    ]);

    const result = await service.reconcileProviderBillingState();

    expect(result.counts.staleCheckoutIntents).toBe(1);
    expect(result.issues).toContainEqual(expect.objectContaining({
      type: "stale_checkout_intent",
      resourceId: "ref-1",
      localResourceType: "checkout_intent",
    }));
  });

  it("ignores in-flight and recently settled local payments when the provider has not listed them", async () => {
    const service = createService([
      [
        { paymentId: "credit-pending", status: "pending", createdAt: SETTLED_AT, creditsGrantedAt: null },
        { paymentId: "credit-fresh", status: "completed", createdAt: JUST_NOW, creditsGrantedAt: null },
      ],
      [],
      [{ paymentId: "order-pending", status: "pending_payment", createdAt: SETTLED_AT }],
      [],
      [],
    ]);

    const result = await service.reconcileProviderBillingState();

    expect(result.counts.localPayments).toBe(3);
    expect(result.issues).toEqual([]);
  });

  it("persists and alerts on drift through the operational events service", async () => {
    const recordOperationalEvent = vi.fn().mockResolvedValue({ success: true });
    const service = createService([
      [{ paymentId: "orphan-payment", status: "refunded", createdAt: SETTLED_AT, creditsGrantedAt: null }],
    ], {}, recordOperationalEvent);

    await service.reconcileProviderBillingState();

    expect(recordOperationalEvent).toHaveBeenCalledWith(expect.objectContaining({
      category: "integration",
      action: "billing.reconciliation.drift",
      outcome: "failure",
      source: "billing-reconciliation",
      targetType: "payment_provider",
      targetId: "dodo",
      metadata: expect.objectContaining({
        issueCount: 1,
        issueTypes: { missing_provider_payment: 1 },
        issues: [expect.objectContaining({ type: "missing_provider_payment", resourceId: "orphan-payment" })],
      }),
    }));
    expect(logger.audit).toHaveBeenCalledWith(
      expect.objectContaining({ issueCount: 1 }),
      "billing.reconciliation.drift",
    );
  });

  it("records a clean reconciliation without raising an alert", async () => {
    const recordOperationalEvent = vi.fn().mockResolvedValue({ success: true });

    await createService([], {}, recordOperationalEvent).reconcileProviderBillingState();

    expect(recordOperationalEvent).toHaveBeenCalledWith(expect.objectContaining({
      action: "billing.reconciliation.clean",
      outcome: "success",
    }));
    expect(logger.audit).not.toHaveBeenCalled();
  });

  it("records a failure event when reconciliation throws", async () => {
    const recordOperationalEvent = vi.fn().mockResolvedValue({ success: true });
    const service = createService([], { listPayments: undefined }, recordOperationalEvent);

    await expect(service.reconcileProviderBillingStateSafely()).rejects.toThrow("finance support is not configured");
    expect(recordOperationalEvent).toHaveBeenCalledWith(expect.objectContaining({
      action: "billing.reconciliation.failed",
      outcome: "failure",
      errorMessage: "Payment provider finance support is not configured",
    }));
  });

  it("requires provider finance support", async () => {
    const service = createService([], { listPayments: undefined });

    await expect(service.reconcileProviderBillingState()).rejects.toThrow("finance support is not configured");
  });

  it("adopts the provider subscription status locally and counts it repaired", async () => {
    const repair = createRepair();
    const periodEnd = new Date(NOW.getTime() + 10 * 24 * HOUR_MS);
    const service = createService([
      [],
      [],
      [],
      [{ providerSubscriptionId: "sub-1", dodoSubscriptionId: "sub-1", status: "active" }],
      [],
      [{
        userId: "user-1",
        planKey: "pro",
        providerCustomerId: "cus-1",
        providerSubscriptionId: "sub-1",
        dodoSubscriptionId: "sub-1",
        status: "active",
        currentPeriodStart: SETTLED_AT,
        currentPeriodEnd: periodEnd,
      gracePeriodEnd: null,
        cancelAtPeriodEnd: false,
      }],
    ], {
      listSubscriptions: vi.fn().mockResolvedValue({ items: [{ subscriptionId: "sub-1", status: "cancelled" }], nextCursor: null }),
    }, undefined, repair);

    const result = await service.reconcileProviderBillingState();

    expect(repair.upsertUserSubscription).toHaveBeenCalledWith({
      userId: "user-1",
      planKey: "pro",
      providerCustomerId: "cus-1",
      providerSubscriptionId: "sub-1",
      dodoSubscriptionId: "sub-1",
      status: "canceled",
      currentPeriodStart: SETTLED_AT,
      currentPeriodEnd: periodEnd,
      gracePeriodEnd: null,
      cancelAtPeriodEnd: false,
      providerEventAt: NOW,
    });
    expect(result.repairs).toMatchObject({ attempted: 1, succeeded: 1, failed: 0, unrepairable: 0, unrepairableTypes: {} });
    expect(result.repairs.details).toEqual([
      { type: "subscription_status_mismatch", resourceId: "sub-1", outcome: "repaired", error: null },
    ]);
  });

  it("marks a provider-refunded subscription payment reversed", async () => {
    const repair = createRepair();
    const service = createService([
      [],
      [{ paymentId: "pay-sub", status: "completed", createdAt: SETTLED_AT }],
      [],
      [],
      [],
      [],
      [{ paymentId: "pay-sub", status: "completed" }],
      [],
    ], {
      listPayments: vi.fn().mockResolvedValue({ items: [{ paymentId: "pay-sub", status: "refunded" }], nextCursor: null }),
    }, undefined, repair);

    const result = await service.reconcileProviderBillingState();

    expect(repair.recordSubscriptionPaymentReversal).toHaveBeenCalledWith({ paymentId: "pay-sub", kind: "refund", referenceId: null });
    expect(result.repairs).toMatchObject({ attempted: 1, succeeded: 1, failed: 0, unrepairable: 0 });
  });

  it("reports refunded credit purchases and transaction orders without reversing them", async () => {
    const repair = createRepair();
    const service = createService([
      [{ paymentId: "pay-credit", status: "completed", createdAt: SETTLED_AT, creditsGrantedAt: null }],
      [],
      [{ paymentId: "pay-order", status: "paid", createdAt: SETTLED_AT }],
      [],
      [],
      [{ paymentId: "pay-credit", status: "completed" }],
      [],
      [{ paymentId: "pay-order", status: "paid" }],
    ], {
      listPayments: vi.fn().mockResolvedValue({
        items: [{ paymentId: "pay-credit", status: "refunded" }, { paymentId: "pay-order", status: "refunded" }],
        nextCursor: null,
      }),
    }, undefined, repair);

    const result = await service.reconcileProviderBillingState();

    expect(result.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "payment_status_mismatch", resourceId: "pay-credit", localResourceType: "credit_purchase" }),
      expect.objectContaining({ type: "payment_status_mismatch", resourceId: "pay-order", localResourceType: "transaction_order" }),
    ]));
    expect(repair.recordSubscriptionPaymentReversal).not.toHaveBeenCalled();
    // Zero failures must not read as "nothing left to do": both refunds still need an operator.
    expect(result.repairs).toMatchObject({
      attempted: 0,
      succeeded: 0,
      failed: 0,
      unrepairable: 2,
      unrepairableTypes: { payment_status_mismatch: 2 },
    });
  });

  it("expires a stale pending checkout intent and audits the repair", async () => {
    const recordOperationalEvent = vi.fn().mockResolvedValue({ success: true });
    const repair = createRepair();
    const service = createService([
      [],
      [],
      [],
      [],
      [{ id: "intent-1", referenceId: "ref-1", billingMode: "credits", createdAt: SETTLED_AT }],
    ], {}, recordOperationalEvent, repair);

    const result = await service.reconcileProviderBillingState();

    expect(repair.expireCheckoutIntent).toHaveBeenCalledWith({ id: "intent-1" });
    expect(result.repairs).toMatchObject({ attempted: 1, succeeded: 1, failed: 0, unrepairable: 0 });
    expect(recordOperationalEvent).toHaveBeenCalledWith(expect.objectContaining({
      action: "billing.reconciliation.repaired",
      outcome: "success",
      metadata: expect.objectContaining({
        issueType: "stale_checkout_intent",
        resourceId: "ref-1",
        repairedAt: NOW.toISOString(),
      }),
    }));
    expect(recordOperationalEvent).toHaveBeenCalledWith(expect.objectContaining({
      action: "billing.reconciliation.drift_repaired",
      outcome: "success",
      errorCode: null,
    }));
  });

  it("reports a provider-only payment without attempting a repair", async () => {
    const repair = createRepair();
    const service = createService([], {
      listPayments: vi.fn().mockResolvedValue({ items: [{ paymentId: "pay-orphan", status: "completed" }], nextCursor: null }),
    }, undefined, repair);

    const result = await service.reconcileProviderBillingState();

    expect(result.issues).toEqual([expect.objectContaining({ type: "missing_local_payment", resourceId: "pay-orphan" })]);
    expect(result.repairs).toEqual({
      attempted: 0,
      succeeded: 0,
      failed: 0,
      unrepairable: 1,
      unrepairableTypes: { missing_local_payment: 1 },
      details: [],
      truncatedDetails: 0,
    });
    expect(repair.upsertUserSubscription).not.toHaveBeenCalled();
    expect(repair.recordSubscriptionPaymentReversal).not.toHaveBeenCalled();
    expect(repair.expireCheckoutIntent).not.toHaveBeenCalled();
  });

  it("records a failed repair without aborting the remaining repairs", async () => {
    const recordOperationalEvent = vi.fn().mockResolvedValue({ success: true });
    const repair = createRepair({
      expireCheckoutIntent: vi.fn()
        .mockRejectedValueOnce(new Error("intent row is locked"))
        .mockResolvedValueOnce({}),
    });
    const service = createService([
      [],
      [],
      [],
      [],
      [
        { id: "intent-1", referenceId: "ref-1", billingMode: "credits", createdAt: SETTLED_AT },
        { id: "intent-2", referenceId: "ref-2", billingMode: "subscriptions", createdAt: SETTLED_AT },
      ],
    ], {}, recordOperationalEvent, repair);

    const result = await service.reconcileProviderBillingState();

    expect(repair.expireCheckoutIntent).toHaveBeenCalledTimes(2);
    expect(result.repairs).toMatchObject({ attempted: 2, succeeded: 1, failed: 1, unrepairable: 0 });
    expect(result.repairs.details).toEqual([
      { type: "stale_checkout_intent", resourceId: "ref-1", outcome: "failed", error: "intent row is locked" },
      { type: "stale_checkout_intent", resourceId: "ref-2", outcome: "repaired", error: null },
    ]);
    expect(recordOperationalEvent).toHaveBeenCalledWith(expect.objectContaining({
      action: "billing.reconciliation.drift",
      outcome: "failure",
      errorMessage: "1 of 2 billing reconciliation issue(s) still need an operator.",
    }));
  });
});

import "../../support/mock-billing-catalog";
import { describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";

import type { PlatformDb } from "@platform/platform-db";

import {
  SUBSCRIPTION_DUNNING_GRACE_MS,
  calculateSubscriptionRecurringRevenue,
  normalizeSubscriptionStatus,
  createSubscriptionService,
  isCustomerVisibleSubscriptionPaymentStatus,
  subscriptionAccessCondition,
  subscriptionConfersAccess,
} from "../../../src/modules/billing/subscription-service";
import type { PaymentProviderFinanceCapabilities } from "../../../src/modules/payments/provider";

const noFinanceCapabilities: PaymentProviderFinanceCapabilities = {
  payments: false,
  subscriptions: false,
  refunds: false,
  ledger: false,
  discounts: false,
  products: false,
  disputes: false,
  payouts: false,
  paymentLineItems: false,
};

const listFinanceCapabilities: PaymentProviderFinanceCapabilities = {
  ...noFinanceCapabilities,
  payments: true,
  subscriptions: true,
};

describe("subscription service helpers", () => {
  it("normalizes provider subscription statuses", () => {
    expect(normalizeSubscriptionStatus("active")).toBe("active");
    expect(normalizeSubscriptionStatus("cancelled")).toBe("canceled");
    expect(normalizeSubscriptionStatus("failed")).toBe("past_due");
    expect(normalizeSubscriptionStatus("on_hold")).toBe("paused");
    expect(normalizeSubscriptionStatus("pending")).toBe("paused");
  });

  it("denies access to a subscription whose first payment has not settled", () => {
    expect(subscriptionConfersAccess({ status: "trialing", currentPeriodEnd: null })).toBe(false);
    expect(subscriptionConfersAccess({
      status: "trialing",
      currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    })).toBe(false);
  });

  it("keeps a canceled subscription entitled until the paid period ends", () => {
    const now = new Date("2026-05-01T00:00:00.000Z");

    expect(subscriptionConfersAccess({
      status: "canceled",
      currentPeriodEnd: new Date("2026-05-01T00:00:01.000Z"),
    }, now)).toBe(true);
    expect(subscriptionConfersAccess({
      status: "canceled",
      currentPeriodEnd: new Date("2026-04-30T23:59:59.000Z"),
    }, now)).toBe(false);
    expect(subscriptionConfersAccess({ status: "canceled", currentPeriodEnd: null }, now)).toBe(false);
  });

  it("keeps a past_due subscription entitled for the dunning grace only", () => {
    const now = new Date("2026-05-10T00:00:00.000Z");
    const graceEnd = new Date(now.getTime() - SUBSCRIPTION_DUNNING_GRACE_MS);

    expect(SUBSCRIPTION_DUNNING_GRACE_MS).toBe(3 * 24 * 60 * 60 * 1000);
    expect(subscriptionConfersAccess({
      status: "past_due",
      currentPeriodEnd: new Date(graceEnd.getTime() + 1000),
    }, now)).toBe(true);
    expect(subscriptionConfersAccess({
      status: "past_due",
      currentPeriodEnd: new Date(graceEnd.getTime() - 1000),
    }, now)).toBe(false);
  });

  it("never entitles a deliberate hold or an expired subscription", () => {
    const currentPeriodEnd = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    expect(subscriptionConfersAccess({ status: "paused", currentPeriodEnd })).toBe(false);
    expect(subscriptionConfersAccess({ status: "expired", currentPeriodEnd })).toBe(false);
    expect(subscriptionConfersAccess({ status: "active", currentPeriodEnd: null })).toBe(true);
  });

  it("expresses the same entitlement rules as a single SQL predicate", () => {
    const now = new Date("2026-05-10T00:00:00.000Z");
    const query = new PgDialect().sqlToQuery(subscriptionAccessCondition(now));

    expect(query.params).toEqual([
      "active",
      "canceled",
      now.toISOString(),
      "past_due",
      now.toISOString(),
    ]);
    expect(query.sql).not.toContain("trialing");
  });

  it("counts recurring revenue only for subscriptions that still confer access", () => {
    const now = new Date("2026-05-10T00:00:00.000Z");
    const revenue = calculateSubscriptionRecurringRevenue([
      { planKey: "ProMonthly", status: "active" },
      { planKey: "ProYearly", status: "trialing" },
      { planKey: "ProMonthly", status: "canceled", currentPeriodEnd: new Date("2026-04-01T00:00:00.000Z") },
      { planKey: "ProYearly", status: "canceled", currentPeriodEnd: new Date("2026-06-01T00:00:00.000Z") },
    ], now);

    expect(revenue.monthlyRecurringRevenue).toBeCloseTo(14.6483, 4);
    expect(revenue.annualRecurringRevenue).toBeCloseTo(175.78, 2);
  });

  it("downloads subscription invoices only for owner completed payments", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({ invoice_pdf: "https://invoices.test/subscription.pdf" }),
      }),
    );
    const service = createSubscriptionService({
      db: {
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue([{ id: "sp_1", userId: "u1", paymentStatus: "completed" }]),
            }),
          }),
        }),
      } as any,
      paymentProvider: {
        name: "dodo",
        capabilities: {
          checkout: true,
          customerPortal: false,
          invoices: true,
          refunds: false,
          discounts: false,
          finance: noFinanceCapabilities,
        },
        createCheckoutUrl: vi.fn(),
        getInvoice: vi.fn(async () => ({ invoiceUrl: "https://invoices.test/subscription.pdf" })),
      },
    });

    await expect(service.downloadSubscriptionInvoice("u1", "pay_sub_1")).resolves.toEqual({
      success: true,
      invoiceUrl: "https://invoices.test/subscription.pdf",
    });
  });

  it("lists subscription plan distribution from local subscription rows", async () => {
    const groupBy = vi.fn().mockResolvedValue([
      { planKey: "starter", count: "2" },
      { planKey: "pro", count: "1" },
    ]);
    const from = vi.fn().mockReturnValue({ groupBy });
    const select = vi.fn().mockReturnValue({ from });
    const service = createSubscriptionService({ db: { select } as any });

    await expect(service.getPlanDistribution()).resolves.toEqual([
      { planKey: "starter", count: 2 },
      { planKey: "pro", count: 1 },
    ]);
  });

  it("lists recent subscription events from local event rows", async () => {
    const events = [
      {
        id: "evt_1",
        userId: "user_1",
        providerSubscriptionId: "sub_1",
        dodoSubscriptionId: "sub_1",
        eventType: "subscription.active",
        status: "active",
        createdAt: new Date("2026-04-30T10:00:00.000Z"),
      },
    ];
    const limit = vi.fn().mockResolvedValue(events);
    const orderBy = vi.fn().mockReturnValue({ limit });
    const from = vi.fn().mockReturnValue({ orderBy });
    const select = vi.fn().mockReturnValue({ from });
    const service = createSubscriptionService({ db: { select } as any });

    await expect(service.listSubscriptionEvents(10)).resolves.toEqual(events);
    expect(limit).toHaveBeenCalledWith(10);
  });

  it("lists subscription payments with user details", async () => {
    const payments = [
      "pending",
      "completed",
      "failed",
      "refunded",
      "cancelled",
      "processing",
      "requires_customer_action",
      "requires_merchant_action",
      "requires_payment_method",
      "requires_confirmation",
      "requires_capture",
      "partially_captured",
      "partially_captured_and_capturable",
    ].map((paymentStatus, index) => ({
      id: `sp_${index}`,
      userId: "user_1",
      planKey: "starter",
      paymentId: `pay_${index}`,
      paymentStatus,
      priceInclVat: 1900,
      userEmail: "alice@example.com",
    }));
    const paymentsOffset = vi.fn().mockResolvedValue(payments);
    const paymentsLimit = vi.fn().mockReturnValue({ offset: paymentsOffset });
    const paymentsOrderBy = vi.fn().mockReturnValue({ limit: paymentsLimit });
    const paymentsWhere = vi.fn().mockReturnValue({ orderBy: paymentsOrderBy });
    const paymentsInnerJoin = vi.fn().mockReturnValue({ where: paymentsWhere });
    const paymentsFrom = vi.fn().mockReturnValue({ innerJoin: paymentsInnerJoin });

    const countWhere = vi.fn().mockResolvedValue([{ count: payments.length }]);
    const countInnerJoin = vi.fn().mockReturnValue({ where: countWhere });
    const countFrom = vi.fn().mockReturnValue({ innerJoin: countInnerJoin });
    const select = vi.fn()
      .mockReturnValueOnce({ from: paymentsFrom })
      .mockReturnValueOnce({ from: countFrom });
    const service = createSubscriptionService({ db: { select } as any });

    await expect(service.listSubscriptionPayments(5, 10, "alice@example.com")).resolves.toEqual({
      payments,
      total: payments.length,
      hasMore: false,
    });
    expect(paymentsLimit).toHaveBeenCalledWith(5);
    expect(paymentsOffset).toHaveBeenCalledWith(10);
    const paymentsQuery = new PgDialect().sqlToQuery(paymentsWhere.mock.calls[0]![0]);
    const countQuery = new PgDialect().sqlToQuery(countWhere.mock.calls[0]![0]);
    expect(paymentsQuery.params).toEqual(["%alice@example.com%"]);
    expect(countQuery.params).toEqual(["%alice@example.com%"]);
    expect(paymentsQuery.sql).not.toContain("payment_status");
    expect(countQuery.sql).not.toContain("payment_status");
  });

  it("filters customer subscription payments in SQL before the limit", async () => {
    const limit = vi.fn().mockResolvedValue([]);
    const orderBy = vi.fn().mockReturnValue({ limit });
    const where = vi.fn().mockReturnValue({ orderBy });
    const service = createSubscriptionService({
      db: {
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnValue({ where }),
        }),
      } as any,
    });

    await service.listUserSubscriptionPayments("user_1", 7);

    const query = new PgDialect().sqlToQuery(where.mock.calls[0]![0]);
    expect(query.sql).toContain("payment_status\" in");
    expect(query.params).toEqual(["user_1", "completed", "refunded"]);
    expect(limit).toHaveBeenCalledWith(7);
  });

  it.each([
    ["pending", false],
    ["completed", true],
    ["failed", false],
    ["refunded", true],
    ["cancelled", false],
    ["processing", false],
    ["requires_customer_action", false],
    ["requires_merchant_action", false],
    ["requires_payment_method", false],
    ["requires_confirmation", false],
    ["requires_capture", false],
    ["partially_captured", false],
    ["partially_captured_and_capturable", false],
  ] as const)("defines subscription payment status %s customer visibility", (status, expected) => {
    expect(isCustomerVisibleSubscriptionPaymentStatus(status)).toBe(expected);
  });

  it("returns provider-neutral identifiers for subscription responses", async () => {
    const subscription = {
      id: "us_1",
      userId: "user_1",
      planKey: "ProMonthly",
      dodoCustomerId: "cus_1",
      dodoSubscriptionId: "sub_1",
      status: "active",
    };
    const service = createSubscriptionService({
      db: {
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              orderBy: vi.fn().mockReturnValue({
                limit: vi.fn().mockResolvedValue([subscription]),
              }),
            }),
          }),
        }),
      } as unknown as PlatformDb,
    });

    await expect(service.getUserSubscription("user_1")).resolves.toEqual({
      ...subscription,
      providerCustomerId: "cus_1",
      providerSubscriptionId: "sub_1",
    });
  });

  // Regression: a stale `canceled` row created after an `active` one was displayed as the
  // subscription while the entitlement gate still granted the plan from the `active` row.
  it("shows the row the entitlement gate honours, not merely the newest row", async () => {
    const orderBy = vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue([]) });
    const service = createSubscriptionService({
      db: {
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ orderBy }) }),
        }),
      } as unknown as PlatformDb,
    });

    await expect(service.getUserSubscription("user_1")).resolves.toBeNull();

    const [accessRank, recency] = orderBy.mock.calls[0]!;
    const dialect = new PgDialect();
    const rank = dialect.sqlToQuery(accessRank);

    expect(rank.sql).toContain("case when");
    expect(rank.sql.trimEnd().endsWith("desc")).toBe(true);
    expect(rank.params).toEqual([
      "active",
      "canceled",
      expect.any(String),
      "past_due",
      expect.any(String),
    ]);
    expect(dialect.sqlToQuery(recency).sql).toContain("created_at");
  });

  it("keeps settled charges completed while provider refunds are pending", async () => {
    const payment = {
      id: "sp_1",
      userId: "user_1",
      paymentProvider: "dodo",
      paymentId: "pay_1",
      paymentStatus: "completed",
      paymentSnapshot: { existing: true },
    };
    const updateReturning = vi.fn()
      .mockResolvedValueOnce([{ ...payment, refundStatus: "requested" }])
      .mockResolvedValueOnce([{ ...payment, paymentStatus: "completed" }]);
    const updateWhere = vi.fn().mockReturnValue({ returning: updateReturning });
    const updateSet = vi.fn().mockReturnValue({ where: updateWhere });
    const update = vi.fn().mockReturnValue({ set: updateSet });
    const db = {
      transaction: vi.fn(async (callback) => callback({
        execute: vi.fn(),
        query: { subscriptionPayments: { findFirst: vi.fn().mockResolvedValue(payment) }, accountClosures: { findFirst: vi.fn().mockResolvedValue(null) } },
        update,
      })),
      update,
    };
    const createRefund = vi.fn().mockResolvedValue({
      refundId: "ref_1",
      paymentId: "pay_1",
      status: "pending",
      amount: 1900,
      currency: "EUR",
    });
    const service = createSubscriptionService({
      db: db as any,
      paymentProvider: {
        name: "dodo",
        capabilities: {
          checkout: true,
          customerPortal: false,
          invoices: false,
          refunds: true,
          discounts: false,
          finance: noFinanceCapabilities,
        },
        createCheckoutUrl: vi.fn(),
        createRefund,
      },
    });

    await expect(service.createSubscriptionRefund({
      paymentId: "pay_1",
      reason: "Customer request",
      actorUserId: "admin_1",
    })).resolves.toEqual(expect.objectContaining({
      refund: expect.objectContaining({ refundId: "ref_1" }),
      payment: expect.objectContaining({ paymentStatus: "completed" }),
    }));
    expect(createRefund).toHaveBeenCalledWith({
      paymentId: "pay_1",
      reason: "Customer request",
      metadata: {
        initiated_by: "admin_api",
        refund_attempt_id: expect.any(String),
        actor_user_id: "admin_1",
        user_id: "user_1",
        local_subscription_payment_id: "sp_1",
      },
      idempotencyKey: expect.stringMatching(/^subscription-refund:dodo:pay_1:/),
    });
    expect(updateSet).toHaveBeenLastCalledWith(expect.objectContaining({
      paymentStatus: "completed",
      refundStatus: "pending",
    }));
  });

  it("retains an uncertain refund claim after a provider failure", async () => {
    const payment = {
      id: "sp_1",
      userId: "user_1",
      paymentProvider: "dodo",
      paymentId: "pay_1",
      paymentStatus: "completed",
      paymentSnapshot: null,
    };
    const updateReturning = vi.fn().mockResolvedValueOnce([{ ...payment, refundStatus: "requested" }]);
    const updateWhere = vi.fn().mockReturnValue({ returning: updateReturning });
    const updateSet = vi.fn().mockReturnValue({ where: updateWhere });
    const update = vi.fn().mockReturnValue({ set: updateSet });
    const db = {
      transaction: vi.fn(async (callback) => callback({
        execute: vi.fn(),
        query: { subscriptionPayments: { findFirst: vi.fn().mockResolvedValue(payment) }, accountClosures: { findFirst: vi.fn().mockResolvedValue(null) } },
        update,
      })),
      update,
    };
    const service = createSubscriptionService({
      db: db as any,
      paymentProvider: {
        name: "dodo",
        capabilities: {
          checkout: true,
          customerPortal: false,
          invoices: false,
          refunds: true,
          discounts: false,
          finance: noFinanceCapabilities,
        },
        createCheckoutUrl: vi.fn(),
        createRefund: vi.fn().mockRejectedValue(new Error("provider failed")),
      },
    });

    await expect(service.createSubscriptionRefund({ paymentId: "pay_1" })).rejects.toThrow("provider failed");
    expect(updateSet).toHaveBeenLastCalledWith(expect.objectContaining({ refundStatus: "uncertain" }));
  });

  it("summarizes subscription finance from local and provider rows", async () => {
    const from = vi.fn().mockResolvedValue([
      { paymentId: "pay_1", dodoSubscriptionId: "sub_1", paymentStatus: "completed", priceInclVat: 1900, currency: "EUR" },
      { paymentId: "pay_2", dodoSubscriptionId: "sub_2", paymentStatus: "refunded", priceInclVat: 900, currency: "EUR" },
      { paymentId: "pay_3", dodoSubscriptionId: "sub_3", paymentStatus: "failed", priceInclVat: 2900, currency: "EUR" },
      { paymentId: "pay_4", dodoSubscriptionId: "sub_4", paymentStatus: "pending", priceInclVat: 3900, currency: "EUR" },
    ]);
    const select = vi.fn().mockReturnValue({ from });
    const service = createSubscriptionService({
      db: { select } as any,
      paymentProvider: {
        name: "dodo",
        capabilities: {
          checkout: true,
          customerPortal: false,
          invoices: false,
          refunds: false,
          discounts: false,
          finance: listFinanceCapabilities,
        },
        createCheckoutUrl: vi.fn(),
        finance: {
          listPayments: vi.fn().mockResolvedValue({ items: [{ paymentId: "pay_1" }, { paymentId: "pay_provider_only" }] }),
          listSubscriptions: vi.fn().mockResolvedValue({ items: [{ subscriptionId: "sub_1" }, { subscriptionId: "sub_provider_only" }] }),
        },
      },
    });

    await expect(service.getSubscriptionFinanceSummary()).resolves.toEqual({
      currency: "EUR",
      grossRevenue: 19,
      refundedRevenue: 9,
      netRevenue: 10,
      totalPayments: 4,
      completedPayments: 1,
      refundedPayments: 1,
      failedPayments: 1,
      pendingPayments: 1,
      providerFinanceAvailable: true,
      providerPaymentsChecked: 2,
      providerSubscriptionsChecked: 2,
      unmatchedProviderPayments: 1,
      unmatchedProviderSubscriptions: 1,
    });
  });

  // Regression: webhook-recovery replays failed events with up to an hour of backoff, so a stale
  // `subscription.cancelled` could land after a newer `subscription.active` and overwrite it.
  // Provider timestamps are second-granular, so the guard also has to settle exact ties, and it
  // settles them toward the more restrictive status rather than toward whoever arrived last.
  it("refuses to apply a subscription event older than the stored one", async () => {
    const onConflictDoUpdate = vi.fn().mockReturnValue({ returning: vi.fn().mockResolvedValue([]) });
    const insert = vi.fn().mockReturnValue({
      values: vi.fn().mockReturnValue({ onConflictDoUpdate }),
    });
    const service = createSubscriptionService({ db: { insert } as unknown as PlatformDb });
    const providerEventAt = new Date("2026-05-01T00:00:00.000Z");

    await expect(service.upsertUserSubscription({
      userId: "user_1",
      planKey: "ProMonthly",
      dodoSubscriptionId: "sub_1",
      status: "cancelled",
      currentPeriodEnd: new Date("2026-06-01T00:00:00.000Z"),
      providerEventAt,
    })).resolves.toBeNull();

    const conflict = onConflictDoUpdate.mock.calls[0]![0];
    const guard = new PgDialect().sqlToQuery(conflict.setWhere);

    expect(guard.sql).toContain("provider_event_at");
    expect(guard.sql).toContain("<");
    expect(guard.sql).not.toContain("<=");
    expect(guard.params).toEqual([
      providerEventAt.toISOString(),
      providerEventAt.toISOString(),
      "active",
      "trialing",
      "past_due",
      "paused",
      "canceled",
    ]);
    expect(conflict.set.providerEventAt).toEqual(providerEventAt);
  });

  // Reversal replay, identity and concurrent updates are exercised against PostgreSQL
  // in invoice-reversals.integration.test.ts.
});

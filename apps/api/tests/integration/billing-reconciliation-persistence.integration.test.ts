import "../support/mock-billing-catalog";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";

import {
  billingReconciliationIssues,
  billingReconciliationRuns,
  transactionOrders,
  user,
  checkoutIntents,
} from "@platform/platform-db";

import { createBillingReconciliationService } from "../../src/modules/billing/reconciliation";
import { createBillingReconciliationStore } from "../../src/modules/billing/reconciliation-store";
import type { PaymentProvider, ProviderPaymentListItem } from "../../src/modules/payments/provider";
import { createFixtureUser, fixtureToken, openTestDatabase } from "../support/database";

vi.mock("../../src/observability/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), audit: vi.fn() },
}));

let database: ReturnType<typeof openTestDatabase>;
const fixtureUserIds = new Set<string>();
const fixtureProviders = new Set<string>();

function payment(paymentId: string, status: string): ProviderPaymentListItem {
  return {
    provider: "integration",
    paymentId,
    subscriptionId: null,
    customer: null,
    status,
    amount: { amount: 1000, currency: "EUR" },
    createdAt: new Date().toISOString(),
    invoiceUrl: null,
    refundStatus: null,
    disputeStatus: null,
    paymentMethod: null,
    paymentMethodType: null,
    errorCode: null,
    errorMessage: null,
  };
}

function provider(name: string, payments: ProviderPaymentListItem[]): PaymentProvider {
  fixtureProviders.add(name);
  return {
    name,
    capabilities: {
      checkout: false,
      customerPortal: false,
      invoices: false,
      refunds: false,
      discounts: false,
      finance: {
        payments: true,
        subscriptions: true,
        refunds: false,
        ledger: false,
        discounts: false,
        products: false,
        disputes: false,
        payouts: false,
        paymentLineItems: false,
      },
    },
    createCheckoutUrl: () => "https://checkout.example.test",
    finance: {
      listPayments: async () => ({ items: payments }),
      listSubscriptions: async () => ({ items: [] }),
    },
  };
}

/** Drives the real service with the real store so persistence is exercised through `publishResult`. */
function reconcile(providerName: string, payments: ProviderPaymentListItem[]) {
  const store = createBillingReconciliationStore({ db: database.db });
  return createBillingReconciliationService({
    db: database.db,
    paymentProvider: provider(providerName, payments),
    recordRun: store.recordRun,
    repair: {
      upsertUserSubscription: vi.fn(),
      recordSubscriptionPaymentReversal: vi.fn(),
      expireCheckoutIntent: vi.fn(),
    },
  }).reconcileProviderBillingState();
}

function issuesOf(providerName: string) {
  return database.db
    .select()
    .from(billingReconciliationIssues)
    .where(eq(billingReconciliationIssues.provider, providerName));
}

function runsOf(providerName: string) {
  return database.db
    .select()
    .from(billingReconciliationRuns)
    .where(eq(billingReconciliationRuns.provider, providerName));
}

describe("billing reconciliation persistence PostgreSQL integration", () => {
  beforeAll(() => {
    database = openTestDatabase();
  });

  afterEach(async () => {
    const providers = [...fixtureProviders];
    if (providers.length > 0) {
      await database.db.delete(billingReconciliationIssues).where(inArray(billingReconciliationIssues.provider, providers));
      await database.db.delete(billingReconciliationRuns).where(inArray(billingReconciliationRuns.provider, providers));
    }
    fixtureProviders.clear();
    for (const userId of fixtureUserIds) {
      await database.db.delete(user).where(eq(user.id, userId));
    }
    fixtureUserIds.clear();
  });

  afterAll(async () => {
    await database.sql.end();
  });

  it("persists the run summary and the issues an operator still has to touch", async () => {
    const providerName = fixtureToken("persist");
    const providerOnly = fixtureToken("provider-only");

    const result = await reconcile(providerName, [payment(providerOnly, "completed")]);

    const [run] = await runsOf(providerName);
    expect(run).toMatchObject({
      issueCount: result.issues.length,
      unresolvedCount: result.unresolved.length,
      repairsSucceeded: 0,
      repairsUnrepairable: result.repairs.unrepairable,
    });
    expect(run?.checkedAt.toISOString()).toBe(result.checkedAt.toISOString());

    const stored = await issuesOf(providerName);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      type: "missing_local_payment",
      resourceId: providerOnly,
      status: "open",
      // No repair path exists for a payment the provider has and we do not: a retry can never
      // clear it, so the queue has to say so.
      unrepairable: true,
    });
  });

  it("keeps one row per drift across runs and resolves what a later run stops reporting", async () => {
    const providerName = fixtureToken("lifecycle");
    const providerOnly = fixtureToken("lifecycle-payment");

    await reconcile(providerName, [payment(providerOnly, "completed")]);
    const [first] = await issuesOf(providerName);
    await reconcile(providerName, [payment(providerOnly, "completed")]);
    const [second] = await issuesOf(providerName);

    expect(second?.id).toBe(first?.id);
    expect(second?.firstSeenAt.toISOString()).toBe(first?.firstSeenAt.toISOString());
    expect(second?.lastSeenAt.getTime()).toBeGreaterThan(first?.lastSeenAt.getTime() ?? 0);

    await reconcile(providerName, []);
    const [resolved] = await issuesOf(providerName);
    expect(resolved).toMatchObject({ id: first?.id, status: "resolved" });
    expect(resolved?.resolvedAt).not.toBeNull();

    // Drift that comes back is a live incident again, not history.
    await reconcile(providerName, [payment(providerOnly, "completed")]);
    const [reopened] = await issuesOf(providerName);
    expect(reopened).toMatchObject({ id: first?.id, status: "open", resolvedAt: null });
  });

  it("leaves an acknowledged issue acknowledged while a run keeps reporting it", async () => {
    const providerName = fixtureToken("ack");
    const providerOnly = fixtureToken("ack-payment");
    const owner = await createFixtureUser(database.db, "reconciliation-ack-owner");
    fixtureUserIds.add(owner.id);
    const store = createBillingReconciliationStore({ db: database.db });

    await reconcile(providerName, [payment(providerOnly, "completed")]);
    const [open] = await issuesOf(providerName);

    const acknowledged = await store.acknowledgeIssue({
      id: open!.id,
      userId: owner.id,
      note: "Clawback raised with the provider",
    });
    expect(acknowledged).toMatchObject({ status: "acknowledged", acknowledgedBy: owner.id });

    await reconcile(providerName, [payment(providerOnly, "completed")]);
    const [stillAcknowledged] = await issuesOf(providerName);
    // Re-opening an issue somebody is already working would page them for their own ticket.
    expect(stillAcknowledged).toMatchObject({ status: "acknowledged", acknowledgedBy: owner.id });
    expect(stillAcknowledged?.lastSeenAt.getTime()).toBeGreaterThan(open!.lastSeenAt.getTime());

    const reopened = await store.reopenIssue({ id: open!.id });
    expect(reopened).toMatchObject({ status: "open", acknowledgedBy: null, acknowledgementNote: null });
    expect(await store.reopenIssue({ id: open!.id })).toBeNull();
  });

  it("does not queue drift the run repaired itself", async () => {
    const providerName = fixtureToken("repaired");
    const owner = await createFixtureUser(database.db, "reconciliation-repaired-owner");
    fixtureUserIds.add(owner.id);
    const refundedPaymentId = fixtureToken("refunded-payment");

    await database.db.insert(transactionOrders).values({
      userId: owner.id,
      status: "paid",
      currency: "EUR",
      subtotalAmount: 800,
      taxAmount: 200,
      totalAmount: 1000,
      paymentProvider: providerName,
      paymentId: refundedPaymentId,
      checkoutReferenceId: fixtureToken("repaired-checkout"),
    });

    const result = await reconcile(providerName, [payment(refundedPaymentId, "refunded")]);

    // A refunded transaction order is deliberately operator-driven, so this run reports it and
    // repairs nothing - the queue must carry it rather than the log alone.
    expect(result.repairs.succeeded).toBe(0);
    const stored = await issuesOf(providerName);
    expect(stored).toEqual([
      expect.objectContaining({ type: "payment_status_mismatch", resourceId: refundedPaymentId, status: "open" }),
    ]);
  });

  it("queues every unresolved issue even past the reporting detail cap", async () => {
    const providerName = fixtureToken("bulk");
    // The result caps `repairs.details` at 50 for logging. Deriving the queue from that list would
    // silently drop drift once a run exceeds it, which is exactly when the queue matters most.
    const payments = Array.from({ length: 60 }, (_, index) => payment(fixtureToken(`bulk-${index}`), "completed"));

    const result = await reconcile(providerName, payments);

    expect(result.unresolved).toHaveLength(60);
    expect(await issuesOf(providerName)).toHaveLength(60);

    const store = createBillingReconciliationStore({ db: database.db });
    const page = await store.listIssues({ limit: 25, offset: 0, status: "open" });
    expect(page.issues).toHaveLength(25);
    expect(page.total).toBeGreaterThanOrEqual(60);

    const [latest] = await database.db
      .select()
      .from(billingReconciliationRuns)
      .where(and(eq(billingReconciliationRuns.provider, providerName), eq(billingReconciliationRuns.unresolvedCount, 60)));
    expect(latest).toBeDefined();
  });

  it("queues nothing when a run repairs more issues than the detail cap reports", async () => {
    const providerName = fixtureToken("cap");
    const owner = await createFixtureUser(database.db, "reconciliation-cap-owner");
    fixtureUserIds.add(owner.id);
    const staleSince = new Date(Date.now() - 12 * 60 * 60 * 1000);

    // 60 repairable issues against a 50-row detail cap. Every one of them is repaired, so the queue
    // must stay empty. Deriving "repaired" from `repairs.details` would queue the last 10 as open,
    // unrepairable drift that no operator can act on because nothing is actually wrong.
    await database.db.insert(checkoutIntents).values(
      Array.from({ length: 60 }, (_, index) => ({
        userId: owner.id,
        billingMode: "transactions" as const,
        productId: `cap-product-${index}`,
        referenceId: fixtureToken(`cap-intent-${index}`),
        status: "pending" as const,
        createdAt: staleSince,
      })),
    );

    const result = await reconcile(providerName, []);

    expect(result.repairs.succeeded).toBeGreaterThanOrEqual(60);
    expect(result.repairs.details).toHaveLength(50);
    expect(result.unresolved).toHaveLength(0);
    expect(await issuesOf(providerName)).toHaveLength(0);

    const [run] = await runsOf(providerName);
    expect(run).toMatchObject({ unresolvedCount: 0 });
    expect(run?.repairsSucceeded).toBeGreaterThanOrEqual(60);
  });
});

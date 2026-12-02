import "../support/mock-billing-catalog";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import {
  transactionEntitlements,
  transactionOrderItems,
  transactionOrders,
  user,
} from "@platform/platform-db";

import { createTransactionService } from "../../src/modules/billing/transaction-service";
import type { PaymentProvider } from "../../src/modules/payments/provider";
import { createFixtureUser, fixtureToken, openTestDatabase } from "../support/database";

let database: ReturnType<typeof openTestDatabase>;
const fixtureUserIds = new Set<string>();
const alertSink = vi.fn();

function provider(createRefund: NonNullable<PaymentProvider["createRefund"]>): PaymentProvider {
  return {
    name: "integration",
    capabilities: {
      checkout: true,
      customerPortal: false,
      invoices: false,
      refunds: true,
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
    },
    createCheckoutUrl: () => "https://checkout.example.test",
    createRefund,
  };
}

async function seedRefundableOrder() {
  const owner = await createFixtureUser(database.db, "refund-owner");
  fixtureUserIds.add(owner.id);
  const paymentId = fixtureToken("refund-payment");
  const [order] = await database.db.insert(transactionOrders).values({
    userId: owner.id,
    status: "paid",
    currency: "EUR",
    subtotalAmount: 800,
    taxAmount: 200,
    totalAmount: 1000,
    paymentProvider: "integration",
    paymentId,
    checkoutReferenceId: fixtureToken("refund-checkout"),
    paidAt: new Date(),
    fulfilledAt: new Date(),
  }).returning();
  if (!order) throw new Error("Failed to create refundable order");

  const [item] = await database.db.insert(transactionOrderItems).values({
    orderId: order.id,
    productKey: "starterContent",
    quantity: 1,
    unitPrice: 1000,
    totalAmount: 1000,
    currency: "EUR",
    providerProductId: "provider-basic",
  }).returning();
  if (!item) throw new Error("Failed to create refundable order item");

  const [entitlement] = await database.db.insert(transactionEntitlements).values({
    userId: owner.id,
    orderId: order.id,
    orderItemId: item.id,
    unitIndex: 0,
    productKey: "starterContent",
    status: "available",
    sourcePaymentId: paymentId,
  }).returning();
  if (!entitlement) throw new Error("Failed to create refundable entitlement");

  return { owner, order, entitlement, paymentId };
}

function service(paymentProvider: PaymentProvider) {
  return createTransactionService({
    db: database.db,
    paymentProvider,
    checkoutIntents: {} as never,
    alert: alertSink,
  });
}

describe("transaction refund PostgreSQL integration", () => {
  beforeAll(() => {
    database = openTestDatabase();
  });

  afterEach(async () => {
    for (const userId of fixtureUserIds) {
      await database.db.delete(user).where(eq(user.id, userId));
    }
    fixtureUserIds.clear();
  });

  afterAll(async () => {
    await database.sql.end();
  });

  it("commits the provider refund and entitlement revocation atomically", async () => {
    const fixture = await seedRefundableOrder();
    const createRefund = vi.fn(async () => ({
      refundId: "refund-integration-1",
      paymentId: fixture.paymentId,
      status: "succeeded",
      amount: 1000,
      currency: "EUR",
    }));

    const result = await service(provider(createRefund)).createTransactionRefund({
      orderId: fixture.order.id,
      reason: "Integration test",
      actorUserId: fixture.owner.id,
    });

    expect(result.order.status).toBe("refunded");
    expect(result.refund.refundId).toBe("refund-integration-1");
    expect(createRefund).toHaveBeenCalledWith(expect.objectContaining({
      paymentId: fixture.paymentId,
      reason: "Integration test",
      idempotencyKey: expect.stringMatching(/^transaction-refund:integration:[a-f0-9-]{36}$/),
      metadata: expect.objectContaining({ local_transaction_order_id: fixture.order.id, actor_user_id: fixture.owner.id }),
    }));

    const storedOrder = await database.db.query.transactionOrders.findFirst({ where: eq(transactionOrders.id, fixture.order.id) });
    const storedEntitlement = await database.db.query.transactionEntitlements.findFirst({ where: eq(transactionEntitlements.id, fixture.entitlement.id) });
    expect(storedOrder?.status).toBe("refunded");
    expect(storedEntitlement?.status).toBe("refunded");
    expect(storedEntitlement?.refundedAt).toBeInstanceOf(Date);
  });

  it("keeps an ambiguous provider refund fenced without revoking or consuming its entitlement", async () => {
    const fixture = await seedRefundableOrder();
    const createRefund = vi.fn(async () => {
      throw new Error("provider unavailable");
    });

    await expect(service(provider(createRefund)).createTransactionRefund({ orderId: fixture.order.id }))
      .rejects.toThrow("provider unavailable");

    const storedOrder = await database.db.query.transactionOrders.findFirst({ where: eq(transactionOrders.id, fixture.order.id) });
    const storedEntitlement = await database.db.query.transactionEntitlements.findFirst({ where: eq(transactionEntitlements.id, fixture.entitlement.id) });
    expect(storedOrder?.status).toBe("refund_pending");
    expect(storedOrder?.refundSnapshot).toMatchObject({ adminRefund: { status: "uncertain" } });
    await expect(service(provider(createRefund)).consumeEntitlement(fixture.owner.id, fixture.entitlement.id)).rejects.toThrow("not available");
    await expect(service(provider(createRefund)).createTransactionRefund({ orderId: fixture.order.id })).rejects.toThrow();
    expect(createRefund).toHaveBeenCalledTimes(1);
    expect(storedEntitlement?.status).toBe("available");
    expect(storedEntitlement?.refundedAt).toBeNull();
  });

  it("retains pending refunds and only restores access for the matching failed attempt", async () => {
    const fixture = await seedRefundableOrder();
    const createRefund = vi.fn(async () => ({ refundId: "refund-pending", paymentId: fixture.paymentId, status: "pending" }));
    const api = service(provider(createRefund));
    const results = await Promise.allSettled([api.createTransactionRefund({ orderId: fixture.order.id }), api.createTransactionRefund({ orderId: fixture.order.id })]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(createRefund).toHaveBeenCalledTimes(1);
    expect((await database.db.query.transactionOrders.findFirst({ where: eq(transactionOrders.id, fixture.order.id) }))?.status).toBe("refund_pending");
    await expect(api.consumeEntitlement(fixture.owner.id, fixture.entitlement.id)).rejects.toThrow("not available");
    await expect(api.recordRefundState({ paymentId: fixture.paymentId, refundId: "older-refund", status: "failed" })).rejects.toThrow("ambiguous");
    await api.recordRefundState({ paymentId: fixture.paymentId, refundId: "refund-pending", status: "failed" });
    expect((await database.db.query.transactionOrders.findFirst({ where: eq(transactionOrders.id, fixture.order.id) }))?.status).toBe("paid");
    await api.consumeEntitlement(fixture.owner.id, fixture.entitlement.id);
  });

  it("keeps a successful webhook terminal when the provider response is subsequently lost", async () => {
    const fixture = await seedRefundableOrder();
    let api: ReturnType<typeof service>;
    api = service(provider(async () => {
      await api.processTransactionRefund(fixture.paymentId, "refund-before-response");
      throw new Error("Lost response");
    }));
    await expect(api.createTransactionRefund({ orderId: fixture.order.id })).rejects.toThrow("Lost response");
    expect((await database.db.query.transactionOrders.findFirst({ where: eq(transactionOrders.id, fixture.order.id) }))?.status).toBe("refunded");
    expect((await database.db.query.transactionEntitlements.findFirst({ where: eq(transactionEntitlements.id, fixture.entitlement.id) }))?.status).toBe("refunded");
  });

  it("rejects consumed entitlements before contacting the provider", async () => {
    const fixture = await seedRefundableOrder();
    await database.db.update(transactionEntitlements).set({ status: "consumed", consumedAt: new Date() })
      .where(eq(transactionEntitlements.id, fixture.entitlement.id));
    const createRefund = vi.fn(async () => ({
      refundId: "should-not-run",
      paymentId: fixture.paymentId,
      status: "succeeded",
    }));

    await expect(service(provider(createRefund)).createTransactionRefund({ orderId: fixture.order.id }))
      .rejects.toThrow("Orders with consumed entitlements cannot be refunded");
    expect(createRefund).not.toHaveBeenCalled();
  });

  it("reverses a provider-initiated refund without throwing when the entitlement was consumed", async () => {
    const fixture = await seedRefundableOrder();
    await database.db.update(transactionEntitlements).set({ status: "consumed", consumedAt: new Date() })
      .where(eq(transactionEntitlements.id, fixture.entitlement.id));

    const result = await service(provider(vi.fn())).processTransactionRefund(fixture.paymentId, "refund-integration-2");
    expect(result.status).toBe("partially_refunded");
    expect(result.refundId).toBe("refund-integration-2");

    const storedOrder = await database.db.query.transactionOrders.findFirst({ where: eq(transactionOrders.id, fixture.order.id) });
    const storedEntitlement = await database.db.query.transactionEntitlements.findFirst({ where: eq(transactionEntitlements.id, fixture.entitlement.id) });
    expect(storedOrder?.status).toBe("partially_refunded");
    expect(storedEntitlement?.status).toBe("consumed");
    expect(storedEntitlement?.metadata).toMatchObject({
      reconciliation: { reason: "refund_after_consumption", paymentId: fixture.paymentId, referenceId: "refund-integration-2" },
    });
    expect(alertSink).toHaveBeenCalledWith("billing.transaction.reversal_after_consumption", expect.objectContaining({
      kind: "refund",
      orderId: fixture.order.id,
      consumedEntitlementIds: [fixture.entitlement.id],
    }));
  });

  it("reverses a lost dispute and revokes the outstanding entitlement", async () => {
    const fixture = await seedRefundableOrder();

    const result = await service(provider(vi.fn())).processTransactionDispute(fixture.paymentId, "dispute-integration-1", "lost");
    expect(result.status).toBe("refunded");
    expect(result.disputeId).toBe("dispute-integration-1");

    const storedEntitlement = await database.db.query.transactionEntitlements.findFirst({ where: eq(transactionEntitlements.id, fixture.entitlement.id) });
    expect(storedEntitlement?.status).toBe("refunded");
    expect(storedEntitlement?.refundedAt).toBeInstanceOf(Date);

    await expect(service(provider(vi.fn())).processTransactionDispute(fixture.paymentId, "dispute-integration-1", "lost"))
      .resolves.toMatchObject({ status: "refunded" });
  });

  it("refuses a second order carrying the same payment id", async () => {
    const fixture = await seedRefundableOrder();

    const failure: unknown = await database.db.insert(transactionOrders).values({
      userId: fixture.owner.id,
      status: "paid",
      currency: "EUR",
      subtotalAmount: 800,
      taxAmount: 200,
      totalAmount: 1000,
      paymentProvider: "integration",
      paymentId: fixture.paymentId,
      checkoutReferenceId: fixtureToken("refund-checkout"),
    }).then(() => undefined, (error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    const cause = failure instanceof Error ? failure.cause : undefined;
    const constraint = cause && typeof cause === "object" && "constraint_name" in cause ? cause.constraint_name : undefined;
    expect(constraint).toBe("transaction_orders_payment_id_idx");
  });
});

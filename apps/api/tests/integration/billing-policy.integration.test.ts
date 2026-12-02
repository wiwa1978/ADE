import "../support/mock-billing-catalog";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { accountClosures, creditTransactions, creditUsageEvents, meteredOperations, transactionEntitlements, transactionOrderItems, transactionOrders, user, userCredits } from "@platform/platform-db";
import { compileProductBilling } from "../../src/composition/billing-config";
import { createBillingService } from "../../src/modules/billing/service";
import { createCapabilityService } from "../../src/modules/billing/capability-service";
import { createMeteredOperationService } from "../../src/modules/billing/metered-operations";
import { createSubscriptionService } from "../../src/modules/billing/subscription-service";
import { createTransactionService } from "../../src/modules/billing/transaction-service";
import { createDodoPaymentProvider } from "../../src/modules/payments/providers/dodo";
import { createFixtureUser, fixtureToken, openTestDatabase } from "../support/database";

const policy = compileProductBilling({
  version: 1, enabled: true, mode: "credits", maxCredits: 100,
  features: { A: { name: "A" }, B: { name: "B", credits: 1 }, C: { name: "C", credits: 5 }, D: { name: "D" } },
  subscriptions: { Bronze: { price: 500, currency: "EUR", interval: "month", includes: ["A", "B"] }, Silver: { price: 1000, currency: "EUR", interval: "month", inherits: ["Bronze"], includes: ["C"] } },
  creditPackages: { starter: { credits: 5, price: 500, currency: "EUR" } },
  transactions: { starterContent: { name: "C unlock", price: 500, currency: "EUR", includes: ["C"] } },
}, ["A", "B", "C", "D"].map(key => ({ key, endpoints: [`POST /features/${key}`] })));
const provider = createDodoPaymentProvider({ environment: "test_mode", appUrl: "https://test.invalid" });
let database: ReturnType<typeof openTestDatabase>;
const users = new Set<string>();
beforeAll(() => { database = openTestDatabase(); });
afterEach(async () => {
  for (const id of users) {
    await database.db.delete(creditUsageEvents).where(eq(creditUsageEvents.userId, id));
    await database.db.delete(user).where(eq(user.id, id));
    await database.db.delete(accountClosures).where(eq(accountClosures.userId, id));
  }
  users.clear();
});
afterAll(async () => { await database.sql.end(); });
async function owner() { const record = await createFixtureUser(database.db, "billing-policy"); users.add(record.id); return record; }
function services() {
  const billing = createBillingService({ db: database.db, capabilities: policy.catalog.capabilities, paymentProvider: provider, notifications: { createNotification: vi.fn(async () => undefined) }, audit: { recordAuditEntry: vi.fn(async () => undefined) } });
  const capabilities = createCapabilityService({ db: database.db, definitions: policy.catalog.capabilities, consumeCredits: billing.consumeCredits, getCreditBalance: billing.getCreditBalance });
  return { billing, capabilities, operations: createMeteredOperationService({ db: database.db, capabilities }) };
}
async function purchase(userId: string) {
  const paymentId = fixtureToken("credit-purchase");
  await services().billing.processCreditPurchase(userId, "advanced", paymentId, "completed");
  return paymentId;
}
async function entitlement(userId: string) {
  const paymentId = fixtureToken("oneoff");
  const [order] = await database.db.insert(transactionOrders).values({ userId, status: "paid", currency: "EUR", subtotalAmount: 500, taxAmount: 0, totalAmount: 500, paymentProvider: "dodo", paymentId, checkoutReferenceId: fixtureToken("checkout"), paidAt: new Date(), fulfilledAt: new Date() }).returning();
  const [item] = await database.db.insert(transactionOrderItems).values({ orderId: order!.id, productKey: "starterContent", quantity: 1, unitPrice: 500, totalAmount: 500, currency: "EUR", providerProductId: "fixture" }).returning();
  const [grant] = await database.db.insert(transactionEntitlements).values({ userId, orderId: order!.id, orderItemId: item!.id, unitIndex: 0, productKey: "starterContent", status: "available", sourcePaymentId: paymentId }).returning();
  return { order: order!, grant: grant!, paymentId };
}
function singleUse() {
  return createCapabilityService({ db: database.db, definitions: ["ticket", "other"].map(key => ({ key, defaultAccess: "denied", consumption: "entitlement", grants: { transactionProducts: ["starterContent"] } })), consumeCredits: vi.fn(), getCreditBalance: vi.fn() });
}

describe("configured billing policy through real database services", () => {
  it("honors settled purchases and promised bonuses above the discretionary wallet cap", async () => {
    const account = await owner(); const api = services();
    await database.db.insert(userCredits).values({ userId: account.id, balance: "9999" });
    const paymentId = fixtureToken("above-cap");
    await api.billing.processCreditPurchase(account.id, "advanced", paymentId, "completed", undefined, undefined, { creditGrant: { credits: 7, bonus: 2 } });
    await api.billing.processCreditPurchase(account.id, "advanced", paymentId, "completed", undefined, undefined, { creditGrant: { credits: 99, bonus: 99 } });
    expect((await api.billing.getCreditBalance(account.id)).balance).toBe("10008.00");
    await api.billing.processCreditRefund(paymentId, "refund-frozen-quantity");
    expect((await api.billing.getCreditBalance(account.id)).balance).toBe("9999.00");
  });
  it("keeps the sold quantity from a pending receipt even when the offer changes before completion", async () => {
    const account = await owner(); const api = services(); const paymentId = fixtureToken("pending-quantity");
    await api.billing.processCreditPurchase(account.id, "advanced", paymentId, "pending", undefined, undefined, { creditGrant: { credits: 7, bonus: 2 } });
    await api.billing.processCreditPurchase(account.id, "advanced", paymentId, "completed", undefined, undefined, { creditGrant: { credits: 99, bonus: 99 } });
    expect((await api.billing.getCreditBalance(account.id)).balance).toBe("9.00");
  });

  it("applies inherited plans, downgrade and cancellation without charging included features", async () => {
    const account = await owner(); const api = services(); const subscriptions = createSubscriptionService({ db: database.db }); const subscriptionId = fixtureToken("subscription");
    const update = (planKey: string, status: "active" | "cancelled", sequence: number) => subscriptions.upsertUserSubscription({ userId: account.id, planKey, status, providerSubscriptionId: subscriptionId, dodoSubscriptionId: subscriptionId, providerEventAt: new Date(Date.now() + sequence * 1000) });
    await update("Bronze", "active", 0);
    expect(await api.capabilities.resolveForUser(account.id)).toEqual(["A", "B"]);
    await update("Silver", "active", 1);
    expect(await api.capabilities.resolveForUser(account.id)).toEqual(["A", "B", "C"]);
    await api.operations.execute({ userId: account.id, key: "included", capability: "C", request: {} }, async () => ({ done: true }));
    expect(await database.db.select().from(creditTransactions).where(eq(creditTransactions.userId, account.id))).toHaveLength(0);
    await update("Bronze", "active", 2);
    expect(await api.capabilities.resolveForUser(account.id)).toEqual(["A", "B"]);
    await update("Bronze", "cancelled", 3);
    expect(await api.capabilities.resolveForUser(account.id)).toEqual([]);
  });

  it("grants a purchased package once and deducts the configured 1 and 5 credits per completed feature operation", async () => {
    const account = await owner(); const api = services(); const paymentId = await purchase(account.id);
    await api.billing.processCreditPurchase(account.id, "advanced", paymentId, "completed");
    expect((await api.billing.getCreditBalance(account.id)).balance).toBe("10.00");
    for (const capability of ["B", "C"]) await api.operations.execute({ userId: account.id, key: capability, capability, request: {} }, async () => ({ done: true }));
    expect((await api.billing.getCreditBalance(account.id)).balance).toBe("4.00");
    const ledger = await database.db.select().from(creditTransactions).where(eq(creditTransactions.userId, account.id));
    expect(ledger.map(entry => entry.amount).sort()).toEqual(["-1.00", "-5.00", "10.00"]);
    const stranger = await owner();
    await expect(api.operations.execute({ userId: stranger.id, key: "C", capability: "C", request: {} }, async () => ({}))).rejects.toThrow("Capability not available");
    await expect(api.operations.execute({ userId: account.id, key: "D", capability: "D", request: {} }, async () => ({}))).rejects.toThrow("Capability not available");
  });

  it("replays a final-balance credit consumption through the capability API", async () => {
    const account = await owner(); const api = services();
    await database.db.insert(userCredits).values({ userId: account.id, balance: "5" });
    const results = await Promise.all([api.capabilities.consume(account.id, "C", { idempotencyKey: "same-credit-use" }), api.capabilities.consume(account.id, "C", { idempotencyKey: "same-credit-use" })]);
    expect(results).toEqual([expect.objectContaining({ balanceAfter: "0.00" }), expect.objectContaining({ balanceAfter: "0.00" })]);
    expect((await api.billing.getCreditBalance(account.id)).balance).toBe("0.00");
    expect(await api.capabilities.consume(account.id, "C", { idempotencyKey: "same-credit-use" })).toMatchObject({ alreadyProcessed: true });
  });

  it("a durable transaction unlock avoids credit charges, and its refund removes access", async () => {
    const account = await owner(); const api = services(); const grant = await entitlement(account.id);
    await api.operations.execute({ userId: account.id, key: "unlock", capability: "C", request: {} }, async () => ({ done: true }));
    expect(await api.capabilities.consume(account.id, "C", { idempotencyKey: "unlock-again" })).toMatchObject({ consumption: "none" });
    expect(await database.db.select().from(creditTransactions).where(eq(creditTransactions.userId, account.id))).toHaveLength(0);
    await createTransactionService({ db: database.db, paymentProvider: provider, checkoutIntents: {} as never, alert: vi.fn() }).processTransactionRefund(grant.paymentId, "refund-unlock");
    await expect(api.operations.execute({ userId: account.id, key: "after-refund", capability: "C", request: {} }, async () => ({}))).rejects.toThrow("Capability not available");
  });
});

describe("single-use capability entitlement consumption", () => {
  it("concurrent identical requests consume one unit and replay it after no units remain", async () => {
    const account = await owner(); const { grant } = await entitlement(account.id); const api = singleUse();
    const results = await Promise.all([api.consume(account.id, "ticket", { idempotencyKey: "same-ticket" }), api.consume(account.id, "ticket", { idempotencyKey: "same-ticket" })]);
    expect(results[0]).toEqual({ capabilityKey: "ticket", entitlementId: grant.id, consumption: "entitlement" });
    expect(results[1]).toEqual(results[0]);
    expect(await api.consume(account.id, "ticket", { idempotencyKey: "same-ticket" })).toEqual(results[0]);
    expect(await database.db.select().from(meteredOperations).where(eq(meteredOperations.userId, account.id))).toHaveLength(1);
    await expect(api.consume(account.id, "other", { idempotencyKey: "same-ticket" })).rejects.toThrow("another capability");
  });
  it("different request keys cannot spend the same unit twice", async () => {
    const account = await owner(); await entitlement(account.id); const api = singleUse();
    const results = await Promise.allSettled([api.consume(account.id, "ticket", { idempotencyKey: "one" }), api.consume(account.id, "ticket", { idempotencyKey: "two" })]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
  });
  it("blocks another account and pending refund consumption until the refund fails", async () => {
    const account = await owner(); const stranger = await owner(); const { order, grant } = await entitlement(account.id); const api = singleUse();
    await expect(api.consume(stranger.id, "ticket", { idempotencyKey: "stranger" })).rejects.toThrow("No available entitlement");
    await database.db.update(transactionOrders).set({ status: "refund_pending" }).where(eq(transactionOrders.id, order.id));
    await expect(api.consume(account.id, "ticket", { idempotencyKey: "pending" })).rejects.toThrow("No available entitlement");
    expect((await database.db.query.transactionEntitlements.findFirst({ where: eq(transactionEntitlements.id, grant.id) }))?.status).toBe("available");
    await database.db.update(transactionOrders).set({ status: "paid" }).where(eq(transactionOrders.id, order.id));
    expect(await api.consume(account.id, "ticket", { idempotencyKey: "pending" })).toMatchObject({ entitlementId: grant.id });
  });
  it("blocks new consumption when account closure has begun", async () => {
    const account = await owner(); await entitlement(account.id);
    await database.db.insert(accountClosures).values({ userId: account.id, status: "closing", billingArchive: {} });
    await expect(singleUse().consume(account.id, "ticket", { idempotencyKey: "closing" })).rejects.toThrow("Account closure");
  });
});

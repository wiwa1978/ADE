import "../support/mock-billing-catalog";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { accountClosures, creditTransactions, meteredOperations, subscriptionPayments, user, userCredits } from "@platform/platform-db";
import { createAccountClosureService } from "../../src/modules/billing/account-closure";
import { createMeteredOperationService } from "../../src/modules/billing/metered-operations";
import { createCapabilityService } from "../../src/modules/billing/capability-service";
import { createSubscriptionService } from "../../src/modules/billing/subscription-service";
import { createCheckoutIntentsService } from "../../src/modules/billing/checkout-intents";
import { createDodoPaymentProvider } from "../../src/modules/payments/providers/dodo";
import { createFixtureUser, fixtureToken, openTestDatabase } from "../support/database";

vi.mock("../../src/observability/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), audit: vi.fn() } }));

let database: ReturnType<typeof openTestDatabase>;
const users = new Set<string>();
beforeAll(() => { database = openTestDatabase(); });
afterEach(async () => { for (const id of users) { await database.db.delete(user).where(eq(user.id, id)); await database.db.delete(accountClosures).where(eq(accountClosures.userId, id)); } users.clear(); });
afterAll(async () => { await database.sql.end(); });
async function owner() { const account = await createFixtureUser(database.db, "platform-lifecycle"); users.add(account.id); return account; }

function metering() {
  const capabilities = createCapabilityService({ db: database.db, definitions: [{ key: "notes.generate", defaultAccess: "denied", grants: { plans: ["included"] }, consumption: "credits", creditCost: 1 }], consumeCredits: vi.fn(), getCreditBalance: async (id, executor = database.db) => {
    const [credits] = await executor.select().from(userCredits).where(eq(userCredits.userId, id)); return { balance: credits?.balance ?? "0" };
  } });
  return createMeteredOperationService({ db: database.db, capabilities });
}

describe("atomic product operation contract", () => {
  it("one credit funds one of two concurrent writes; a replay works at zero balance", async () => {
    const account = await owner();
    await database.db.insert(userCredits).values({ userId: account.id, balance: "1.00" });
    const service = metering();
    const work = vi.fn(async (tx) => { await tx.update(user).set({ name: "Changed by paid work" }).where(eq(user.id, account.id)); return { done: true }; });
    const inputs = ["one", "two"].map(key => ({ userId: account.id, key, capability: "notes.generate", request: { text: "hello" } }));
    const results = await Promise.allSettled(inputs.map(input => service.execute(input, work)));
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(work).toHaveBeenCalledTimes(1);
    const winner = inputs[results.findIndex(result => result.status === "fulfilled")]!;
    expect(await service.execute(winner, work)).toEqual({ result: { done: true }, replayed: true });
    expect(work).toHaveBeenCalledTimes(1);
    await expect(service.execute({ ...winner, request: { text: "different" } }, work)).rejects.toThrow("different operation");
    const ledger = await database.db.select().from(creditTransactions).where(eq(creditTransactions.userId, account.id));
    expect(ledger).toHaveLength(1); expect(ledger[0]?.balanceAfter).toBe("0.00");
  });
  it("rolls back product writes, debit and operation record when work fails", async () => {
    const account = await owner(); await database.db.insert(userCredits).values({ userId: account.id, balance: "1" });
    const work = async (tx: Parameters<Parameters<ReturnType<typeof metering>["execute"]>[1]>[0]) => { await tx.update(user).set({ name: "Must roll back" }).where(eq(user.id, account.id)); throw new Error("work failed"); };
    await expect(metering().execute({ userId: account.id, key: "rollback", capability: "notes.generate", request: {} }, work)).rejects.toThrow("work failed");
    const [credits] = await database.db.select().from(userCredits).where(eq(userCredits.userId, account.id)); expect(credits?.balance).toBe("1.00");
    const [stored] = await database.db.select().from(user).where(eq(user.id, account.id)); expect(stored?.name).toBe(account.name);
    expect(await database.db.select().from(meteredOperations).where(eq(meteredOperations.userId, account.id))).toHaveLength(0);
  });
  it("does not debit an included plan", async () => {
    const account = await owner();
    await createSubscriptionService({ db: database.db }).upsertUserSubscription({ userId: account.id, planKey: "included", providerSubscriptionId: fixtureToken("sub"), dodoSubscriptionId: fixtureToken("sub"), providerEventAt: new Date(), status: "active" });
    expect(await metering().execute({ userId: account.id, key: "included", capability: "notes.generate", request: {} }, async () => ({ included: true }))).toMatchObject({ result: { included: true } });
    expect(await database.db.select().from(creditTransactions).where(eq(creditTransactions.userId, account.id))).toHaveLength(0);
  });
});

describe("account closure billing fence", () => {
  async function fixture() {
    const account = await owner(); const id = fixtureToken("subscription");
    const subscriptions = createSubscriptionService({ db: database.db });
    await subscriptions.upsertUserSubscription({ userId: account.id, planKey: "ProMonthly", providerCustomerId: "cus_owner", providerSubscriptionId: id, dodoSubscriptionId: id, providerEventAt: new Date(), status: "active" });
    const paymentId = fixtureToken("invoice");
    await subscriptions.recordSubscriptionPayment({ userId: account.id, planKey: "ProMonthly", paymentId, paymentStatus: "completed", pricing: { priceExclVat: 799, priceInclVat: 967, vatAmount: 168, currency: "EUR" } });
    let status = "active";
    const getSubscription = vi.fn(async () => ({ subscriptionId: id, status, customer: { id: "cus_owner", name: null, email: null }, provider: "dodo" as const, productId: null, productName: null, amount: null, createdAt: null, nextBillingDate: null, previousBillingDate: null, canceledAt: null, cancelAtNextBillingDate: null, discountId: null, discountCyclesRemaining: null }));
    const cancelSubscription = vi.fn(async () => { status = "cancelled"; return getSubscription(); });
    const provider = { ...createDodoPaymentProvider({ environment: "test_mode", appUrl: "https://test.invalid" }), getSubscription, cancelSubscription };
    return { account, paymentId, getSubscription, cancelSubscription, service: createAccountClosureService({ db: database.db, provider }) };
  }
  it("cancels and verifies billing before erasure; financial identifiers survive cascades", async () => {
    const fixtureData = await fixture(); const { account, service, cancelSubscription, paymentId } = fixtureData;
    await service.prepare(account.id); expect(cancelSubscription).toHaveBeenCalledTimes(1);
    await expect(createCheckoutIntentsService({ db: database.db }).claim({ userId: account.id, idempotencyKey: "new", billingMode: "credits", productId: "pdt_new" })).rejects.toThrow("Account closure");
    // A signed receipt can arrive between the asynchronous cancellation hook and
    // deletion. The database archive must retain this final committed receipt too.
    const latePaymentId = fixtureToken("late-receipt");
    await createSubscriptionService({ db: database.db }).recordSubscriptionPayment({ userId: account.id, planKey: "ProMonthly", paymentId: latePaymentId, paymentStatus: "completed", pricing: { priceExclVat: 799, priceInclVat: 967, vatAmount: 168, currency: "EUR" } });
    await database.db.delete(user).where(eq(user.id, account.id)); await service.complete(account.id);
    const [archive] = await database.db.select().from(accountClosures).where(eq(accountClosures.userId, account.id));
    expect(archive?.status).toBe("closed"); expect(JSON.stringify(archive?.billingArchive)).toContain(paymentId); expect(JSON.stringify(archive)).not.toContain(account.email);
    expect(JSON.stringify(archive?.billingArchive)).toContain(latePaymentId);
    expect(await database.db.select().from(subscriptionPayments).where(eq(subscriptionPayments.userId, account.id))).toHaveLength(0);
  });
  it("fences new refund requests once account closure begins", async () => {
    const { account, service, paymentId } = await fixture();
    await service.prepare(account.id);
    const createRefund = vi.fn();
    const subscriptions = createSubscriptionService({ db: database.db, paymentProvider: { ...createDodoPaymentProvider({ environment: "test_mode", appUrl: "https://test.invalid" }), createRefund } });
    await expect(subscriptions.createSubscriptionRefund({ paymentId })).rejects.toThrow("Account closure");
    expect(createRefund).not.toHaveBeenCalled();
  });
  it("keeps the account and checkout fence when provider cancellation fails", async () => {
    const { account, service, cancelSubscription } = await fixture(); cancelSubscription.mockRejectedValueOnce(new Error("provider unavailable"));
    await expect(service.prepare(account.id)).rejects.toThrow("provider unavailable");
    expect(await database.db.query.user.findFirst({ where: eq(user.id, account.id) })).toBeTruthy();
    expect(await database.db.query.accountClosures.findFirst({ where: eq(accountClosures.userId, account.id) })).toMatchObject({ status: "closing" });
  });
});

describe("historical billing reconciliation", () => {
  it("reconciles a final dispute loss against a years-old invoice", async () => {
    const { createBillingReconciliationService } = await import("../../src/modules/billing/reconciliation");
    const account = await owner(); const paymentId = fixtureToken("old-dispute-invoice");
    const subscriptions = createSubscriptionService({ db: database.db });
    await subscriptions.recordSubscriptionPayment({ userId: account.id, planKey: "ProYearly", paymentId, paymentStatus: "completed", pricing: { priceExclVat: 7990, priceInclVat: 9668, vatAmount: 1678, currency: "EUR" } });
    await database.db.update(subscriptionPayments).set({ createdAt: new Date(Date.now() - 800 * 86_400_000) }).where(eq(subscriptionPayments.paymentId, paymentId));
    const provider = { ...createDodoPaymentProvider({ environment: "test_mode", appUrl: "https://test.invalid" }), finance: {
      listPayments: async () => ({ items: [] }), listSubscriptions: async () => ({ items: [] }),
      listDisputes: async () => ({ items: [{ provider: "dodo" as const, disputeId: "disp_old", paymentId, status: "dispute_lost", amount: { amount: 9668, currency: "EUR" }, createdAt: new Date().toISOString(), stage: "pre_arbitration" }] }),
    } };
    const result = await createBillingReconciliationService({ db: database.db, paymentProvider: provider, repair: { upsertUserSubscription: subscriptions.upsertUserSubscription, recordSubscriptionPaymentReversal: subscriptions.recordSubscriptionPaymentReversal, expireCheckoutIntent: createCheckoutIntentsService({ db: database.db }).markExpired } }).reconcileProviderBillingState();
    expect(result.repairs.succeeded).toBe(1);
    expect(await database.db.query.subscriptionPayments.findFirst({ where: eq(subscriptionPayments.paymentId, paymentId) })).toMatchObject({ paymentStatus: "refunded", refundStatus: "dispute_lost", paymentSnapshot: { reversal: { kind: "dispute", referenceId: "disp_old" } } });
  });

  it("repairs an annual contract's plan and period even when the subscription is older than the payment window", async () => {
    const { createBillingReconciliationService } = await import("../../src/modules/billing/reconciliation");
    const { subscriptionPlans } = await import("../../src/config/billing");
    const { userSubscriptions } = await import("@platform/platform-db");
    const account = await owner(); const id = fixtureToken("annual");
    const old = new Date(Date.now() - 400 * 86_400_000); const next = new Date(Date.now() + 365 * 86_400_000);
    const subscriptions = createSubscriptionService({ db: database.db });
    await subscriptions.upsertUserSubscription({ userId: account.id, planKey: "ProMonthly", providerSubscriptionId: id, dodoSubscriptionId: id, providerCustomerId: "cus_annual", status: "active", providerEventAt: old, currentPeriodEnd: old });
    await database.db.update(userSubscriptions).set({ createdAt: old }).where(eq(userSubscriptions.userId, account.id));
    const listSubscriptions = vi.fn(async () => ({ items: [{ provider: "dodo" as const, subscriptionId: id, customer: { id: "cus_annual", email: null, name: null }, status: "active", productId: subscriptionPlans.find(plan => plan.key === "ProYearly")!.providerProductIds.dodo!, productName: null, amount: null, createdAt: old.toISOString(), previousBillingDate: new Date().toISOString(), nextBillingDate: next.toISOString(), canceledAt: null, cancelAtNextBillingDate: true, discountId: null, discountCyclesRemaining: null }] }));
    const provider = { ...createDodoPaymentProvider({ environment: "test_mode", appUrl: "https://test.invalid" }), finance: { listPayments: async () => ({ items: [] }), listSubscriptions } };
    const service = createBillingReconciliationService({ db: database.db, paymentProvider: provider, repair: { upsertUserSubscription: subscriptions.upsertUserSubscription, recordSubscriptionPaymentReversal: subscriptions.recordSubscriptionPaymentReversal, expireCheckoutIntent: createCheckoutIntentsService({ db: database.db }).markExpired } });
    const result = await service.reconcileProviderBillingState();
    expect(listSubscriptions).toHaveBeenCalledWith(expect.not.objectContaining({ createdAtGte: expect.anything() }));
    expect(result.repairs.succeeded).toBe(1);
    const row = await database.db.query.userSubscriptions.findFirst({ where: eq(userSubscriptions.userId, account.id) });
    expect(row).toMatchObject({ planKey: "ProYearly", status: "active", cancelAtPeriodEnd: true }); expect(row?.currentPeriodEnd).toEqual(next);
  });
  it("finds today's refund of an invoice older than the payment inventory window", async () => {
    const { createBillingReconciliationService } = await import("../../src/modules/billing/reconciliation");
    const account = await owner(); const paymentId = fixtureToken("old-invoice");
    const subscriptions = createSubscriptionService({ db: database.db });
    await subscriptions.recordSubscriptionPayment({ userId: account.id, planKey: "ProYearly", paymentId, paymentStatus: "completed", pricing: { priceExclVat: 7990, priceInclVat: 9668, vatAmount: 1678, currency: "EUR" } });
    await database.db.update(subscriptionPayments).set({ createdAt: new Date(Date.now() - 400 * 86_400_000) }).where(eq(subscriptionPayments.paymentId, paymentId));
    const provider = { ...createDodoPaymentProvider({ environment: "test_mode", appUrl: "https://test.invalid" }), finance: { listPayments: async () => ({ items: [] }), listSubscriptions: async () => ({ items: [] }), listRefunds: async () => ({ items: [{ provider: "dodo" as const, refundId: "ref_old", paymentId, status: "succeeded", amount: { amount: 9668, currency: "EUR" }, createdAt: new Date().toISOString(), reason: null }] }) } };
    await createBillingReconciliationService({ db: database.db, paymentProvider: provider, repair: { upsertUserSubscription: subscriptions.upsertUserSubscription, recordSubscriptionPaymentReversal: subscriptions.recordSubscriptionPaymentReversal, recordRefundState: subscriptions.recordRefundState, expireCheckoutIntent: createCheckoutIntentsService({ db: database.db }).markExpired } }).reconcileProviderBillingState();
    expect(await database.db.query.subscriptionPayments.findFirst({ where: eq(subscriptionPayments.paymentId, paymentId) })).toMatchObject({ paymentStatus: "refunded" });
  });
});

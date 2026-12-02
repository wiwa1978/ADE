import "../support/mock-billing-catalog";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { accountClosures, subscriptionPayments, user } from "@platform/platform-db";
import { createSubscriptionService } from "../../src/modules/billing/subscription-service";
import { localRefundedAmount } from "../../src/modules/billing/subscription-finance-dashboard-service";
import { createBillingReconciliationService } from "../../src/modules/billing/reconciliation";
import { createDodoPaymentProvider } from "../../src/modules/payments/providers/dodo";
import { createFixtureUser, fixtureToken, openTestDatabase } from "../support/database";

vi.mock("../../src/observability/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), audit: vi.fn() } }));

let database: ReturnType<typeof openTestDatabase>;
const users = new Set<string>();
beforeAll(() => { database = openTestDatabase(); });
afterEach(async () => {
  for (const id of users) {
    await database.db.delete(user).where(eq(user.id, id));
    await database.db.delete(accountClosures).where(eq(accountClosures.userId, id));
  }
  users.clear();
});
afterAll(async () => { await database.sql.end(); });
async function fixture() {
  const owner = await createFixtureUser(database.db, "invoice-reversal"); users.add(owner.id);
  const service = createSubscriptionService({ db: database.db });
  const paymentId = fixtureToken("invoice");
  await service.recordSubscriptionPayment({ userId: owner.id, planKey: "ProMonthly", paymentId, paymentStatus: "completed", pricing: { priceExclVat: 1000, vatAmount: 210, priceInclVat: 1210, currency: "EUR" } });
  const read = () => database.db.query.subscriptionPayments.findFirst({ where: eq(subscriptionPayments.paymentId, paymentId) });
  const close = async () => {
    await database.db.insert(accountClosures).values({ userId: owner.id, status: "closed" });
    await database.db.delete(user).where(eq(user.id, owner.id));
  };
  return { owner, service, paymentId, read, close };
}

describe("subscription invoice reversal receipts", () => {
  it("reconciles a refund after deletion and reports no drift on the next run", async () => {
    const { owner, service, paymentId, close } = await fixture();
    await close();
    const provider = {
      ...createDodoPaymentProvider({ environment: "test_mode", appUrl: "https://test.invalid" }),
      finance: {
        listPayments: async () => ({ items: [] }), listSubscriptions: async () => ({ items: [] }),
        listRefunds: async () => ({ items: [{ provider: "dodo" as const, refundId: "recovered-after-deletion", paymentId, status: "succeeded", amount: { amount: 1210, currency: "EUR" }, createdAt: new Date().toISOString(), reason: null }] }),
      },
    };
    const reconciliation = createBillingReconciliationService({ db: database.db, paymentProvider: provider, repair: {
      upsertUserSubscription: service.upsertUserSubscription, recordSubscriptionPaymentReversal: service.recordSubscriptionPaymentReversal,
      recordRefundState: service.recordRefundState, expireCheckoutIntent: async () => undefined,
    } });
    expect((await reconciliation.reconcileProviderBillingState()).repairs).toMatchObject({ succeeded: 1, failed: 0 });
    expect((await reconciliation.reconcileProviderBillingState()).repairs.attempted).toBe(0);
    const archive = await database.db.query.accountClosures.findFirst({ where: eq(accountClosures.userId, owner.id) });
    expect(archive?.billingArchive).toMatchObject({ payments: [{ status: "refunded" }] });
  });
  it("preserves a partial reversal arriving before the payment success event", async () => {
    const { owner, service, paymentId, read } = await fixture();
    await database.db.update(subscriptionPayments).set({ paymentStatus: "pending" }).where(eq(subscriptionPayments.paymentId, paymentId));
    await service.recordRefundState({ paymentId, refundId: "early-refund", status: "succeeded", amount: 400, currency: "EUR" });
    await service.recordSubscriptionPayment({ userId: owner.id, planKey: "ProMonthly", paymentId, paymentStatus: "completed", pricing: { priceExclVat: 1000, vatAmount: 210, priceInclVat: 1210, currency: "EUR" } });
    expect(await read()).toMatchObject({ paymentStatus: "completed", refundStatus: "partially_refunded", paymentSnapshot: { financialReversals: [{ referenceId: "early-refund", amount: 400 }] } });
  });
  it("deduplicates concurrent partial refunds and records only returned money", async () => {
    const { service, paymentId, read } = await fixture();
    const refund = { paymentId, refundId: "partial-one", status: "succeeded", amount: 400, currency: "EUR" };
    await Promise.all([service.recordRefundState(refund), service.recordRefundState(refund)]);
    const first = await read();
    expect(first).toMatchObject({ paymentStatus: "completed", refundStatus: "partially_refunded" });
    expect(first?.paymentSnapshot).toMatchObject({ financialReversals: [{ referenceId: "partial-one", amount: 400 }] });
    expect(localRefundedAmount({ paymentStatus: "completed", priceInclVat: 1210, refundedAmount: 400 })).toBe(400);
    expect(localRefundedAmount({ paymentStatus: "completed", priceInclVat: 1210 })).toBe(0);
    await service.recordRefundState({ ...refund, refundId: "partial-two", amount: 810 });
    await service.recordRefundState({ ...refund, status: "failed" });
    expect(await read()).toMatchObject({ paymentStatus: "refunded", refundStatus: "refunded" });
    await expect(service.recordRefundState({ ...refund, amount: 401 })).rejects.toThrow("reused");
    await expect(service.recordRefundState({ ...refund, refundId: "excess", amount: 1 })).rejects.toThrow("exceed");
  });

  it("serializes two different partial refunds that would exceed the charge", async () => {
    const { service, paymentId } = await fixture();
    const results = await Promise.allSettled(["a", "b"].map(refundId => service.recordRefundState({ paymentId, refundId, status: "succeeded", amount: 800, currency: "EUR" })));
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected")).toHaveLength(1);
    await expect(service.recordRefundState({ paymentId, refundId: "wrong-currency", status: "succeeded", amount: 1, currency: "USD" })).rejects.toThrow("currency");
  });

  it("retains partial refund evidence on deletion and processes late reversals without recreating the user", async () => {
    const { owner, service, paymentId, close } = await fixture();
    await service.recordRefundState({ paymentId, refundId: "before-deletion", status: "succeeded", amount: 400, currency: "EUR" });
    await close();
    const late = { paymentId, refundId: "after-deletion", status: "succeeded", amount: 810, currency: "EUR" };
    await Promise.all([service.recordRefundState(late), service.recordRefundState(late)]);
    await service.recordRefundState({ ...late, status: "failed" });
    expect(await service.recordSubscriptionPaymentReversal({ paymentId, kind: "dispute", referenceId: "dispute-final" })).toBe("already_reversed");
    const archive = await database.db.query.accountClosures.findFirst({ where: eq(accountClosures.userId, owner.id) });
    expect(archive?.billingArchive).toMatchObject({ payments: [{ status: "refunded", financialReversals: [
      { referenceId: "before-deletion", amount: 400 }, { referenceId: "after-deletion", amount: 810 }, { referenceId: "dispute-final" },
    ] }] });
    expect(await database.db.query.user.findFirst({ where: eq(user.id, owner.id) })).toBeUndefined();
  });

  it("serializes account deletion with a final reversal", async () => {
    const { owner, service, paymentId } = await fixture();
    await database.db.insert(accountClosures).values({ userId: owner.id, status: "closed" });
    await Promise.all([
      database.db.delete(user).where(eq(user.id, owner.id)),
      service.recordSubscriptionPaymentReversal({ paymentId, kind: "refund", referenceId: "during-deletion" }),
    ]);
    const archive = await database.db.query.accountClosures.findFirst({ where: eq(accountClosures.userId, owner.id) });
    expect(archive?.billingArchive).toMatchObject({ payments: [{ status: "refunded", financialReversals: [{ referenceId: "during-deletion" }] }] });
  });

  it("rejects unknown invoices and deduplicates dispute delivery", async () => {
    const { service, paymentId } = await fixture();
    await expect(service.recordSubscriptionPaymentReversal({ paymentId: "never-recorded", kind: "refund" })).rejects.toThrow("no uniquely identified");
    const dispute = { paymentId, kind: "dispute" as const, referenceId: "dispute", reversalStatus: "lost" };
    expect(await service.recordSubscriptionPaymentReversal(dispute)).toBe("reversed");
    expect(await service.recordSubscriptionPaymentReversal(dispute)).toBe("already_reversed");
  });
});

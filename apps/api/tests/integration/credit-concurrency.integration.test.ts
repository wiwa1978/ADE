import "../support/mock-billing-catalog";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";

import {
  creditPurchases,
  creditTransactions,
  creditUsageEvents,
  user,
  userCredits,
} from "@platform/platform-db";
import type { CapabilityDefinition } from "@platform/module-contracts";

import { createBillingService } from "../../src/modules/billing/service";
import { createAccountClosureService } from "../../src/modules/billing/account-closure";
import type { BillingService } from "../../src/modules/billing/service";
import type { PaymentProvider } from "../../src/modules/payments/provider";
import { createFixtureUser, fixtureToken, openTestDatabase } from "../support/database";

const creditCapabilities: readonly CapabilityDefinition[] = [
  { key: "ai-query", defaultAccess: "allowed", consumption: "credits", creditCost: 5 },
];

const unusedPaymentProvider: PaymentProvider = {
  name: "dodo",
  capabilities: {
    checkout: true,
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
  },
  createCheckoutUrl: vi.fn(),
};

let database: ReturnType<typeof openTestDatabase>;
let billingService: BillingService;
const createNotification = vi.fn(async () => undefined);
const recordAuditEntry = vi.fn(async () => undefined);
const fixtureUserIds = new Set<string>();

async function fixtureUser(label: string, balance: string) {
  const record = await createFixtureUser(database.db, label);
  fixtureUserIds.add(record.id);
  await database.db.insert(userCredits).values({
    userId: record.id,
    balance,
    totalPurchased: balance,
    totalSpent: "0",
  });
  return record;
}

async function balanceOf(userId: string) {
  const row = await database.db.query.userCredits.findFirst({
    where: (table, operators) => operators.eq(table.userId, userId),
  });
  return Number(row?.balance ?? "0");
}

function rejectionMessages(results: PromiseSettledResult<unknown>[]) {
  return results
    .filter((result): result is PromiseRejectedResult => result.status === "rejected")
    .map((result) => (result.reason instanceof Error ? result.reason.message : String(result.reason)));
}

describe("credit concurrency PostgreSQL integration", () => {
  beforeAll(() => {
    database = openTestDatabase();
    billingService = createBillingService({
      db: database.db,
      paymentProvider: unusedPaymentProvider,
      capabilities: creditCapabilities,
      notifications: { createNotification },
      audit: { recordAuditEntry },
    });
  });

  afterEach(async () => {
    const ids = [...fixtureUserIds];
    fixtureUserIds.clear();
    if (ids.length === 0) return;

    // credit_usage_events restricts deletion of its ledger row, so unwind the graph explicitly.
    await database.db.delete(creditUsageEvents).where(inArray(creditUsageEvents.userId, ids));
    await database.db.delete(creditTransactions).where(inArray(creditTransactions.userId, ids));
    await database.db.delete(creditPurchases).where(inArray(creditPurchases.userId, ids));
    await database.db.delete(userCredits).where(inArray(userCredits.userId, ids));
    await database.db.delete(user).where(inArray(user.id, ids));
  });

  afterAll(async () => {
    await database.sql.end();
  });

  it("serializes refund admission and preserves balance until provider settlement", async () => {
    const owner = await fixtureUser("credit-refund-pending", "0");
    const paymentId = fixtureToken("pending-refund");
    await billingService.processCreditPurchase(owner.id, "advanced", paymentId, "completed");
    const createRefund = vi.fn(async () => ({ refundId: "credit-refund-pending", paymentId, status: "pending" }));
    const api = createBillingService({ db: database.db, paymentProvider: { ...unusedPaymentProvider, createRefund }, notifications: { createNotification }, audit: { recordAuditEntry } });
    const results = await Promise.allSettled([api.createCreditRefund({ paymentId }), api.createCreditRefund({ paymentId })]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(createRefund).toHaveBeenCalledTimes(1);
    expect(await balanceOf(owner.id)).toBe(10);
    await api.processCreditRefund(paymentId, "credit-refund-pending");
    await api.recordRefundState({ paymentId, refundId: "credit-refund-pending", status: "failed" });
    expect(await balanceOf(owner.id)).toBe(0);
    await expect(api.createCreditRefund({ paymentId })).rejects.toThrow();
  });

  it("fences a lost refund response and rejects stale failure after a confirmed retry", async () => {
    const owner = await fixtureUser("credit-refund-uncertain", "0");
    const paymentId = fixtureToken("uncertain-refund");
    await billingService.processCreditPurchase(owner.id, "advanced", paymentId, "completed");
    const attempts: string[] = [];
    const createRefund = vi.fn(async (input: { metadata?: Record<string, string> }) => { attempts.push(input.metadata!.refund_attempt_id!); throw new Error("Lost response"); });
    const api = createBillingService({ db: database.db, paymentProvider: { ...unusedPaymentProvider, createRefund }, notifications: { createNotification }, audit: { recordAuditEntry } });
    await expect(api.createCreditRefund({ paymentId })).rejects.toThrow("Lost response");
    await expect(api.createCreditRefund({ paymentId })).rejects.toThrow("already in progress");
    expect(createRefund).toHaveBeenCalledTimes(1);
    expect(await balanceOf(owner.id)).toBe(10);
    await api.recordRefundState({ paymentId, attemptId: attempts[0], refundId: "failed-attempt", status: "failed" });
    await expect(api.createCreditRefund({ paymentId })).rejects.toThrow("Lost response");
    expect(attempts[1]).not.toBe(attempts[0]);
    await expect(api.recordRefundState({ paymentId, attemptId: attempts[0], refundId: "failed-attempt", status: "failed" })).rejects.toThrow("ambiguous");
    const closure = createAccountClosureService({ db: database.db, provider: unusedPaymentProvider });
    await expect(closure.prepare(owner.id)).rejects.toThrow("refund is still being resolved");
    await expect(api.createCreditRefund({ paymentId })).rejects.toThrow("Account closure is in progress");
  });

  it("lets only one of two competing consumptions spend the last credits", async () => {
    const owner = await fixtureUser("credit-race-balance", "5");

    const results = await Promise.allSettled([
      billingService.consumeCredits(owner.id, { featureKey: "ai-query", idempotencyKey: fixtureToken("race-a") }),
      billingService.consumeCredits(owner.id, { featureKey: "ai-query", idempotencyKey: fixtureToken("race-b") }),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(rejectionMessages(results)).toEqual(["Insufficient credits"]);
    expect(await balanceOf(owner.id)).toBe(0);

    const usageEvents = await database.db
      .select({ id: creditUsageEvents.id })
      .from(creditUsageEvents)
      .where(eq(creditUsageEvents.userId, owner.id));
    expect(usageEvents).toHaveLength(1);

    const ledger = await database.db
      .select({ amount: creditTransactions.amount })
      .from(creditTransactions)
      .where(and(eq(creditTransactions.userId, owner.id), eq(creditTransactions.type, "usage")));
    expect(ledger).toEqual([{ amount: "-5.00" }]);
  });

  it("collapses competing consumptions that share an idempotency key onto one ledger row", async () => {
    const owner = await fixtureUser("credit-race-idempotency", "5");
    const idempotencyKey = fixtureToken("race-shared");

    const results = await Promise.all([
      billingService.consumeCredits(owner.id, { featureKey: "ai-query", idempotencyKey }),
      billingService.consumeCredits(owner.id, { featureKey: "ai-query", idempotencyKey }),
    ]);

    expect(results[0].transactionId).toBe(results[1].transactionId);
    expect(results[0].balanceAfter).toBe("0.00");
    expect(results[1].balanceAfter).toBe("0.00");
    expect(results.some((result) => result.alreadyProcessed)).toBe(true);
    expect(await balanceOf(owner.id)).toBe(0);

    const usageEvents = await database.db
      .select({ transactionId: creditUsageEvents.transactionId })
      .from(creditUsageEvents)
      .where(eq(creditUsageEvents.userId, owner.id));
    expect(usageEvents).toEqual([{ transactionId: results[0].transactionId }]);

    const ledger = await database.db
      .select({ id: creditTransactions.id })
      .from(creditTransactions)
      .where(and(eq(creditTransactions.userId, owner.id), eq(creditTransactions.type, "usage")));
    expect(ledger).toHaveLength(1);
  });

  it("grants credits exactly once for competing first-time purchase events", async () => {
    const owner = await fixtureUser("credit-race-purchase", "0");
    const paymentId = fixtureToken("race-payment");

    const results = await Promise.allSettled([
      billingService.processCreditPurchase(owner.id, "advanced", paymentId, "completed"),
      billingService.processCreditPurchase(owner.id, "advanced", paymentId, "completed"),
    ]);

    expect(results.filter((result) => result.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
    expect(await balanceOf(owner.id)).toBe(10);

    const grants = await database.db
      .select({ amount: creditTransactions.amount, referenceType: creditTransactions.referenceType })
      .from(creditTransactions)
      .where(and(eq(creditTransactions.userId, owner.id), eq(creditTransactions.type, "purchase")));
    expect(grants).toEqual([{ amount: "10.00", referenceType: "payment" }]);

    const purchases = await database.db
      .select({ id: creditPurchases.id })
      .from(creditPurchases)
      .where(eq(creditPurchases.paymentId, paymentId));
    expect(purchases).toHaveLength(1);
  });

  it("grants credits exactly once when competing events complete the same pending purchase", async () => {
    const owner = await fixtureUser("credit-race-pending", "0");
    const paymentId = fixtureToken("race-pending-payment");

    await billingService.processCreditPurchase(owner.id, "advanced", paymentId, "pending");

    const results = await Promise.allSettled([
      billingService.processCreditPurchase(owner.id, "advanced", paymentId, "completed"),
      billingService.processCreditPurchase(owner.id, "advanced", paymentId, "completed"),
    ]);

    expect(results.filter((result) => result.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
    expect(await balanceOf(owner.id)).toBe(10);

    const grants = await database.db
      .select({ id: creditTransactions.id })
      .from(creditTransactions)
      .where(and(eq(creditTransactions.userId, owner.id), eq(creditTransactions.type, "purchase")));
    expect(grants).toHaveLength(1);

    const stored = await database.db.query.creditPurchases.findFirst({
      where: (table, operators) => operators.eq(table.paymentId, paymentId),
    });
    expect(stored?.paymentStatus).toBe("completed");
    expect(stored?.creditsGrantedAt).toBeInstanceOf(Date);
  });

  it("reverses a granted purchase once across a refund and a following dispute", async () => {
    const owner = await fixtureUser("credit-race-reversal", "0");
    const paymentId = fixtureToken("race-reversal-payment");

    await billingService.processCreditPurchase(owner.id, "advanced", paymentId, "completed");
    expect(await balanceOf(owner.id)).toBe(10);

    await billingService.processCreditRefund(paymentId, fixtureToken("refund"));
    await billingService.processCreditDisputeLoss(paymentId, fixtureToken("dispute"), "dispute_lost");

    expect(await balanceOf(owner.id)).toBe(0);

    const reversals = await database.db
      .select({ amount: creditTransactions.amount })
      .from(creditTransactions)
      .where(and(eq(creditTransactions.userId, owner.id), eq(creditTransactions.referenceId, paymentId)));
    expect(reversals.filter((row) => row.amount.startsWith("-"))).toEqual([{ amount: "-10.00" }]);

    const credits = await database.db.query.userCredits.findFirst({
      where: (table, operators) => operators.eq(table.userId, owner.id),
    });
    expect(Number(credits?.totalPurchased)).toBe(0);
  });

  it("keeps concurrent reversals of the same payment down to a single clawback", async () => {
    const owner = await fixtureUser("credit-race-double-reversal", "0");
    const paymentId = fixtureToken("race-double-reversal-payment");

    await billingService.processCreditPurchase(owner.id, "advanced", paymentId, "completed");

    const results = await Promise.allSettled([
      billingService.processCreditRefund(paymentId, fixtureToken("refund")),
      billingService.processCreditDisputeLoss(paymentId, fixtureToken("dispute"), "dispute_lost"),
    ]);

    expect(results.filter((result) => result.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
    expect(await balanceOf(owner.id)).toBe(0);

    const reversals = await database.db
      .select({ amount: creditTransactions.amount })
      .from(creditTransactions)
      .where(and(eq(creditTransactions.userId, owner.id), eq(creditTransactions.referenceId, paymentId)));
    expect(reversals.filter((row) => row.amount.startsWith("-"))).toHaveLength(1);
  });
});

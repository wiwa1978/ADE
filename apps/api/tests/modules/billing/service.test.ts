import "../../support/mock-billing-catalog";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQLWrapper } from "drizzle-orm";

import {
  creditPurchases,
  creditTransactions,
  creditUsageEvents,
  user,
  userCredits,
} from "@platform/platform-db";

import { applyCreditDelta, createBillingService, isCustomerVisibleCreditPaymentStatus } from "../../../src/modules/billing/service";
import type {
  PaymentProvider,
  PaymentProviderCapabilities,
  PaymentProviderFinanceCapabilities,
} from "../../../src/modules/payments/provider";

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

const invoiceCapabilities: PaymentProviderCapabilities = {
  checkout: true,
  customerPortal: false,
  invoices: true,
  refunds: false,
  discounts: false,
  finance: noFinanceCapabilities,
};

/** Provider stub for tests that never reach the payment provider. */
const unusedPaymentProvider: PaymentProvider = {
  name: "dodo",
  capabilities: {
    checkout: true,
    customerPortal: false,
    invoices: false,
    refunds: false,
    discounts: false,
    finance: noFinanceCapabilities,
  },
  createCheckoutUrl: vi.fn(),
};

const creditCapabilities = [
  { key: "ai-query", defaultAccess: "allowed", consumption: "credits", creditCost: 5 },
  { key: "expensive-query", defaultAccess: "allowed", consumption: "credits", creditCost: 10 },
] as const;

type RecordedUpdate = { table: unknown; set: unknown; where: SQLWrapper };
type RecordedInsert = { table: unknown; values: unknown };
type BillingDeps = Parameters<typeof createBillingService>[0];

/** Partial Drizzle client stub: each test supplies only the members its code path touches. */
function stubDb(members: Record<string, unknown>) {
  return members as unknown as BillingDeps["db"];
}

/** Reads one field off a recorded Drizzle payload without asserting a shape over the whole object. */
function field(payload: unknown, key: string): unknown {
  if (!payload || typeof payload !== "object" || !(key in payload)) return undefined;
  return Reflect.get(payload, key);
}

/** Audit sink stub; the billing service only records clawback shortfalls through it. */
function auditStub() {
  return { recordAuditEntry: vi.fn().mockResolvedValue(undefined) };
}

function updateMock(updates: RecordedUpdate[], rows: (table: unknown) => unknown[]) {
  return vi.fn().mockImplementation((table: unknown) => ({
    set: vi.fn((set: unknown) => ({
      where: vi.fn((where: SQLWrapper) => {
        updates.push({ table, set, where });
        return { returning: vi.fn().mockResolvedValue(rows(table)) };
      }),
    })),
  }));
}

function insertMock(inserts: RecordedInsert[], rows: (table: unknown) => unknown[]) {
  return vi.fn().mockImplementation((table: unknown) => ({
    values: vi.fn((values: unknown) => {
      inserts.push({ table, values });
      return {
        returning: vi.fn().mockResolvedValue(rows(table)),
        onConflictDoNothing: vi.fn().mockReturnValue({
          returning: vi.fn().mockResolvedValue(rows(table)),
        }),
      };
    }),
  }));
}

function renderSql(fragment: unknown) {
  // Drizzle hands the update mock a predicate builder; tests assert on its rendered form.
  const wrapper = fragment as SQLWrapper;
  return new PgDialect().sqlToQuery(wrapper.getSQL());
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("createBillingService", () => {
  // Verifies credit rows are lazily initialized for users without a prior balance record.
  it("initializes user credits when missing", async () => {
    const findFirst = vi.fn().mockResolvedValueOnce(null);
    const insertValues = vi.fn().mockReturnValue({
      onConflictDoNothing: vi.fn().mockReturnValue({
        returning: vi.fn().mockResolvedValue([{ userId: "u1", balance: "0", totalPurchased: "0", totalSpent: "0" }]),
      }),
    });

    const service = createBillingService({
      db: stubDb({
        query: { userCredits: { findFirst } },
        insert: vi.fn().mockImplementation((table: unknown) => {
          if (table !== userCredits) {
            throw new Error("unexpected table insert");
          }
          return { values: insertValues };
        }),
      }),
      paymentProvider: unusedPaymentProvider,
      notifications: { createNotification: vi.fn() },
      audit: auditStub(),
    });

    const result = await service.getCreditBalance("u1");

    expect(findFirst).toHaveBeenCalledOnce();
    expect(insertValues).toHaveBeenCalledWith({
      userId: "u1",
      balance: "0",
      totalPurchased: "0",
      totalSpent: "0",
    });
    expect(result).toMatchObject({ userId: "u1", balance: "0" });
  });

  // Verifies concurrent initializers do not fail when another request wins the unique-key race.
  it("returns the existing credits row when insert conflicts", async () => {
    const findFirst = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ userId: "u1", balance: "0", totalPurchased: "0", totalSpent: "0" });

    const onConflictDoNothing = vi.fn().mockReturnValue({
      returning: vi.fn().mockResolvedValue([]),
    });

    const insertValues = vi.fn().mockReturnValue({
      onConflictDoNothing,
    });

    const service = createBillingService({
      db: stubDb({
        query: { userCredits: { findFirst } },
        insert: vi.fn().mockImplementation((table: unknown) => {
          if (table !== userCredits) {
            throw new Error("unexpected table insert");
          }
          return { values: insertValues };
        }),
      }),
      paymentProvider: unusedPaymentProvider,
      notifications: { createNotification: vi.fn() },
      audit: auditStub(),
    });

    const result = await service.getCreditBalance("u1");

    expect(onConflictDoNothing).toHaveBeenCalledWith({ target: userCredits.userId });
    expect(findFirst).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ userId: "u1", balance: "0" });
  });

  // Verifies successful purchases atomically update purchases, balances, ledger entries, and notifications.
  it("processes completed purchase and writes ledger + notification", async () => {
    const notifications = { createNotification: vi.fn().mockResolvedValue(undefined) };
    const inserts: RecordedInsert[] = [];
    const updates: RecordedUpdate[] = [];

    const tx = {
      query: {
        creditPurchases: {
          findFirst: vi.fn().mockResolvedValueOnce(null),
        },
        userCredits: {
          findFirst: vi.fn().mockResolvedValue({ userId: "u1", balance: "200", totalPurchased: "100", totalSpent: "0" }),
        },
      },
      insert: insertMock(inserts, (table) => {
        if (table === creditPurchases) {
          return [{ id: "purchase-1", userId: "u1", packageKey: "advanced", paymentStatus: "completed" }];
        }
        return [{ id: "tx-purchase-1" }];
      }),
      update: updateMock(updates, () => [{ balanceAfter: "210" }]),
    };

    const service = createBillingService({
      db: stubDb({ transaction: vi.fn(async (cb: (trx: unknown) => unknown) => cb(tx)) }),
      paymentProvider: unusedPaymentProvider,
      notifications,
      audit: auditStub(),
    });

    const purchase = await service.processCreditPurchase("u1", "advanced", "pay_1", "completed");

    expect(purchase).toMatchObject({ id: "purchase-1", paymentStatus: "completed" });
    expect(inserts[0]?.values).toMatchObject({ paymentStatus: "completed" });
    expect(field(inserts[0]?.values, "creditsGrantedAt")).toBeInstanceOf(Date);
    expect(inserts[0]?.values).toMatchObject({
      paymentSnapshot: {
        provider: "dodo",
        packageKey: "advanced",
        priceExclVat: 1000,
        priceInclVat: 1000,
        vatAmount: 0,
        currency: "EUR",
      },
    });
    expect(updates).toHaveLength(1);
    expect(updates[0]?.table).toBe(userCredits);
    expect(notifications.createNotification).toHaveBeenCalledOnce();

    const transactionInserts = inserts.filter((entry) => entry.table === creditTransactions);
    expect(transactionInserts).toHaveLength(1);
    expect(transactionInserts[0]?.values).toMatchObject({
      type: "purchase",
      userId: "u1",
      amount: "10.00",
      referenceType: "payment",
      referenceId: "pay_1",
    });
  });

  // Verifies the persisted ledger balance mirrors the value the UPDATE returned, not a stale pre-read.
  it("derives the grant ledger balance from the returned balance", async () => {
    const inserts: RecordedInsert[] = [];
    const updates: RecordedUpdate[] = [];

    const tx = {
      query: {
        creditPurchases: { findFirst: vi.fn().mockResolvedValueOnce(null) },
        userCredits: {
          // Stale snapshot: a concurrent delta landed between this read and the UPDATE.
          findFirst: vi.fn().mockResolvedValue({ userId: "u1", balance: "0", totalPurchased: "0", totalSpent: "0" }),
        },
      },
      insert: insertMock(inserts, (table) => (
        table === creditPurchases ? [{ id: "purchase-stale", paymentStatus: "completed" }] : [{ id: "tx-stale" }]
      )),
      update: updateMock(updates, () => [{ balanceAfter: "310" }]),
    };

    const service = createBillingService({
      db: stubDb({ transaction: vi.fn(async (cb: (trx: unknown) => unknown) => cb(tx)) }),
      paymentProvider: unusedPaymentProvider,
      notifications: { createNotification: vi.fn().mockResolvedValue(undefined) },
      audit: auditStub(),
    });

    await service.processCreditPurchase("u1", "advanced", "pay_stale", "completed");

    const ledgerRow = inserts.find((entry) => entry.table === creditTransactions);
    expect(ledgerRow?.values).toMatchObject({ amount: "10.00", balanceAfter: "310.00" });
  });

  it("caps discretionary grants at the configured maximum", async () => {
    const updates: RecordedUpdate[] = [];
    const tx = { query: { userCredits: { findFirst: vi.fn().mockResolvedValue({ userId: "u1", balance: "9999" }) } }, update: updateMock(updates, () => []) };
    await expect(applyCreditDelta(tx as never, { userId: "u1", amount: 10, type: "admin_adjustment", description: "Discretionary grant" })).rejects.toThrow("Cannot exceed maximum credits limit of 10000");
    expect(renderSql(updates[0]!.where).params).toContain(10000);
  });

  // Verifies pending purchases do not mutate balances or produce side effects.
  it("does not mutate credits for pending purchases", async () => {
    const inserts: RecordedInsert[] = [];
    const tx = {
      query: {
        creditPurchases: { findFirst: vi.fn().mockResolvedValueOnce(null) },
        userCredits: { findFirst: vi.fn() },
      },
      insert: insertMock(inserts, () => [{ id: "purchase-pending", paymentStatus: "pending" }]),
      update: vi.fn(),
    };

    const notifications = { createNotification: vi.fn() };

    const service = createBillingService({
      db: stubDb({ transaction: vi.fn(async (cb: (trx: unknown) => unknown) => cb(tx)) }),
      paymentProvider: unusedPaymentProvider,
      notifications,
      audit: auditStub(),
    });

    const purchase = await service.processCreditPurchase("u1", "advanced", "pay_2", "pending");

    expect(purchase).toMatchObject({ id: "purchase-pending", paymentStatus: "pending" });
    expect(inserts[0]?.values).toMatchObject({ creditsGrantedAt: null });
    expect(tx.update).not.toHaveBeenCalled();
    expect(tx.query.userCredits.findFirst).not.toHaveBeenCalled();
    expect(notifications.createNotification).not.toHaveBeenCalled();
  });

  // Verifies provider/customer/pricing snapshots are stored for accounting and support.
  it("stores payment snapshots from provider data", async () => {
    const inserts: RecordedInsert[] = [];
    const tx = {
      query: {
        creditPurchases: { findFirst: vi.fn().mockResolvedValueOnce(null) },
        userCredits: { findFirst: vi.fn() },
      },
      insert: insertMock(inserts, () => [{ id: "purchase-snapshot", paymentStatus: "pending" }]),
      update: vi.fn(),
    };

    const service = createBillingService({
      db: stubDb({ transaction: vi.fn(async (cb: (trx: unknown) => unknown) => cb(tx)) }),
      paymentProvider: unusedPaymentProvider,
      notifications: { createNotification: vi.fn() },
      audit: auditStub(),
    });

    await service.processCreditPurchase(
      "u1",
      "advanced",
      "pay_snapshot",
      "pending",
      "cus_snapshot",
      {
        priceExclVat: 4000,
        priceInclVat: 5000,
        vatAmount: 1000,
        currency: "EUR",
      },
      {
        provider: "dodo",
        customerId: "cus_snapshot",
      },
    );

    expect(inserts[0]?.values).toMatchObject({
      paymentSnapshot: {
        provider: "dodo",
        customerId: "cus_snapshot",
        packageKey: "advanced",
        priceExclVat: 4000,
        priceInclVat: 5000,
        vatAmount: 1000,
        currency: "EUR",
      },
    });
  });

  // Verifies repeated payment events with the same paymentId are safely deduplicated.
  it("is idempotent for same paymentId and does not double-credit", async () => {
    const alreadyGrantedAt = new Date("2026-01-01T00:00:00Z");
    const tx = {
      query: {
        creditPurchases: {
          findFirst: vi.fn().mockResolvedValueOnce({
            id: "existing-purchase", credits: 10, bonusCredits: 0,
            userId: "u1",
            paymentId: "pay_dup",
            paymentStatus: "completed",
            creditsGrantedAt: alreadyGrantedAt,
          }),
        },
        userCredits: { findFirst: vi.fn() },
      },
      insert: vi.fn(),
      update: vi.fn(),
    };

    const notifications = { createNotification: vi.fn() };
    const service = createBillingService({
      db: stubDb({ transaction: vi.fn(async (cb: (trx: unknown) => unknown) => cb(tx)) }),
      paymentProvider: unusedPaymentProvider,
      notifications,
      audit: auditStub(),
    });

    const result = await service.processCreditPurchase("u1", "advanced", "pay_dup", "completed");

    expect(result).toMatchObject({ id: "existing-purchase", credits: 10, bonusCredits: 0, paymentId: "pay_dup", creditsGrantedAt: alreadyGrantedAt });
    expect(tx.insert).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
    expect(tx.query.userCredits.findFirst).not.toHaveBeenCalled();
    expect(notifications.createNotification).not.toHaveBeenCalled();
  });

  // Verifies later failed events cannot downgrade a purchase that already granted credits.
  it("does not mark credited completed purchases as failed", async () => {
    const alreadyGrantedAt = new Date("2026-01-01T00:00:00Z");
    const existingPurchase = {
      id: "existing-completed", credits: 10, bonusCredits: 0,
      userId: "u1",
      paymentId: "pay_completed",
      paymentStatus: "completed",
      creditsGrantedAt: alreadyGrantedAt,
    };
    const tx = {
      query: {
        creditPurchases: { findFirst: vi.fn().mockResolvedValueOnce(existingPurchase) },
        userCredits: { findFirst: vi.fn() },
      },
      insert: vi.fn(),
      update: vi.fn(),
    };

    const notifications = { createNotification: vi.fn() };
    const service = createBillingService({
      db: stubDb({ transaction: vi.fn(async (cb: (trx: unknown) => unknown) => cb(tx)) }),
      paymentProvider: unusedPaymentProvider,
      notifications,
      audit: auditStub(),
    });

    const result = await service.processCreditPurchase("u1", "advanced", "pay_completed", "failed");

    expect(result).toBe(existingPurchase);
    expect(tx.insert).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
    expect(tx.query.userCredits.findFirst).not.toHaveBeenCalled();
    expect(notifications.createNotification).not.toHaveBeenCalled();
  });

  // Verifies a pending purchase receives credits on its first completed transition only, and that the
  // transition is claimed by a conditional UPDATE rather than a read-then-write check.
  it("grants credits once when an existing pending purchase completes", async () => {
    const notifications = { createNotification: vi.fn().mockResolvedValue(undefined) };
    const inserts: RecordedInsert[] = [];
    const updates: RecordedUpdate[] = [];

    const tx = {
      query: {
        creditPurchases: {
          findFirst: vi.fn().mockResolvedValueOnce({
            id: "existing-pending", credits: 10, bonusCredits: 0,
            userId: "u1",
            paymentId: "pay_pending",
            paymentStatus: "pending",
            dodoCustomerId: null,
            creditsGrantedAt: null,
          }),
        },
        userCredits: {
          findFirst: vi.fn().mockResolvedValue({ userId: "u1", balance: "10", totalPurchased: "20", totalSpent: "0" }),
        },
      },
      insert: insertMock(inserts, () => [{ id: "tx-grant-1" }]),
      update: updateMock(updates, (table) => (
        table === creditPurchases ? [{ id: "existing-pending" }] : [{ balanceAfter: "120" }]
      )),
    };

    const service = createBillingService({
      db: stubDb({ transaction: vi.fn(async (cb: (trx: unknown) => unknown) => cb(tx)) }),
      paymentProvider: unusedPaymentProvider,
      notifications,
      audit: auditStub(),
    });

    const result = await service.processCreditPurchase("u1", "advanced", "pay_pending", "completed");

    expect(result).toMatchObject({ id: "existing-pending", credits: 10, bonusCredits: 0, paymentStatus: "completed" });
    expect(result.creditsGrantedAt).toBeInstanceOf(Date);
    expect(updates).toHaveLength(2);
    expect(updates[0]?.table).toBe(creditPurchases);
    expect(updates[0]?.set).toMatchObject({ paymentStatus: "completed" });
    expect(field(updates[0]?.set, "creditsGrantedAt")).toBeInstanceOf(Date);
    expect(renderSql(updates[0]?.where).sql).toContain('"credits_granted_at" is null');
    expect(updates[1]?.table).toBe(userCredits);

    const transactionInserts = inserts.filter((entry) => entry.table === creditTransactions);
    expect(transactionInserts).toHaveLength(1);
    expect(notifications.createNotification).toHaveBeenCalledOnce();
  });

  // Verifies the loser of a concurrent grant race neither credits the balance nor notifies twice.
  it("does not grant credits when a concurrent transaction already claimed the purchase", async () => {
    const notifications = { createNotification: vi.fn() };
    const inserts: RecordedInsert[] = [];
    const updates: RecordedUpdate[] = [];
    const settledPurchase = {
      id: "raced-purchase", credits: 10, bonusCredits: 0,
      userId: "u1",
      paymentId: "pay_race",
      paymentStatus: "completed",
      creditsGrantedAt: new Date("2026-02-01T00:00:00Z"),
    };

    const tx = {
      query: {
        creditPurchases: {
          findFirst: vi
            .fn()
            .mockResolvedValueOnce({
              id: "raced-purchase", credits: 10, bonusCredits: 0,
              userId: "u1",
              paymentId: "pay_race",
              paymentStatus: "pending",
              creditsGrantedAt: null,
            })
            .mockResolvedValueOnce(settledPurchase),
        },
        userCredits: { findFirst: vi.fn() },
      },
      insert: insertMock(inserts, () => []),
      update: updateMock(updates, () => []),
    };

    const service = createBillingService({
      db: stubDb({ transaction: vi.fn(async (cb: (trx: unknown) => unknown) => cb(tx)) }),
      paymentProvider: unusedPaymentProvider,
      notifications,
      audit: auditStub(),
    });

    const result = await service.processCreditPurchase("u1", "advanced", "pay_race", "completed");

    expect(result).toBe(settledPurchase);
    expect(updates).toHaveLength(1);
    expect(updates[0]?.table).toBe(creditPurchases);
    expect(inserts).toHaveLength(0);
    expect(tx.query.userCredits.findFirst).not.toHaveBeenCalled();
    expect(notifications.createNotification).not.toHaveBeenCalled();
  });

  // Verifies full refunds reverse granted credits once, decrement the lifetime purchased total, and
  // leave the clawback itself uncapped so the balance may go negative.
  it("reverses credits once for refunded completed purchases", async () => {
    const inserts: RecordedInsert[] = [];
    const updates: RecordedUpdate[] = [];
    const tx = {
      query: {
        creditPurchases: {
          findFirst: vi.fn().mockResolvedValueOnce({
            id: "purchase-refund",
            userId: "u1",
            packageKey: "advanced",
            paymentId: "pay_refund",
            paymentStatus: "completed",
            credits: 100,
            bonusCredits: 10,
            creditsGrantedAt: new Date("2026-01-01T00:00:00Z"),
          }),
        },
        userCredits: {
          findFirst: vi.fn().mockResolvedValue({ userId: "u1", balance: "150", totalPurchased: "100", totalSpent: "0" }),
        },
      },
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockResolvedValue([{ total: "0" }]),
        }),
      }),
      insert: insertMock(inserts, () => [{ id: "tx-refund-1" }]),
      update: updateMock(updates, (table) => (
        table === creditPurchases ? [{ id: "purchase-refund" }] : [{ balanceAfter: "40" }]
      )),
    };

    const service = createBillingService({
      db: stubDb({ transaction: vi.fn(async (cb: (trx: unknown) => unknown) => cb(tx)) }),
      paymentProvider: unusedPaymentProvider,
      notifications: { createNotification: vi.fn() },
      audit: auditStub(),
    });

    const result = await service.processCreditRefund("pay_refund", "rfnd_123");

    expect(result).toMatchObject({ id: "purchase-refund", paymentStatus: "refunded" });
    expect(updates).toHaveLength(2);
    expect(updates[0]?.table).toBe(creditPurchases);
    expect(updates[0]?.set).toMatchObject({ paymentStatus: "refunded" });
    expect(renderSql(updates[0]?.where).params).toContain("completed");
    expect(updates[1]?.table).toBe(userCredits);
    expect(field(updates[1]?.set, "totalPurchased")).toBeDefined();
    expect(renderSql(field(updates[1]?.set, "totalPurchased")).params).toContain(-100);
    expect(renderSql(updates[1]?.where).params).not.toContain(10000);
    expect(inserts).toHaveLength(1);
    expect(inserts[0]?.table).toBe(creditTransactions);
    expect(inserts[0]?.values).toMatchObject({
      userId: "u1",
      type: "refund",
      amount: "-110.00",
      referenceType: "payment",
      referenceId: "pay_refund",
      balanceAfter: "40.00",
      metadata: { refundId: "rfnd_123", creditsConsumedSinceGrant: "0.00" },
    });
  });

  // Verifies repeated refund events do not create duplicate reversal transactions.
  it("is idempotent for already refunded purchases", async () => {
    const existingPurchase = {
      id: "purchase-refunded",
      userId: "u1",
      packageKey: "advanced",
      paymentId: "pay_refunded",
      paymentStatus: "refunded",
      credits: 100,
      bonusCredits: 10,
      creditsGrantedAt: new Date("2026-01-01T00:00:00Z"),
    };
    const tx = {
      query: {
        creditPurchases: { findFirst: vi.fn().mockResolvedValueOnce(existingPurchase) },
        userCredits: { findFirst: vi.fn() },
      },
      select: vi.fn(),
      insert: vi.fn(),
      update: vi.fn(),
    };

    const service = createBillingService({
      db: stubDb({ transaction: vi.fn(async (cb: (trx: unknown) => unknown) => cb(tx)) }),
      paymentProvider: unusedPaymentProvider,
      notifications: { createNotification: vi.fn() },
      audit: auditStub(),
    });

    const result = await service.processCreditRefund("pay_refunded", "rfnd_123");

    expect(result).toBe(existingPurchase);
    expect(tx.insert).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
    expect(tx.query.userCredits.findFirst).not.toHaveBeenCalled();
  });

  // Verifies a dispute that follows a refund (and vice versa) does not claw the credits back twice:
  // the reversal is gated on the purchase still being in the `completed` source state.
  it.each([
    ["refunded", "dispute"],
    ["failed", "refund"],
  ] as const)("does not reverse credits again for an already %s purchase", async (paymentStatus, secondEvent) => {
    const reversedPurchase = {
      id: "purchase-double",
      userId: "u1",
      packageKey: "advanced",
      paymentId: "pay_double",
      paymentStatus,
      credits: 100,
      bonusCredits: 10,
      creditsGrantedAt: new Date("2026-01-01T00:00:00Z"),
    };
    const tx = {
      query: {
        creditPurchases: { findFirst: vi.fn().mockResolvedValueOnce(reversedPurchase) },
        userCredits: { findFirst: vi.fn() },
      },
      select: vi.fn(),
      insert: vi.fn(),
      update: vi.fn(),
    };

    const service = createBillingService({
      db: stubDb({ transaction: vi.fn(async (cb: (trx: unknown) => unknown) => cb(tx)) }),
      paymentProvider: unusedPaymentProvider,
      notifications: { createNotification: vi.fn() },
      audit: auditStub(),
    });

    const result = secondEvent === "dispute"
      ? await service.processCreditDisputeLoss("pay_double", "disp_1", "dispute_lost")
      : await service.processCreditRefund("pay_double", "rfnd_1");

    expect(result).toBe(reversedPurchase);
    expect(tx.update).not.toHaveBeenCalled();
    expect(tx.insert).not.toHaveBeenCalled();
    expect(tx.query.userCredits.findFirst).not.toHaveBeenCalled();
  });

  // Verifies the loser of a concurrent reversal race does not apply a second clawback.
  it("does not reverse credits when a concurrent reversal already claimed the purchase", async () => {
    const updates: RecordedUpdate[] = [];
    const settledPurchase = {
      id: "purchase-raced",
      userId: "u1",
      packageKey: "advanced",
      paymentId: "pay_reversal_race",
      paymentStatus: "refunded",
      credits: 100,
      bonusCredits: 10,
      creditsGrantedAt: new Date("2026-01-01T00:00:00Z"),
    };

    const tx = {
      query: {
        creditPurchases: {
          findFirst: vi
            .fn()
            .mockResolvedValueOnce({ ...settledPurchase, paymentStatus: "completed" })
            .mockResolvedValueOnce(settledPurchase),
        },
        userCredits: { findFirst: vi.fn() },
      },
      select: vi.fn(),
      insert: vi.fn(),
      update: updateMock(updates, () => []),
    };

    const service = createBillingService({
      db: stubDb({ transaction: vi.fn(async (cb: (trx: unknown) => unknown) => cb(tx)) }),
      paymentProvider: unusedPaymentProvider,
      notifications: { createNotification: vi.fn() },
      audit: auditStub(),
    });

    const result = await service.processCreditDisputeLoss("pay_reversal_race", "disp_race");

    expect(result).toBe(settledPurchase);
    expect(updates).toHaveLength(1);
    expect(updates[0]?.table).toBe(creditPurchases);
    expect(tx.insert).not.toHaveBeenCalled();
    expect(tx.query.userCredits.findFirst).not.toHaveBeenCalled();
  });

  // Verifies dispute losses reverse granted credits and mark the purchase failed.
  it("reverses credits once for lost disputes", async () => {
    const inserts: RecordedInsert[] = [];
    const updates: RecordedUpdate[] = [];
    const tx = {
      query: {
        creditPurchases: {
          findFirst: vi.fn().mockResolvedValueOnce({
            id: "purchase-dispute",
            userId: "u1",
            packageKey: "advanced",
            paymentId: "pay_dispute",
            paymentStatus: "completed",
            credits: 100,
            bonusCredits: 10,
            creditsGrantedAt: new Date("2026-01-01T00:00:00Z"),
          }),
        },
        userCredits: {
          findFirst: vi.fn().mockResolvedValue({ userId: "u1", balance: "150", totalPurchased: "100", totalSpent: "0" }),
        },
      },
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockResolvedValue([{ total: "0" }]),
        }),
      }),
      insert: insertMock(inserts, () => [{ id: "tx-dispute-1" }]),
      update: updateMock(updates, (table) => (
        table === creditPurchases ? [{ id: "purchase-dispute" }] : [{ balanceAfter: "40" }]
      )),
    };

    const service = createBillingService({
      db: stubDb({ transaction: vi.fn(async (cb: (trx: unknown) => unknown) => cb(tx)) }),
      paymentProvider: unusedPaymentProvider,
      notifications: { createNotification: vi.fn() },
      audit: auditStub(),
    });

    const result = await service.processCreditDisputeLoss("pay_dispute", "disp_123", "dispute_lost");

    expect(result).toMatchObject({ id: "purchase-dispute", paymentStatus: "failed" });
    expect(updates).toHaveLength(2);
    expect(updates[0]?.table).toBe(creditPurchases);
    expect(updates[0]?.set).toMatchObject({ paymentStatus: "failed" });
    expect(updates[1]?.table).toBe(userCredits);
    expect(inserts).toHaveLength(1);
    expect(inserts[0]?.table).toBe(creditTransactions);
    expect(inserts[0]?.values).toMatchObject({
      userId: "u1",
      type: "admin_adjustment",
      amount: "-110.00",
      description: "Dispute reversal: Advanced",
      referenceType: "payment",
      referenceId: "pay_dispute",
      balanceAfter: "40.00",
      metadata: { disputeId: "disp_123", disputeStatus: "dispute_lost" },
    });
  });

  // Verifies buy/consume/refund abuse is no longer silent: the clawback still lands, and the resulting
  // shortfall raises an audit entry plus an operator notification.
  it("audits and alerts operators when a clawback outruns the balance", async () => {
    const notifications = { createNotification: vi.fn().mockResolvedValue(undefined) };
    const audit = auditStub();
    const inserts: RecordedInsert[] = [];
    const updates: RecordedUpdate[] = [];

    const tx = {
      query: {
        creditPurchases: {
          findFirst: vi.fn().mockResolvedValueOnce({
            id: "purchase-abuse",
            userId: "u1",
            packageKey: "advanced",
            paymentId: "pay_abuse",
            paymentStatus: "completed",
            credits: 10,
            bonusCredits: 0,
            creditsGrantedAt: new Date("2026-01-01T00:00:00Z"),
          }),
        },
        userCredits: {
          findFirst: vi.fn().mockResolvedValue({ userId: "u1", balance: "0", totalPurchased: "10", totalSpent: "10" }),
        },
      },
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockResolvedValue([{ total: "10.00" }]),
        }),
      }),
      insert: insertMock(inserts, () => [{ id: "tx-abuse-1" }]),
      update: updateMock(updates, (table) => (
        table === creditPurchases ? [{ id: "purchase-abuse" }] : [{ balanceAfter: "-10" }]
      )),
    };

    const service = createBillingService({
      db: stubDb({
        transaction: vi.fn(async (cb: (trx: unknown) => unknown) => cb(tx)),
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue([{ id: "admin-1" }]),
            }),
          }),
        }),
      }),
      paymentProvider: unusedPaymentProvider,
      notifications,
      audit,
    });

    const result = await service.processCreditRefund("pay_abuse", "rfnd_abuse");

    expect(result).toMatchObject({ paymentStatus: "refunded" });
    expect(inserts[0]?.values).toMatchObject({ amount: "-10.00", balanceAfter: "-10.00" });
    expect(audit.recordAuditEntry).toHaveBeenCalledOnce();
    expect(audit.recordAuditEntry).toHaveBeenCalledWith(expect.objectContaining({
      action: "billing.credits.clawback_shortfall.refund",
      targetType: "credit_purchase",
      targetId: "pay_abuse",
      metadata: expect.objectContaining({
        userId: "u1",
        creditsReversed: 10,
        creditsConsumedSinceGrant: 10,
        balanceAfter: "-10.00",
      }),
    }));
    expect(notifications.createNotification).toHaveBeenCalledWith(expect.objectContaining({
      userId: "admin-1",
      type: "warning",
      category: "billing",
    }));
  });

  // Verifies a clean reversal (nothing consumed, balance stays solvent) raises no operator alert.
  it("does not alert operators when the reversal leaves a solvent balance", async () => {
    const notifications = { createNotification: vi.fn().mockResolvedValue(undefined) };
    const audit = auditStub();

    const tx = {
      query: {
        creditPurchases: {
          findFirst: vi.fn().mockResolvedValueOnce({
            id: "purchase-clean",
            userId: "u1",
            packageKey: "advanced",
            paymentId: "pay_clean",
            paymentStatus: "completed",
            credits: 10,
            bonusCredits: 0,
            creditsGrantedAt: new Date("2026-01-01T00:00:00Z"),
          }),
        },
        userCredits: {
          findFirst: vi.fn().mockResolvedValue({ userId: "u1", balance: "50", totalPurchased: "50", totalSpent: "0" }),
        },
      },
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockResolvedValue([{ total: "0" }]),
        }),
      }),
      insert: insertMock([], () => [{ id: "tx-clean-1" }]),
      update: updateMock([], (table) => (
        table === creditPurchases ? [{ id: "purchase-clean" }] : [{ balanceAfter: "40" }]
      )),
    };

    const service = createBillingService({
      db: stubDb({ transaction: vi.fn(async (cb: (trx: unknown) => unknown) => cb(tx)) }),
      paymentProvider: unusedPaymentProvider,
      notifications,
      audit,
    });

    await service.processCreditRefund("pay_clean", "rfnd_clean");

    expect(audit.recordAuditEntry).not.toHaveBeenCalled();
    expect(notifications.createNotification).not.toHaveBeenCalled();
  });

  // Verifies invalid package keys fail fast before any persistence call.
  it("throws for unknown package key", async () => {
    const service = createBillingService({
      db: stubDb({ transaction: vi.fn() }),
      paymentProvider: unusedPaymentProvider,
      notifications: { createNotification: vi.fn() },
      audit: auditStub(),
    });

    await expect(service.processCreditPurchase("u1", "invalid", "pay_3", "completed")).rejects.toThrow(
      "Credit package not found: invalid",
    );
  });

  // Verifies email lookup returns the first matching user identity.
  it("returns first matched user by email", async () => {
    const rows = [{ id: "u1" }];
    const service = createBillingService({
      db: stubDb({
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue(rows),
            }),
          }),
        }),
      }),
      paymentProvider: unusedPaymentProvider,
      notifications: { createNotification: vi.fn() },
      audit: auditStub(),
    });

    const result = await service.getUserByEmail("john@example.com");
    expect(result).toEqual({ id: "u1" });
  });

  // Verifies invoice download succeeds when ownership and payment state are valid.
  it("downloads invoice successfully", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({ invoice_pdf: "https://invoices.test/file.pdf" }),
      }),
    );

    const service = createBillingService({
      db: stubDb({
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue([
                {
                  id: "cp_1",
                  userId: "u1",
                  paymentStatus: "completed",
                },
              ]),
            }),
          }),
        }),
      }),
      paymentProvider: {
        name: "dodo",
        capabilities: invoiceCapabilities,
        createCheckoutUrl: vi.fn(),
        getInvoice: vi.fn(async () => ({ invoiceUrl: "https://invoices.test/file.pdf" })),
      },
      notifications: { createNotification: vi.fn() },
      audit: auditStub(),
    });

    const result = await service.downloadInvoice("u1", "pay_1");
    expect(result.success).toBe(true);
    expect(result.invoiceUrl).toBe("https://invoices.test/file.pdf");
    expect(result).not.toHaveProperty("invoiceData");
  });

  // Verifies provider failures are sanitized before surfacing to callers.
  it("sanitizes invoice provider failures", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        text: vi.fn().mockResolvedValue("provider exploded"),
      }),
    );

    const service = createBillingService({
      db: stubDb({
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue([
                {
                  id: "cp_1",
                  userId: "u1",
                  paymentStatus: "completed",
                },
              ]),
            }),
          }),
        }),
      }),
      paymentProvider: {
        name: "dodo",
        capabilities: invoiceCapabilities,
        createCheckoutUrl: vi.fn(),
        getInvoice: vi.fn(async () => {
          throw new Error("Invoice provider request failed");
        }),
      },
      notifications: { createNotification: vi.fn() },
      audit: auditStub(),
    });

    await expect(service.downloadInvoice("u1", "pay_1")).rejects.toThrow("Invoice provider request failed");
  });

  // Verifies provider timeout details are sanitized before surfacing to callers.
  it("sanitizes invoice provider timeouts", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new DOMException("The operation timed out", "TimeoutError")),
    );

    const service = createBillingService({
      db: stubDb({
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue([
                {
                  id: "cp_1",
                  userId: "u1",
                  paymentStatus: "completed",
                },
              ]),
            }),
          }),
        }),
      }),
      paymentProvider: {
        name: "dodo",
        capabilities: invoiceCapabilities,
        createCheckoutUrl: vi.fn(),
        getInvoice: vi.fn(async () => {
          throw new Error("Invoice provider request timed out");
        }),
      },
      notifications: { createNotification: vi.fn() },
      audit: auditStub(),
    });

    await expect(service.downloadInvoice("u1", "pay_1")).rejects.toThrow("Invoice provider request timed out");
  });

  // Verifies invoice download is blocked for non-owner users.
  it("rejects invoice download for wrong owner", async () => {
    const service = createBillingService({
      db: stubDb({
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue([]),
            }),
          }),
        }),
      }),
      paymentProvider: {
        name: "dodo",
        capabilities: invoiceCapabilities,
        createCheckoutUrl: vi.fn(),
        getInvoice: vi.fn(),
      },
      notifications: { createNotification: vi.fn() },
      audit: auditStub(),
    });

    await expect(service.downloadInvoice("u1", "pay_1")).rejects.toThrow("Invoice not found");
  });

  // Verifies credit history and purchase queries respect explicit limits.
  it("returns credit history and purchases with limit", async () => {
    const purchaseWhere = vi.fn().mockReturnValue({
      orderBy: vi.fn().mockReturnValue({
        limit: vi.fn().mockResolvedValue([{ id: "p1" }]),
      }),
    });
    const select = vi.fn()
      .mockReturnValueOnce({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            orderBy: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue([{ id: "t1" }]),
            }),
          }),
        }),
      })
      .mockReturnValueOnce({
        from: vi.fn().mockReturnValue({
          where: purchaseWhere,
        }),
      });

    const service = createBillingService({
      db: stubDb({ select }),
      paymentProvider: unusedPaymentProvider,
      notifications: { createNotification: vi.fn() },
      audit: auditStub(),
    });

    const [history, purchases] = await Promise.all([
      service.getCreditHistory("u1", 5),
      service.getCreditPurchases("u1", 5),
    ]);

    expect(history).toEqual([{ id: "t1" }]);
    expect(purchases).toEqual([{ id: "p1" }]);
    const purchaseQuery = renderSql(purchaseWhere.mock.calls[0]![0]);
    expect(purchaseQuery.sql).toContain("payment_status\" in");
    expect(purchaseQuery.params).toEqual(["u1", "completed", "refunded"]);
  });

  it.each([
    ["pending", false],
    ["completed", true],
    ["failed", false],
    ["refunded", true],
  ] as const)("defines credit payment status %s customer visibility", (status, expected) => {
    expect(isCustomerVisibleCreditPaymentStatus(status)).toBe(expected);
  });

  // Verifies credit history limits are clamped to a safe upper bound.
  it("clamps oversized history and purchase limits", async () => {
    const historyLimit = vi.fn().mockResolvedValue([]);
    const purchaseLimit = vi.fn().mockResolvedValue([]);

    const select = vi.fn()
      .mockReturnValueOnce({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            orderBy: vi.fn().mockReturnValue({
              limit: historyLimit,
            }),
          }),
        }),
      })
      .mockReturnValueOnce({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            orderBy: vi.fn().mockReturnValue({
              limit: purchaseLimit,
            }),
          }),
        }),
      });

    const service = createBillingService({
      db: stubDb({ select }),
      paymentProvider: unusedPaymentProvider,
      notifications: { createNotification: vi.fn() },
      audit: auditStub(),
    });

    await Promise.all([
      service.getCreditHistory("u1", 999),
      service.getCreditPurchases("u1", Number.NaN),
    ]);

    expect(historyLimit).toHaveBeenCalledWith(100);
    expect(purchaseLimit).toHaveBeenCalledWith(50);
  });

  // Verifies consumeCredits deducts credits and records a usage event atomically.
  it("consumeCredits deducts credits and inserts usage event", async () => {
    const inserts: RecordedInsert[] = [];
    const updates: RecordedUpdate[] = [];

    const tx = {
      execute: vi.fn().mockResolvedValue([]),
      query: {
        creditUsageEvents: {
          findFirst: vi.fn().mockResolvedValueOnce(null),
        },
        userCredits: {
          findFirst: vi.fn().mockResolvedValue({ userId: "u1", balance: "100", totalPurchased: "100", totalSpent: "10" }),
        },
      },
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([]),
          }),
        }),
      }),
      insert: insertMock(inserts, (table) => (
        table === creditTransactions ? [{ id: "tx-usage-1" }] : [{ id: "usage-1" }]
      )),
      update: updateMock(updates, () => [{ balanceAfter: "95" }]),
    };

    const service = createBillingService({
      db: stubDb({ transaction: vi.fn(async (cb: (trx: unknown) => unknown) => cb(tx)) }),
      paymentProvider: unusedPaymentProvider,
      capabilities: creditCapabilities,
      notifications: { createNotification: vi.fn() },
      audit: auditStub(),
    });

    const result = await service.consumeCredits("u1", {
      featureKey: "ai-query",
      idempotencyKey: "idem-key-12345678",
    });

    expect(result).toMatchObject({
      transactionId: "tx-usage-1",
      idempotencyKey: "idem-key-12345678",
      balanceBefore: "100.00",
      balanceAfter: "95.00",
      alreadyProcessed: false,
    });
    expect(updates).toHaveLength(1);
    expect(updates[0]?.table).toBe(userCredits);
    expect(field(updates[0]?.set, "balance")).toBeDefined();
    const txInsert = inserts.find((entry) => entry.table === creditTransactions);
    expect(txInsert?.values).toMatchObject({
      userId: "u1",
      type: "usage",
      amount: "-5.00",
      referenceType: "feature_usage",
      referenceId: "idem-key-12345678",
      balanceAfter: "95.00",
    });
    const usageInsert = inserts.find((entry) => entry.table === creditUsageEvents);
    expect(usageInsert?.values).toMatchObject({
      userId: "u1",
      featureKey: "ai-query",
      idempotencyKey: "idem-key-12345678",
      amount: "5.00",
      transactionId: "tx-usage-1",
    });
  });

  // Verifies consumeCredits is idempotent when the same idempotency key is repeated.
  it("consumeCredits returns cached result for duplicate idempotency key", async () => {
    const existingEvent = {
      transactionId: "tx-existing-1",
      idempotencyKey: "idem-key-12345678",
      featureKey: "ai-query",
      amount: "5.00",
    };

    const tx = {
      execute: vi.fn().mockResolvedValue([]),
      query: {
        creditUsageEvents: {
          findFirst: vi.fn().mockResolvedValueOnce(existingEvent),
        },
      },
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([{ balanceAfter: "95.00" }]),
          }),
        }),
      }),
      insert: vi.fn(),
      update: vi.fn(),
    };

    const service = createBillingService({
      db: stubDb({ transaction: vi.fn(async (cb: (trx: unknown) => unknown) => cb(tx)) }),
      paymentProvider: unusedPaymentProvider,
      capabilities: creditCapabilities,
      notifications: { createNotification: vi.fn() },
      audit: auditStub(),
    });

    const result = await service.consumeCredits("u1", {
      featureKey: "ai-query",
      idempotencyKey: "idem-key-12345678",
    });

    expect(result).toMatchObject({
      transactionId: "tx-existing-1",
      idempotencyKey: "idem-key-12345678",
      balanceBefore: "100.00",
      balanceAfter: "95.00",
      alreadyProcessed: true,
    });
    expect(tx.insert).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
  });

  // Verifies the loser of a concurrent same-key consumption resolves to the winner's result instead of
  // leaking a unique-violation driver error.
  it("consumeCredits resolves a concurrent duplicate to the winning usage event", async () => {
    const winningEvent = {
      transactionId: "tx-winner-1",
      idempotencyKey: "idem-key-12345678",
      featureKey: "ai-query",
      amount: "5.00",
    };

    const tx = {
      execute: vi.fn().mockResolvedValue([]),
      query: {
        creditUsageEvents: { findFirst: vi.fn().mockResolvedValueOnce(null) },
        userCredits: {
          findFirst: vi.fn().mockResolvedValue({ userId: "u1", balance: "100", totalPurchased: "100", totalSpent: "0" }),
        },
      },
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([]),
          }),
        }),
      }),
      insert: insertMock([], (table) => (
        table === creditTransactions ? [{ id: "tx-loser-1" }] : []
      )),
      update: updateMock([], () => [{ balanceAfter: "95" }]),
    };

    const service = createBillingService({
      db: stubDb({
        transaction: vi.fn(async (cb: (trx: unknown) => unknown) => cb(tx)),
        query: { creditUsageEvents: { findFirst: vi.fn().mockResolvedValue(winningEvent) } },
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue([{ balanceAfter: "95.00" }]),
            }),
          }),
        }),
      }),
      paymentProvider: unusedPaymentProvider,
      capabilities: creditCapabilities,
      notifications: { createNotification: vi.fn() },
      audit: auditStub(),
    });

    const result = await service.consumeCredits("u1", {
      featureKey: "ai-query",
      idempotencyKey: "idem-key-12345678",
    });

    expect(result).toMatchObject({
      transactionId: "tx-winner-1",
      idempotencyKey: "idem-key-12345678",
      balanceBefore: "100.00",
      balanceAfter: "95.00",
      alreadyProcessed: true,
    });
  });

  // Verifies consumeCredits rejects when user has insufficient credits.
  it("consumeCredits throws on insufficient credits", async () => {
    const tx = {
      execute: vi.fn().mockResolvedValue([]),
      query: {
        creditUsageEvents: {
          findFirst: vi.fn().mockResolvedValueOnce(null),
        },
        userCredits: {
          findFirst: vi.fn().mockResolvedValue({ userId: "u1", balance: "3", totalPurchased: "10", totalSpent: "7" }),
        },
      },
      select: vi.fn(),
      insert: vi.fn(),
      update: updateMock([], () => []),
    };

    const service = createBillingService({
      db: stubDb({ transaction: vi.fn(async (cb: (trx: unknown) => unknown) => cb(tx)) }),
      paymentProvider: unusedPaymentProvider,
      capabilities: creditCapabilities,
      notifications: { createNotification: vi.fn() },
      audit: auditStub(),
    });

    await expect(
      service.consumeCredits("u1", {
        featureKey: "expensive-query",
        idempotencyKey: "idem-key-12345678",
      }),
    ).rejects.toThrow("Insufficient credits");
    expect(tx.insert).not.toHaveBeenCalled();
  });

  // Verifies the unreachable admin credit adjustment surface is gone.
  it("does not expose an admin credit adjustment entrypoint", () => {
    const service = createBillingService({
      db: stubDb({}),
      paymentProvider: unusedPaymentProvider,
      notifications: { createNotification: vi.fn() },
      audit: auditStub(),
    });

    expect(service).not.toHaveProperty("applyAdminCreditAdjustment");
  });
});

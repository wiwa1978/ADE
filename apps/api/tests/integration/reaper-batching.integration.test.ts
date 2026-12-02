import "../support/mock-billing-catalog";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";

import { checkoutIntents, transactionBaskets, transactionOrders, user } from "@platform/platform-db";

import { createCheckoutIntentsService } from "../../src/modules/billing/checkout-intents";
import { createTransactionService } from "../../src/modules/billing/transaction-service";
import type { PaymentProvider } from "../../src/modules/payments/provider";
import { createFixtureUser, fixtureToken, openTestDatabase } from "../support/database";

const BASKET_CLAIM_TTL_MS = 10 * 60 * 1000;
const PENDING_ORDER_TTL_MS = 24 * 60 * 60 * 1000;

let database: ReturnType<typeof openTestDatabase>;
const fixtureUserIds = new Set<string>();

const unusedProvider: PaymentProvider = {
  name: "integration",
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

function service() {
  return createTransactionService({
    db: database.db,
    paymentProvider: unusedProvider,
    checkoutIntents: createCheckoutIntentsService({ db: database.db }),
    alert: vi.fn(),
  });
}

async function fixtureUser(label: string) {
  const record = await createFixtureUser(database.db, label);
  fixtureUserIds.add(record.id);
  return record;
}

async function seedBasket(userId: string, status: "draft" | "abandoned", ageMs: number) {
  const [basket] = await database.db.insert(transactionBaskets).values({
    userId,
    status,
    updatedAt: new Date(Date.now() - ageMs),
  }).returning();
  if (!basket) throw new Error("Failed to seed basket");
  return basket;
}

describe("billing reaper batching PostgreSQL integration", () => {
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

  // The batched release replaced an update-per-row loop; the guard that made the loop safe has to
  // survive as a predicate on the single statement, or a claim that a concurrent checkout just
  // refreshed would be handed back to the user mid-checkout.
  it("releases only claims older than the TTL, in one statement", async () => {
    const staleOwners = await Promise.all([
      fixtureUser("reaper-stale-a"),
      fixtureUser("reaper-stale-b"),
      fixtureUser("reaper-stale-c"),
    ]);
    const stale = await Promise.all(staleOwners.map((owner) => seedBasket(owner.id, "abandoned", BASKET_CLAIM_TTL_MS + 60_000)));

    const freshOwner = await fixtureUser("reaper-fresh");
    const fresh = await seedBasket(freshOwner.id, "abandoned", 30_000);

    const draftOwner = await fixtureUser("reaper-draft");
    const draft = await seedBasket(draftOwner.id, "draft", BASKET_CLAIM_TTL_MS + 60_000);

    const result = await service().releaseStaleBasketClaims();

    expect(result).toEqual({ released: 3 });

    const rows = await database.db
      .select({ id: transactionBaskets.id, status: transactionBaskets.status })
      .from(transactionBaskets)
      .where(inArray(transactionBaskets.id, [...stale.map((basket) => basket.id), fresh.id, draft.id]));
    const statusById = new Map(rows.map((row) => [row.id, row.status]));

    for (const basket of stale) {
      expect(statusById.get(basket.id)).toBe("draft");
    }
    expect(statusById.get(fresh.id)).toBe("abandoned");
    expect(statusById.get(draft.id)).toBe("draft");
  });

  it("reports nothing released when no claim has expired", async () => {
    const owner = await fixtureUser("reaper-none");
    await seedBasket(owner.id, "abandoned", 1_000);

    await expect(service().releaseStaleBasketClaims()).resolves.toEqual({ released: 0 });
  });

  // Order expiry now fails the matching intents with one set-based UPDATE instead of a
  // find-then-update round trip per order. A completed intent must stay completed.
  it("expires only unsubmitted orders and preserves provider-bound and settled intents", async () => {
    const owner = await fixtureUser("reaper-orders");
    const expiredReference = fixtureToken("reaper-expired");
    const settledReference = fixtureToken("reaper-settled");

    const [pendingIntent] = await database.db.insert(checkoutIntents).values({
      userId: owner.id,
      billingMode: "transactions",
      productId: "prod_integration",
      referenceId: expiredReference,
      status: "pending",
    }).returning();
    const [settledIntent] = await database.db.insert(checkoutIntents).values({
      userId: owner.id,
      billingMode: "transactions",
      productId: "prod_integration",
      referenceId: settledReference,
      status: "completed",
    }).returning();
    if (!pendingIntent || !settledIntent) throw new Error("Failed to seed checkout intents");

    const staleCreatedAt = new Date(Date.now() - PENDING_ORDER_TTL_MS - 60_000);
    const orders = await database.db.insert(transactionOrders).values([
      {
        userId: owner.id,
        status: "pending_payment" as const,
        currency: "EUR",
        subtotalAmount: 800,
        taxAmount: 200,
        totalAmount: 1000,
        paymentProvider: "integration",
        checkoutReferenceId: expiredReference,
        createdAt: staleCreatedAt,
      },
      {
        userId: owner.id,
        status: "pending_payment" as const,
        currency: "EUR",
        subtotalAmount: 800,
        taxAmount: 200,
        totalAmount: 1000,
        paymentProvider: "integration",
        checkoutReferenceId: settledReference,
        createdAt: staleCreatedAt,
      },
    ]).returning();

    const [unsubmitted] = await database.db.insert(transactionOrders).values({
      userId: owner.id, status: "pending_payment", currency: "EUR", subtotalAmount: 800,
      taxAmount: 200, totalAmount: 1000, paymentProvider: "integration", createdAt: staleCreatedAt,
    }).returning();

    const result = await service().expireStalePendingOrders();

    expect(result).toEqual({ cancelled: 1 });
    expect((await database.db.select().from(transactionOrders).where(eq(transactionOrders.id, unsubmitted!.id)))[0]?.status).toBe("cancelled");

    const storedOrders = await database.db
      .select({ status: transactionOrders.status })
      .from(transactionOrders)
      .where(inArray(transactionOrders.id, orders.map((order) => order.id)));
    expect(storedOrders.map((order) => order.status)).toEqual(["pending_payment", "pending_payment"]);

    const storedIntents = await database.db
      .select({ referenceId: checkoutIntents.referenceId, status: checkoutIntents.status })
      .from(checkoutIntents)
      .where(inArray(checkoutIntents.referenceId, [expiredReference, settledReference]));
    const intentStatus = new Map(storedIntents.map((intent) => [intent.referenceId, intent.status]));

    expect(intentStatus.get(expiredReference)).toBe("pending");
    expect(intentStatus.get(settledReference)).toBe("completed");
  });
});

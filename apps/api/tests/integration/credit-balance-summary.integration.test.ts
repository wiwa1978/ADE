import "../support/mock-billing-catalog";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import { creditPurchases, user, userCredits } from "@platform/platform-db";

import { getCreditBalanceSummary } from "../../src/modules/billing/service";
import { createFixtureUser, fixtureToken, openTestDatabase } from "../support/database";

let database: ReturnType<typeof openTestDatabase>;
const fixtureUserIds = new Set<string>();

async function fixtureUser(label: string) {
  const record = await createFixtureUser(database.db, label);
  fixtureUserIds.add(record.id);
  return record;
}

async function seedPurchase(userId: string, paymentStatus: "completed" | "refunded" | "pending", amounts: {
  priceExclVat: number;
  vatAmount: number;
}) {
  await database.db.insert(creditPurchases).values({
    userId,
    packageKey: "starter",
    credits: 100,
    price: amounts.priceExclVat + amounts.vatAmount,
    priceExclVat: amounts.priceExclVat,
    priceInclVat: amounts.priceExclVat + amounts.vatAmount,
    vatAmount: amounts.vatAmount,
    paymentId: fixtureToken("balance-payment"),
    paymentStatus,
  });
}

describe("credit balance summary PostgreSQL integration", () => {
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

  // `/me/credits/balance` used to return the raw user_credits row, so every aggregate field the
  // dashboard reads was `undefined` and rendered as NaN. The user-facing and admin endpoints now
  // share this one projection.
  it("reports purchase totals in euros alongside the balance", async () => {
    const owner = await fixtureUser("balance-owner");
    await database.db.insert(userCredits).values({
      userId: owner.id,
      balance: "40.00",
      totalPurchased: "100.00",
      totalSpent: "60.00",
    });
    await seedPurchase(owner.id, "completed", { priceExclVat: 2000, vatAmount: 420 });
    await seedPurchase(owner.id, "completed", { priceExclVat: 1000, vatAmount: 210 });

    const summary = await getCreditBalanceSummary(database.db, owner.id);

    expect(summary).toEqual({
      balance: 40,
      totalPurchased: 100,
      totalSpent: 60,
      totalPurchasedAmount: 36.3,
      totalPurchasedAmountExclVat: 30,
      totalVatPaid: 6.3,
      totalPurchases: 2,
    });
  });

  // Money that never settled is not money the athlete paid.
  it("counts only completed purchases", async () => {
    const owner = await fixtureUser("balance-unsettled");
    await database.db.insert(userCredits).values({
      userId: owner.id,
      balance: "0",
      totalPurchased: "0",
      totalSpent: "0",
    });
    await seedPurchase(owner.id, "pending", { priceExclVat: 5000, vatAmount: 1050 });
    await seedPurchase(owner.id, "refunded", { priceExclVat: 5000, vatAmount: 1050 });

    const summary = await getCreditBalanceSummary(database.db, owner.id);

    expect(summary).toMatchObject({
      totalPurchasedAmount: 0,
      totalPurchasedAmountExclVat: 0,
      totalVatPaid: 0,
      totalPurchases: 0,
    });
  });

  // A user who has never bought anything still needs a balance row and a well-formed summary.
  it("initializes an empty balance rather than returning undefined fields", async () => {
    const owner = await fixtureUser("balance-new");

    const summary = await getCreditBalanceSummary(database.db, owner.id);

    expect(summary).toEqual({
      balance: 0,
      totalPurchased: 0,
      totalSpent: 0,
      totalPurchasedAmount: 0,
      totalPurchasedAmountExclVat: 0,
      totalVatPaid: 0,
      totalPurchases: 0,
    });
  });
});

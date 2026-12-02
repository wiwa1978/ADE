import "../support/mock-billing-catalog";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import { subscriptionEvents, user, userSubscriptions } from "@platform/platform-db";

import { createSubscriptionService } from "../../src/modules/billing/subscription-service";
import { createFixtureUser, fixtureToken, openTestDatabase } from "../support/database";

const fixtureUserIds = new Set<string>();
let database: ReturnType<typeof openTestDatabase>;
let subscriptions: ReturnType<typeof createSubscriptionService>;

const tie = new Date("2026-05-01T12:00:00.000Z");
const earlier = new Date("2026-05-01T11:00:00.000Z");

async function fixtureSubscription() {
  const owner = await createFixtureUser(database.db, "subscription-ordering");
  fixtureUserIds.add(owner.id);
  return { userId: owner.id, providerSubscriptionId: fixtureToken("sub") };
}

function upsert(
  fixture: { userId: string; providerSubscriptionId: string },
  status: "active" | "cancelled" | "past_due",
  providerEventAt: Date,
) {
  return subscriptions.upsertUserSubscription({
    userId: fixture.userId,
    planKey: "ProMonthly",
    providerSubscriptionId: fixture.providerSubscriptionId,
    dodoSubscriptionId: fixture.providerSubscriptionId,
    status,
    currentPeriodEnd: new Date("2026-06-01T00:00:00.000Z"),
    providerEventAt,
  });
}

function storedStatus(fixture: { providerSubscriptionId: string }) {
  return database.db.query.userSubscriptions
    .findFirst({ where: (table, { eq: matches }) => matches(table.providerSubscriptionId, fixture.providerSubscriptionId) })
    .then((row) => row?.status ?? null);
}

describe("subscription event ordering PostgreSQL integration", () => {
  beforeAll(() => {
    database = openTestDatabase();
    subscriptions = createSubscriptionService({ db: database.db });
  });

  afterEach(async () => {
    for (const userId of fixtureUserIds) await database.db.delete(user).where(eq(user.id, userId));
    fixtureUserIds.clear();
  });

  afterAll(async () => {
    await database.sql.end();
  });

  it("keeps newer state when a stale event is redelivered", async () => {
    const fixture = await fixtureSubscription();

    await upsert(fixture, "active", tie);
    await expect(upsert(fixture, "cancelled", earlier)).resolves.toBeNull();

    await expect(storedStatus(fixture)).resolves.toBe("active");
  });

  // Provider timestamps carry whole seconds, so two distinct events can tie. Whichever order the
  // deliveries land in, the outcome has to be the same one - and it has to be the restrictive one,
  // because the alternative is a canceled subscriber holding paid access until the next event.
  it("resolves an exact timestamp tie the same way in either arrival order", async () => {
    const cancelLast = await fixtureSubscription();
    await upsert(cancelLast, "active", tie);
    await upsert(cancelLast, "cancelled", tie);

    const cancelFirst = await fixtureSubscription();
    await upsert(cancelFirst, "cancelled", tie);
    await expect(upsert(cancelFirst, "active", tie)).resolves.toBeNull();

    await expect(storedStatus(cancelLast)).resolves.toBe("canceled");
    await expect(storedStatus(cancelFirst)).resolves.toBe("canceled");
  });

  // past_due is less restrictive than canceled, so a tied dunning event must not resurrect access
  // on a canceled row, while the same event still applies over an active one.
  it("orders a tied dunning event by restrictiveness rather than arrival", async () => {
    const fromCanceled = await fixtureSubscription();
    await upsert(fromCanceled, "cancelled", tie);
    await expect(upsert(fromCanceled, "past_due", tie)).resolves.toBeNull();

    const fromActive = await fixtureSubscription();
    await upsert(fromActive, "active", tie);
    await upsert(fromActive, "past_due", tie);

    await expect(storedStatus(fromCanceled)).resolves.toBe("canceled");
    await expect(storedStatus(fromActive)).resolves.toBe("past_due");
  });

  // The audit index covers three nullable columns; with Postgres' default NULLS DISTINCT a
  // redelivered event that carried no signed timestamp inserted a fresh row every attempt.
  it("collapses a redelivered audit row that carries no event timestamp", async () => {
    const fixture = await fixtureSubscription();
    const event = {
      userId: fixture.userId,
      providerSubscriptionId: fixture.providerSubscriptionId,
      eventType: "subscription.active",
      status: "active" as const,
      providerEventAt: null,
      payload: { replayed: true },
    };

    await subscriptions.recordSubscriptionEvent(event);
    await subscriptions.recordSubscriptionEvent(event);

    const rows = await database.db
      .select({ id: subscriptionEvents.id })
      .from(subscriptionEvents)
      .where(eq(subscriptionEvents.providerSubscriptionId, fixture.providerSubscriptionId));

    expect(rows).toHaveLength(1);
  });

  it("still separates audit rows that carry distinct event timestamps", async () => {
    const fixture = await fixtureSubscription();
    const event = {
      userId: fixture.userId,
      providerSubscriptionId: fixture.providerSubscriptionId,
      eventType: "subscription.active",
      status: "active" as const,
    };

    await subscriptions.recordSubscriptionEvent({ ...event, providerEventAt: earlier });
    await subscriptions.recordSubscriptionEvent({ ...event, providerEventAt: tie });

    const rows = await database.db
      .select({ id: subscriptionEvents.id })
      .from(subscriptionEvents)
      .where(eq(subscriptionEvents.providerSubscriptionId, fixture.providerSubscriptionId));

    expect(rows).toHaveLength(2);
  });

  it("cleans up its own subscription rows with the fixture user", async () => {
    const fixture = await fixtureSubscription();
    await upsert(fixture, "active", tie);

    const rows = await database.db
      .select({ id: userSubscriptions.id })
      .from(userSubscriptions)
      .where(eq(userSubscriptions.providerSubscriptionId, fixture.providerSubscriptionId));

    expect(rows).toHaveLength(1);
  });
});

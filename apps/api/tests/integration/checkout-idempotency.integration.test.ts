import "../support/mock-billing-catalog";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";

import { checkoutIntents, user } from "@platform/platform-db";

import { createCheckoutIntentsService } from "../../src/modules/billing/checkout-intents";
import type { CheckoutIntentsService } from "../../src/modules/billing/checkout-intents";
import { createFixtureUser, fixtureToken, openTestDatabase } from "../support/database";

let database: ReturnType<typeof openTestDatabase>;
let checkoutIntentsService: CheckoutIntentsService;
const fixtureUserIds = new Set<string>();

async function fixtureUser(label: string) {
  const record = await createFixtureUser(database.db, label);
  fixtureUserIds.add(record.id);
  return record;
}

function subscriptionIntent(userId: string, idempotencyKey: string) {
  return {
    userId,
    billingMode: "subscriptions" as const,
    planKey: "starter",
    productId: "prod_starter",
    idempotencyKey,
  };
}

async function intentsOf(userId: string) {
  return database.db
    .select({
      id: checkoutIntents.id,
      status: checkoutIntents.status,
      idempotencyKey: checkoutIntents.idempotencyKey,
      checkoutUrl: checkoutIntents.checkoutUrl,
    })
    .from(checkoutIntents)
    .where(eq(checkoutIntents.userId, userId));
}

describe("checkout idempotency PostgreSQL integration", () => {
  beforeAll(() => {
    database = openTestDatabase();
    checkoutIntentsService = createCheckoutIntentsService({ db: database.db });
  });

  afterEach(async () => {
    const ids = [...fixtureUserIds];
    fixtureUserIds.clear();
    if (ids.length === 0) return;

    await database.db.delete(checkoutIntents).where(inArray(checkoutIntents.userId, ids));
    await database.db.delete(user).where(inArray(user.id, ids));
  });

  afterAll(async () => {
    await database.sql.end();
  });

  it("gives two concurrent claims on one key a single intent", async () => {
    const owner = await fixtureUser("checkout-race");
    const idempotencyKey = fixtureToken("race");

    const [first, second] = await Promise.all([
      checkoutIntentsService.claim(subscriptionIntent(owner.id, idempotencyKey)),
      checkoutIntentsService.claim(subscriptionIntent(owner.id, idempotencyKey)),
    ]);

    // Exactly one caller may go on to create a provider session; the other must replay.
    expect([first.replayed, second.replayed].filter(Boolean)).toHaveLength(1);
    expect(first.intent.id).toBe(second.intent.id);
    expect(await intentsOf(owner.id)).toHaveLength(1);
  });

  it("replays the stored checkout url instead of starting a second session", async () => {
    const owner = await fixtureUser("checkout-replay");
    const idempotencyKey = fixtureToken("replay");

    const claimed = await checkoutIntentsService.claim(subscriptionIntent(owner.id, idempotencyKey));
    await checkoutIntentsService.attachCheckoutUrl({
      id: claimed.intent.id,
      checkoutUrl: "https://checkout.test/session-1",
    });

    const retry = await checkoutIntentsService.claim(subscriptionIntent(owner.id, idempotencyKey));

    expect(retry.replayed).toBe(true);
    expect(retry.intent.checkoutUrl).toBe("https://checkout.test/session-1");
    expect(await intentsOf(owner.id)).toHaveLength(1);
  });

  it("scopes a key to its owner so two users may use the same value", async () => {
    const [first, second] = [await fixtureUser("checkout-owner-a"), await fixtureUser("checkout-owner-b")];
    const idempotencyKey = fixtureToken("shared");

    const firstClaim = await checkoutIntentsService.claim(subscriptionIntent(first.id, idempotencyKey));
    const secondClaim = await checkoutIntentsService.claim(subscriptionIntent(second.id, idempotencyKey));

    expect(firstClaim.replayed).toBe(false);
    expect(secondClaim.replayed).toBe(false);
    expect(firstClaim.intent.id).not.toBe(secondClaim.intent.id);
  });

  it("retains an uncertain claim so a retry cannot create another provider session", async () => {
    const owner = await fixtureUser("checkout-uncertain");
    const input = subscriptionIntent(owner.id, fixtureToken("retry"));
    const attempt = await checkoutIntentsService.claim(input);
    await checkoutIntentsService.markCreationUncertain({ id: attempt.intent.id });
    const retry = await checkoutIntentsService.claim(input);
    expect(retry.replayed).toBe(true);
    expect(retry.intent.id).toBe(attempt.intent.id);
    expect(retry.intent.metadata).toMatchObject({ providerOutcome: "uncertain" });
    expect(await intentsOf(owner.id)).toHaveLength(1);
    await expect(checkoutIntentsService.claim({ ...input, idempotencyKey: fixtureToken("different") })).rejects.toThrow("existing subscription checkout");
  });

  it("keeps the key on a completed intent so a replay cannot buy twice", async () => {
    const owner = await fixtureUser("checkout-completed");
    const idempotencyKey = fixtureToken("completed");

    const claimed = await checkoutIntentsService.claim(subscriptionIntent(owner.id, idempotencyKey));
    await checkoutIntentsService.attachCheckoutUrl({
      id: claimed.intent.id,
      checkoutUrl: "https://checkout.test/session-paid",
    });
    await checkoutIntentsService.markCompleted({ id: claimed.intent.id, paymentId: "pay_1" });

    const retry = await checkoutIntentsService.claim(subscriptionIntent(owner.id, idempotencyKey));

    expect(retry.replayed).toBe(true);
    expect(retry.intent.status).toBe("completed");
    expect(await intentsOf(owner.id)).toHaveLength(1);
  });

  it("retains expired keys and requires a new logical request", async () => {
    const owner = await fixtureUser("checkout-expired");
    const input = subscriptionIntent(owner.id, fixtureToken("expired"));
    const first = await checkoutIntentsService.claim(input);
    await checkoutIntentsService.markExpired({ id: first.intent.id });
    expect((await checkoutIntentsService.claim(input)).replayed).toBe(true);
    expect((await checkoutIntentsService.claim({ ...input, idempotencyKey: fixtureToken("new") })).replayed).toBe(false);
  });
});

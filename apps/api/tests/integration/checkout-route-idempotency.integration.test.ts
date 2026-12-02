import "../support/mock-billing-catalog";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";

import { checkoutIntents, user } from "@platform/platform-db";

import { createCheckoutRouter } from "../../src/routes/payments";
import { createCheckoutIntentsService } from "../../src/modules/billing/checkout-intents";
import { subscriptionPlans } from "../../src/config/billing";
import type { PlatformServices } from "../../src/bootstrap";
import { createFixtureUser, fixtureToken, openTestDatabase } from "../support/database";

// `src/routes/payments` validates the process environment at import time. This test exercises the
// checkout path against real Postgres, not env parsing, and passes `applicationUrl` explicitly.
vi.mock("../../src/env", () => ({
  env: {
    APP_URL: "http://127.0.0.1:13100",
    BILLING_RECONCILIATION_SECRET: "integration-reconcile-secret",
  },
}));

let database: ReturnType<typeof openTestDatabase>;
const fixtureUserIds = new Set<string>();

const samplePlan = subscriptionPlans[0];

/**
 * Only the collaborators the checkout route actually touches. Building the whole platform service
 * graph here would hide which dependencies the charge path really has.
 */
function checkoutApp(authUserId: string, createCheckoutUrl: () => Promise<string>) {
  const checkoutIntentsService = createCheckoutIntentsService({ db: database.db });

  const services = {
    db: database.db,
    checkoutIntentsService,
    discountResolver: { findByCode: vi.fn(async () => null) },
    paymentProviders: {
      activeProvider: { name: "dodo", createCheckoutUrl },
    },
  } as unknown as PlatformServices;

  return createCheckoutRouter(services, {
    applicationUrl: "http://127.0.0.1:13100",
    requireAuth: async (c, next) => {
      c.set("authUser", { id: authUserId, email: "checkout@example.test" });
      await next();
    },
  });
}

function checkoutRequest(idempotencyKey?: string) {
  return new Request("http://localhost/payments/checkout", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
    },
    body: JSON.stringify({ billingMode: "subscriptions", planKey: samplePlan.key }),
  });
}

async function intentsOf(userId: string) {
  return database.db
    .select({ id: checkoutIntents.id, checkoutUrl: checkoutIntents.checkoutUrl })
    .from(checkoutIntents)
    .where(eq(checkoutIntents.userId, userId));
}

describe("checkout route idempotency PostgreSQL integration", () => {
  it("does not create another session after an ambiguous response, even with a new key", async () => {
    const owner = await createFixtureUser(database.db, "checkout-ambiguous"); fixtureUserIds.add(owner.id);
    const createCheckoutUrl = vi.fn(async () => { throw new Error("response lost after session creation"); });
    const app = checkoutApp(owner.id, createCheckoutUrl);
    const key = fixtureToken("ambiguous");
    expect((await app.request(checkoutRequest(key))).status).toBe(502);
    expect((await app.request(checkoutRequest(key))).status).toBe(409);
    expect((await app.request(checkoutRequest(fixtureToken("new-key")))).status).toBe(409);
    expect(createCheckoutUrl).toHaveBeenCalledTimes(1);
    expect(await intentsOf(owner.id)).toHaveLength(1);
  });

  it("serializes different checkout keys for one subscription account", async () => {
    const owner = await createFixtureUser(database.db, "checkout-different-keys"); fixtureUserIds.add(owner.id);
    const createCheckoutUrl = vi.fn(async () => "https://checkout.test/one-session");
    const app = checkoutApp(owner.id, createCheckoutUrl);
    const results = await Promise.all([app.request(checkoutRequest(fixtureToken("a"))), app.request(checkoutRequest(fixtureToken("b")))]);
    expect(results.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(createCheckoutUrl).toHaveBeenCalledTimes(1);
  });
  beforeAll(() => {
    database = openTestDatabase();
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

  it("holds a retry that lands while the first session is still being created", async () => {
    const owner = await createFixtureUser(database.db, "checkout-route-race");
    fixtureUserIds.add(owner.id);
    const idempotencyKey = fixtureToken("route-race");

    // Deterministic instead of a sleep: the first request is parked *inside* the provider call
    // until the second one has been answered, which is precisely the window a double-click hits.
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let sessions = 0;
    const createCheckoutUrl = vi.fn(async () => {
      entered.resolve();
      await release.promise;
      return `https://checkout.test/session-${++sessions}`;
    });

    const app = checkoutApp(owner.id, createCheckoutUrl);
    const first = app.request(checkoutRequest(idempotencyKey));
    await entered.promise;

    const second = await app.request(checkoutRequest(idempotencyKey));
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({
      error: { message: "This checkout is being created or awaiting provider confirmation; retry with the same key" },
    });

    release.resolve();
    expect((await first).status).toBe(200);

    // One provider session and one intent: the second request never opened its own.
    expect(createCheckoutUrl).toHaveBeenCalledTimes(1);
    expect(await intentsOf(owner.id)).toHaveLength(1);
  });

  it("gives two simultaneous claims on one key a single intent", async () => {
    const owner = await createFixtureUser(database.db, "checkout-route-simultaneous");
    fixtureUserIds.add(owner.id);
    const idempotencyKey = fixtureToken("route-simultaneous");

    let sessions = 0;
    const createCheckoutUrl = vi.fn(async () => `https://checkout.test/session-${++sessions}`);

    const app = checkoutApp(owner.id, createCheckoutUrl);
    const [first, second] = await Promise.all([
      app.request(checkoutRequest(idempotencyKey)),
      app.request(checkoutRequest(idempotencyKey)),
    ]);

    expect(createCheckoutUrl).toHaveBeenCalledTimes(1);
    expect(await intentsOf(owner.id)).toHaveLength(1);
    expect([first.status, second.status].every((status) => status === 200 || status === 409)).toBe(true);
  });

  it("replays the first session for a sequential retry of the same key", async () => {
    const owner = await createFixtureUser(database.db, "checkout-route-replay");
    fixtureUserIds.add(owner.id);
    const idempotencyKey = fixtureToken("route-replay");

    let sessions = 0;
    const createCheckoutUrl = vi.fn(async () => `https://checkout.test/session-${++sessions}`);
    const app = checkoutApp(owner.id, createCheckoutUrl);

    const first = await app.request(checkoutRequest(idempotencyKey));
    const second = await app.request(checkoutRequest(idempotencyKey));

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    await expect(second.json()).resolves.toEqual({
      success: true,
      data: { checkoutUrl: "https://checkout.test/session-1" },
    });
    expect(createCheckoutUrl).toHaveBeenCalledTimes(1);
    expect(await intentsOf(owner.id)).toHaveLength(1);
  });

  it("rejects checkout without an idempotency key", async () => {
    const owner = await createFixtureUser(database.db, "checkout-route-keyless");
    fixtureUserIds.add(owner.id);

    let sessions = 0;
    const createCheckoutUrl = vi.fn(async () => `https://checkout.test/session-${++sessions}`);
    const app = checkoutApp(owner.id, createCheckoutUrl);

    expect((await app.request(checkoutRequest())).status).toBe(400);
    expect(createCheckoutUrl).not.toHaveBeenCalled();
    expect(await intentsOf(owner.id)).toHaveLength(0);
  });
});

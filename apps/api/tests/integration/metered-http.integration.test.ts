import "../support/mock-billing-catalog";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Hono, type Handler } from "hono";
import { eq } from "drizzle-orm";
import { backgroundEvents, creditTransactions, meteredOperations, user, userCredits } from "@platform/platform-db";
import type { CapabilityDefinition } from "@platform/module-contracts";
import type { AppEnv } from "../../src/context";
import { createCapabilityService } from "../../src/modules/billing/capability-service";
import { createMeteredOperationService } from "../../src/modules/billing/metered-operations";
import { createMeteredHttpHandler } from "../../src/composition/metered-http";
import { createOperationScope } from "../../src/composition/operation-scope";
import { insertOutboxEvent } from "../../src/modules/background/outbox";
import { createFixtureUser, openTestDatabase } from "../support/database";

let database: ReturnType<typeof openTestDatabase>;
const owners: string[] = [];
const events: string[] = [];
beforeAll(() => { database = openTestDatabase(); });
afterEach(async () => {
  for (const id of events.splice(0)) await database.db.delete(backgroundEvents).where(eq(backgroundEvents.id, id));
  for (const id of owners.splice(0)) await database.db.delete(user).where(eq(user.id, id));
});
afterAll(async () => { await database.sql.end(); });
async function fixture(balance = 2, liveRead = false) {
  const owner = await createFixtureUser(database.db, "metered-http"); owners.push(owner.id);
  if (balance) await database.db.insert(userCredits).values({ userId: owner.id, balance: String(balance) });
  const definition: CapabilityDefinition = { key: "test.feature", defaultAccess: "denied", consumption: "credits", creditCost: 2 };
  const capabilities = createCapabilityService({ db: database.db, definitions: [definition], consumeCredits: vi.fn(), getCreditBalance: async (id, executor = database.db) => ({ balance: (await executor.query.userCredits.findFirst({ where: eq(userCredits.userId, id) }))?.balance ?? "0" }) });
  const operations = createMeteredOperationService({ db: database.db, capabilities });
  const scope = createOperationScope(database.db);
  let count = 0;
  const work: Handler<AppEnv> = async c => {
    count++;
    const id = c.get("authUser")!.id;
    if (liveRead) return c.json({ owner: id, name: (await scope.db.query.user.findFirst({ where: eq(user.id, id) }))?.name });
    await scope.db.update(user).set({ name: `work-${count}` }).where(eq(user.id, id));
    const event = await insertOutboxEvent(scope.db, { name: "test/metered", data: { userId: id } });
    events.push(event!.id);
    if (c.req.query("fail") === "response") return c.json({ failure: true }, 422);
    if (c.req.query("fail") === "throw") throw new Error("provider failed");
    return c.json({ count, owner: id });
  };
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => { c.set("authUser", { ...owner, role: "user", id: c.req.header("x-test-user") ?? owner.id }); await next(); });
  app.onError(() => new Response("Failed", { status: 500 }));
  app.on(["GET", "POST"], "/feature", createMeteredHttpHandler({ capability: definition.key, name: "Test feature", capabilities, operations, creditReadMode: liveRead ? "current" : "snapshot", handler: work, run: (tx, id, fn) => scope.run(tx, id, definition.key, fn) }));
  const headers = (key = "paid-once", cost = "2") => ({ "Idempotency-Key": key, "X-Credit-Cost": cost });
  const ledger = () => database.db.query.creditTransactions.findMany({ where: eq(creditTransactions.userId, owner.id) });
  return { app, owner, definition, scope, count: () => count, headers, ledger };
}

describe("HTTP feature metering with a real database", () => {
  it("serves full-access accounts without a quote or debit and restores the gate on revocation", async () => {
    const f = await fixture(0);
    await database.db.update(user).set({ fullProductAccess: true }).where(eq(user.id, f.owner.id));
    expect((await f.app.request("/feature")).status).toBe(200);
    expect(f.count()).toBe(1); expect(await f.ledger()).toHaveLength(0);
    await database.db.update(user).set({ fullProductAccess: false }).where(eq(user.id, f.owner.id));
    expect((await f.app.request("/feature")).status).toBe(402);
    expect(f.count()).toBe(1);
  });
  it("quotes a positive feature without work, then debits once and reopens the result at zero balance", async () => {
    const f = await fixture();
    const quote = await f.app.request("/feature");
    expect(quote.status).toBe(402); expect(await quote.json()).toMatchObject({ error: { code: "CREDIT_CONFIRMATION_REQUIRED", details: { cost: 2 } } });
    expect(f.count()).toBe(0); expect(await f.ledger()).toHaveLength(0);
    const results = await Promise.all([1, 2].map(() => f.app.request("/feature", { headers: f.headers() })));
    for (const result of results) { expect(result.status).toBe(200); expect(await result.json()).toMatchObject({ count: 1 }); }
    expect(f.count()).toBe(1); expect(await f.ledger()).toHaveLength(1);
    const saved = await f.app.request("/feature"); expect(saved.status).toBe(200); expect(saved.headers.get("x-credit-replayed")).toBe("true");
    const refresh = await f.app.request("/feature", { headers: { "X-Credit-Refresh": "true" } });
    expect(refresh.status).toBe(402); expect(await refresh.json()).toMatchObject({ error: { details: { reason: "insufficient_credits" } } });
    expect(f.count()).toBe(1);
  });
  it("rejects underquoted costs, HEAD charging, and another user's result lookup", async () => {
    const f = await fixture();
    expect((await f.app.request("/feature", { headers: f.headers("wrong", "1") })).status).toBe(402);
    expect((await f.app.request("/feature", { method: "HEAD", headers: f.headers() })).status).toBe(402);
    expect(f.count()).toBe(0);
    expect((await f.app.request("/feature", { headers: f.headers() })).status).toBe(200);
    const other = await createFixtureUser(database.db, "metered-other"); owners.push(other.id);
    expect((await f.app.request("/feature", { headers: { "x-test-user": other.id } })).status).toBe(402);
  });
  it("replays mutations after the configured price becomes zero, and refuses key/payload conflicts", async () => {
    const f = await fixture();
    const request = { method: "POST", body: "original", headers: f.headers() };
    expect((await f.app.request("/feature", request)).status).toBe(200);
    f.definition.creditCost = 0;
    expect((await f.app.request("/feature", request)).status).toBe(200);
    expect(f.count()).toBe(1);
    expect((await f.app.request("/feature", { ...request, body: "different" })).status).toBe(409);
    expect(f.count()).toBe(1);
  });
  it("only completes one of two different operations competing for the last credits", async () => {
    const f = await fixture();
    const results = await Promise.all(["one", "two"].map(key => f.app.request("/feature", { method: "POST", headers: f.headers(key) })));
    expect(results.map(r => r.status).sort()).toEqual([200, 402]);
    expect(f.count()).toBe(1); expect(await f.ledger()).toHaveLength(1);
  });
  it.each(["response", "throw"])("rolls back debit, scoped product writes and outbox on a %s failure", async fail => {
    const f = await fixture();
    expect((await f.app.request(`/feature?fail=${fail}`, { headers: f.headers() })).status).toBe(fail === "response" ? 422 : 500);
    expect(await f.ledger()).toHaveLength(0);
    expect(await database.db.query.user.findFirst({ where: eq(user.id, f.owner.id) })).toMatchObject({ name: f.owner.name });
    expect(await database.db.query.meteredOperations.findMany({ where: eq(meteredOperations.userId, f.owner.id) })).toHaveLength(0);
    expect(await database.db.query.backgroundEvents.findFirst({ where: eq(backgroundEvents.id, events.at(-1)!) })).toBeUndefined();
    expect(f.scope.current()).toBeUndefined();
  });
  it("serves zero-cost features with an empty wallet and no credit confirmation", async () => {
    const f = await fixture(0); f.definition.creditCost = 0;
    expect((await f.app.request("/feature")).status).toBe(200);
    expect((await f.app.request("/feature")).status).toBe(200);
    expect(f.count()).toBe(2); expect(await f.ledger()).toHaveLength(0);
  });
});

it("reopens an owned mutable resource at current state without another debit, preserving exact retries", async () => {
  const f = await fixture(2, true);
  const paid = await f.app.request("/feature", { headers: f.headers() });
  expect(paid.status).toBe(200);
  const original = await paid.json();
  await database.db.update(user).set({ name: "Accepted plan revision" }).where(eq(user.id, f.owner.id));
  const current = await f.app.request("/feature");
  expect(await current.json()).toMatchObject({ owner: f.owner.id, name: "Accepted plan revision" });
  const replay = await f.app.request("/feature", { headers: f.headers() });
  expect(await replay.json()).toEqual(original);
  expect(await f.ledger()).toHaveLength(1);
  expect((await f.app.request("/feature?differentScope=true")).status).toBe(402);
  const other = await createFixtureUser(database.db, "live-read-other"); owners.push(other.id);
  expect((await f.app.request("/feature", { headers: { "x-test-user": other.id } })).status).toBe(402);
});

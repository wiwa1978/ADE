import "../support/mock-billing-catalog";
import { afterAll, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { backgroundEvents } from "@platform/platform-db";
import { createOperationalHealthCheck, platformOperationalChecks } from "../../src/modules/operations/health";
import { openTestDatabase, fixtureToken } from "../support/database";
const database = openTestDatabase();
afterAll(() => database.sql.end());
it("counts a stuck outbox event, clears after delivery, and composes product checks without exposing payloads", async () => {
  const key = fixtureToken("operational");
  const baseline = (await platformOperationalChecks(database.db)).find(row => row.key === "background_events")!.count;
  const [event] = await database.db.insert(backgroundEvents).values({ eventName: "test/acceptance", dedupeKey: key, payload: { secret: "never-log-this" }, createdAt: new Date(Date.now() - 60 * 60_000) }).returning();
  const report = vi.fn();
  const health = createOperationalHealthCheck({ db: database.db, productChecks: async () => [{ key: "product-test", count: 0 }], report });
  try {
    const failed = await health();
    expect(failed.healthy).toBe(false);
    expect(failed.checks.find(row => row.key === "background_events")?.count).toBe(baseline + 1);
    expect(JSON.stringify(report.mock.calls)).not.toContain("never-log-this");
    await database.db.update(backgroundEvents).set({ status: "published", publishedAt: new Date() }).where(eq(backgroundEvents.id, event!.id));
    expect((await health()).checks.find(row => row.key === "background_events")?.count).toBe(baseline);
  } finally { await database.db.delete(backgroundEvents).where(eq(backgroundEvents.id, event!.id)); }
});

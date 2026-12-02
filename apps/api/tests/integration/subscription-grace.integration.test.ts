import "../support/mock-billing-catalog";
import { afterAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { user, userSubscriptions } from "@platform/platform-db";
import { createSubscriptionService, subscriptionAccessCondition, subscriptionConfersAccess } from "../../src/modules/billing/subscription-service";
import { createSubscriptionWebhookHandler } from "../../src/modules/billing/subscription-webhooks";
import { mapDodoEvent } from "@platform/payments-core";
import { createFixtureUser, fixtureToken, openTestDatabase } from "../support/database";
const database = openTestDatabase();
afterAll(() => database.sql.end());
describe("provider grace and pause lifecycle", () => {
  it("keeps SQL and in-memory access aligned through grace expiry, pause, recovery and replay", async () => {
    const owner = await createFixtureUser(database.db, "provider-grace");
    try {
      const service = createSubscriptionService({ db: database.db });
      const handler = createSubscriptionWebhookHandler({ subscriptions: service });
      const subscriptionId = fixtureToken("sub");
      const start = new Date("2026-09-10T00:00:00Z");
      const grace = new Date("2026-09-20T00:00:00Z");
      async function event(eventType: string, status: string, at: number, includeGrace = true) {
        const payload = { type: eventType, data: { subscription_id: subscriptionId, product_id: "pdt_Fixture4", status, metadata: { userId: owner.id }, customer: { customer_id: "cus-grace" }, previous_billing_date: "2026-08-10T00:00:00Z", next_billing_date: start.toISOString(), ...(includeGrace ? { past_due_ends_at: status === "past_due" ? grace.toISOString() : null } : {}) } };
        expect(mapDodoEvent(payload)?.eventType).toBe(eventType);
        await handler({ ...payload, event_type: eventType }, { eventTimestamp: new Date(start.getTime() + at) });
      }
      async function access(at: Date, expected: boolean) {
        const [row] = await database.db.select().from(userSubscriptions).where(eq(userSubscriptions.userId, owner.id));
        const rows = await database.db.select().from(userSubscriptions).where(and(eq(userSubscriptions.userId, owner.id), subscriptionAccessCondition(at)));
        expect(subscriptionConfersAccess(row!, at)).toBe(expected);
        expect(rows.length > 0).toBe(expected);
      }
      await event("subscription.past_due", "past_due", 1);
      await access(new Date("2026-09-19"), true); // longer than the former fixed three days
      await access(grace, false); // exclusive deadline
      await event("subscription.updated", "past_due", 1.5, false);
      await access(new Date("2026-09-19"), true); // general snapshots must preserve the provider deadline
      await access(grace, false);
      await event("subscription.on_hold", "on_hold", 2);
      await access(new Date("2026-09-19"), false);
      await event("subscription.unpaused", "active", 3);
      await access(grace, true);
      const [recovered] = await database.db.select().from(userSubscriptions).where(eq(userSubscriptions.userId, owner.id));
      expect(recovered?.gracePeriodEnd).toBeNull();
      await event("subscription.past_due", "past_due", 1); // old delivery cannot revoke recovered access
      await access(grace, true);
      await event("subscription.paused", "paused", 4);
      await access(grace, false);
      await event("subscription.update_payment_method", "active", 5);
      await access(grace, true);
    } finally { await database.db.delete(user).where(eq(user.id, owner.id)); }
  });
});

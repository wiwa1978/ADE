import "../support/mock-billing-catalog";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { subscriptionPayments, user } from "@platform/platform-db";
import { createSubscriptionService } from "../../src/modules/billing/subscription-service";
import { createDodoPaymentProvider } from "../../src/modules/payments/providers/dodo";
import { createFixtureUser, fixtureToken, openTestDatabase } from "../support/database";

let database: ReturnType<typeof openTestDatabase>;
const users = new Set<string>();
beforeAll(() => { database = openTestDatabase(); });
afterEach(async () => {
  for (const id of users) await database.db.delete(user).where(eq(user.id, id));
  users.clear();
});
afterAll(async () => { await database.sql.end(); });
async function fixture() {
  const owner = await createFixtureUser(database.db, "payment-lifecycle"); users.add(owner.id);
  return { userId: owner.id, planKey: "ProMonthly", paymentId: fixtureToken("payment"),
    pricing: { priceExclVat: 799, priceInclVat: 967, vatAmount: 168, currency: "EUR" } };
}
const baseProvider = () => createDodoPaymentProvider({ environment: "test_mode", appUrl: "https://test.invalid" });

describe("subscription settlement and refund lifecycle", () => {
  it("does not regress completed or refunded payments under concurrent late deliveries", async () => {
    const input = await fixture();
    const service = createSubscriptionService({ db: database.db });
    await service.recordSubscriptionPayment({ ...input, paymentStatus: "completed" });
    await Promise.all(["pending", "failed"].map((paymentStatus) => service.recordSubscriptionPayment({ ...input, paymentStatus: paymentStatus as "pending" | "failed" })));
    let [stored] = await database.db.select().from(subscriptionPayments).where(eq(subscriptionPayments.paymentId, input.paymentId));
    expect(stored?.paymentStatus).toBe("completed");
    await service.recordSubscriptionPaymentReversal({ paymentId: input.paymentId, kind: "refund" });
    await service.recordSubscriptionPayment({ ...input, paymentStatus: "completed" });
    [stored] = await database.db.select().from(subscriptionPayments).where(eq(subscriptionPayments.paymentId, input.paymentId));
    expect(stored?.paymentStatus).toBe("refunded");
  });
  it("admits one refund requester and waits for confirmation before changing settlement", async () => {
    const input = await fixture();
    const createRefund = vi.fn(async () => ({ refundId: "ref_fixture", paymentId: input.paymentId, status: "pending" }));
    const service = createSubscriptionService({ db: database.db, paymentProvider: { ...baseProvider(), createRefund } });
    await service.recordSubscriptionPayment({ ...input, paymentStatus: "completed" });
    const results = await Promise.allSettled([service.createSubscriptionRefund(input), service.createSubscriptionRefund(input)]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(createRefund).toHaveBeenCalledTimes(1);
    const [pending] = await database.db.select().from(subscriptionPayments).where(eq(subscriptionPayments.paymentId, input.paymentId));
    expect(pending).toMatchObject({ paymentStatus: "completed", refundStatus: "pending" });
    await service.recordSubscriptionPaymentReversal({ paymentId: input.paymentId, kind: "refund", referenceId: "ref_fixture" });
    const [settled] = await database.db.select().from(subscriptionPayments).where(eq(subscriptionPayments.paymentId, input.paymentId));
    expect(settled?.paymentStatus).toBe("refunded");
  });
  it("preserves uncertain refunds across retries after a lost response", async () => {
    const input = await fixture();
    const createRefund = vi.fn(async () => { throw new Error("response lost after provider accepted refund"); });
    const service = createSubscriptionService({ db: database.db, paymentProvider: { ...baseProvider(), createRefund } });
    await service.recordSubscriptionPayment({ ...input, paymentStatus: "completed" });
    await expect(service.createSubscriptionRefund(input)).rejects.toThrow("response lost");
    await expect(service.createSubscriptionRefund(input)).rejects.toThrow("already has a refund");
    expect(createRefund).toHaveBeenCalledTimes(1);
    const [stored] = await database.db.select().from(subscriptionPayments).where(eq(subscriptionPayments.paymentId, input.paymentId));
    expect(stored).toMatchObject({ paymentStatus: "completed", refundStatus: "uncertain" });
  });
  it("never sends refunds for unsettled charges", async () => {
    const input = await fixture();
    const createRefund = vi.fn();
    const service = createSubscriptionService({ db: database.db, paymentProvider: { ...baseProvider(), createRefund } });
    await service.recordSubscriptionPayment({ ...input, paymentStatus: "pending" });
    await expect(service.createSubscriptionRefund(input)).rejects.toThrow("not refundable");
    expect(createRefund).not.toHaveBeenCalled();
  });
});

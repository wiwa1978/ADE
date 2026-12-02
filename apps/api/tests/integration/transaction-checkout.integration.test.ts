import "../support/mock-billing-catalog";
import { afterAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { checkoutIntents, transactionBaskets, transactionEntitlements, transactionOrders, user } from "@platform/platform-db";
import { createCheckoutIntentsService } from "../../src/modules/billing/checkout-intents";
import { createTransactionService } from "../../src/modules/billing/transaction-service";
import { createDodoPaymentProvider } from "../../src/modules/payments/providers/dodo";
import { transactionProducts } from "../../src/config/billing";
import { createFixtureUser, openTestDatabase } from "../support/database";

const database = openTestDatabase();
afterAll(() => database.sql.end());
describe("transaction checkout uncertainty", () => {
  it("keeps a lost provider response fenced through housekeeping and fulfils the original payment once", async () => {
    const owner = await createFixtureUser(database.db, "transaction-uncertain");
    const checkout = vi.fn(async () => { throw new Error("Response lost after provider creation"); });
    const provider = { ...createDodoPaymentProvider({ environment: "test_mode", appUrl: "http://localhost" }), createTransactionCheckoutUrl: checkout };
    const intents = createCheckoutIntentsService({ db: database.db });
    const service = createTransactionService({ db: database.db, paymentProvider: provider, checkoutIntents: intents, alert: vi.fn() });
    try {
      const basket = await service.upsertBasketItem(owner.id, { productKey: "starterContent", quantity: 1 });
      await expect(service.checkoutBasket({ userId: owner.id })).rejects.toThrow("Response lost");
      const [order] = await database.db.select().from(transactionOrders).where(eq(transactionOrders.userId, owner.id));
      const [intent] = await database.db.select().from(checkoutIntents).where(eq(checkoutIntents.userId, owner.id));
      expect(order?.status).toBe("pending_payment");
      expect(intent?.metadata).toMatchObject({ providerAttempted: true, providerOutcome: "uncertain" });
      const old = new Date(Date.now() - 3 * 86_400_000);
      await database.db.update(transactionBaskets).set({ updatedAt: old }).where(eq(transactionBaskets.id, basket.id));
      await database.db.update(transactionOrders).set({ createdAt: old }).where(eq(transactionOrders.id, order!.id));
      await service.releaseStaleBasketClaims();
      await service.expireStalePendingOrders();
      expect((await service.getOrCreateDraftBasket(owner.id)).status).toBe("abandoned");
      await expect(service.checkoutBasket({ userId: owner.id })).rejects.toThrow();
      expect(checkout).toHaveBeenCalledTimes(1);
      const product = transactionProducts.find(product => product.key === "starterContent")!;
      const payment = { userId: owner.id, orderId: order!.id, checkoutReferenceId: intent!.referenceId, paymentId: `test-${owner.id}`, paymentStatus: "completed" as const, currency: "EUR", totalAmount: 605, taxAmount: 105, cartItems: [{ productId: product.providerProductIds.dodo!, quantity: 1 }] };
      await Promise.all([service.handleTransactionPayment(payment), service.handleTransactionPayment(payment)]);
      expect((await database.db.select().from(transactionOrders).where(eq(transactionOrders.id, order!.id)))[0]?.status).toBe("paid");
      expect((await database.db.select().from(transactionBaskets).where(eq(transactionBaskets.id, basket.id)))[0]?.status).toBe("converted");
      expect(await database.db.select().from(transactionEntitlements).where(eq(transactionEntitlements.orderId, order!.id))).toHaveLength(1);
    } finally { await database.db.delete(user).where(eq(user.id, owner.id)); }
  });
});

import { and, eq, inArray, sql } from "drizzle-orm";
import { accountClosures, checkoutIntents, creditPurchases, subscriptionPayments, transactionOrders, userSubscriptions, type PlatformDb } from "@platform/platform-db";
import type { PaymentProvider } from "../payments/provider";

export class AccountClosurePendingError extends Error {}

export function createAccountClosureService(deps: { db: PlatformDb; provider: PaymentProvider }) {
  async function prepare(userId: string) {
    // Same account lock as checkout admission. Persist the fence before any remote work.
    await deps.db.transaction(async (tx) => {
      await tx.execute(sql`select id from "user" where id = ${userId} for update`);
      await tx.insert(accountClosures).values({ userId }).onConflictDoNothing();
    });
    const pending = await deps.db.query.checkoutIntents.findFirst({ where: and(
      eq(checkoutIntents.userId, userId), inArray(checkoutIntents.status, ["pending", "failed"]),
      sql`(${checkoutIntents.checkoutUrl} is not null or coalesce(${checkoutIntents.metadata}->>'providerAttempted', 'false') = 'true')`,
    ) });
    const refund = await deps.db.query.subscriptionPayments.findFirst({ where: and(
      eq(subscriptionPayments.userId, userId), inArray(subscriptionPayments.refundStatus, ["requested", "pending", "uncertain"]),
    ) });
    const optionalRefunds = await deps.db.execute(sql`
      select id from credit_purchases where user_id=${userId} and payment_status='completed'
        and payment_snapshot->'adminRefund'->>'status' in ('requested','pending','uncertain')
      union all select id from transaction_orders where user_id=${userId} and status='refund_pending'
    `);

    const financialHistory = () => Promise.all([
      deps.db.select({ paymentId: subscriptionPayments.paymentId, paymentProvider: subscriptionPayments.paymentProvider, providerCustomerId: subscriptionPayments.providerCustomerId, dodoCustomerId: subscriptionPayments.dodoCustomerId, priceExclVat: subscriptionPayments.priceExclVat, vatAmount: subscriptionPayments.vatAmount, priceInclVat: subscriptionPayments.priceInclVat, currency: subscriptionPayments.currency, status: subscriptionPayments.paymentStatus, refundStatus: subscriptionPayments.refundStatus, financialReversals: sql`coalesce(${subscriptionPayments.paymentSnapshot}->'financialReversals', '[]'::jsonb)`, createdAt: subscriptionPayments.createdAt }).from(subscriptionPayments).where(eq(subscriptionPayments.userId, userId)),
      deps.db.select({ paymentId: creditPurchases.paymentId, paymentProvider: creditPurchases.paymentProvider, providerCustomerId: creditPurchases.providerCustomerId, dodoCustomerId: creditPurchases.dodoCustomerId, priceExclVat: creditPurchases.priceExclVat, vatAmount: creditPurchases.vatAmount, priceInclVat: creditPurchases.priceInclVat, currency: creditPurchases.currency, status: creditPurchases.paymentStatus, createdAt: creditPurchases.createdAt }).from(creditPurchases).where(eq(creditPurchases.userId, userId)),
      deps.db.select({ paymentId: transactionOrders.paymentId, paymentProvider: transactionOrders.paymentProvider, providerCustomerId: transactionOrders.providerCustomerId, subtotalAmount: transactionOrders.subtotalAmount, taxAmount: transactionOrders.taxAmount, totalAmount: transactionOrders.totalAmount, currency: transactionOrders.currency, status: transactionOrders.status, createdAt: transactionOrders.createdAt }).from(transactionOrders).where(eq(transactionOrders.userId, userId)),
    ]);
    const history = await financialHistory();

    const subscriptions = await deps.db.query.userSubscriptions.findMany({ where: eq(userSubscriptions.userId, userId) });
    // Inventory by provider customer also catches older duplicate contracts omitted locally.
    const subscriptionsToCancel = subscriptions.map(row => ({ id: row.providerSubscriptionId || row.dodoSubscriptionId, customerId: row.providerCustomerId || row.dodoCustomerId }));
    const listSubscriptions = deps.provider.finance?.listSubscriptions;
    if (listSubscriptions) {
      const customers = [...subscriptionsToCancel.map(row => row.customerId), ...history.flat().filter(row => row.paymentProvider === deps.provider.name).map(row => row.providerCustomerId || ("dodoCustomerId" in row ? row.dodoCustomerId : null))];
      for (const customerId of new Set(customers.filter((id): id is string => Boolean(id)))) {
        let cursor: string | undefined; const seen = new Set<string>();
        do {
          const page = await listSubscriptions({ customerId, pageSize: 100, cursor });
          for (const row of page.items) {
            if (row.customer?.id !== customerId) throw new Error("Provider inventory returned a different billing customer");
            if (!subscriptionsToCancel.some(item => item.id === row.subscriptionId)) subscriptionsToCancel.push({ id: row.subscriptionId, customerId });
          }
          cursor = page.nextCursor ?? undefined;
          if (cursor && (seen.has(cursor) || seen.size >= 1000)) throw new Error("Subscription inventory is incomplete");
          if (cursor) seen.add(cursor);
        } while (cursor);
      }
    }
    for (const subscription of subscriptionsToCancel) {
      const id = subscription.id;
      if (!id || !deps.provider.cancelSubscription || !deps.provider.getSubscription) {
        throw new Error("Account closure requires verified subscription cancellation support.");
      }
      const current = await deps.provider.getSubscription(id);
      if (current.customer?.id !== subscription.customerId) {
        throw new Error("Account closure requires resolving the billing customer mismatch.");
      }
      if (!["cancelled", "canceled", "expired"].includes(current.status ?? "")) await deps.provider.cancelSubscription(id);
      const confirmed = await deps.provider.getSubscription(id);
      if (!["cancelled", "canceled", "expired"].includes(confirmed.status ?? "")) throw new Error("Subscription cancellation is not yet confirmed.");
    }
    // Stop known renewals even when another payment needs resolution. Erasure waits
    // until that resolution, and receipts are reread after the provider calls.
    if (pending) throw new AccountClosurePendingError("Account closure is pending: resolve the existing payment checkout before deleting the account.");
    if (refund || optionalRefunds.length) throw new AccountClosurePendingError("Account closure is pending: a refund is still being resolved.");
    const [payments, credits, orders] = await financialHistory();
    await deps.db.update(accountClosures).set({ billingArchive: {
      provider: deps.provider.name,
      subscriptions: subscriptions.map((row) => ({ subscriptionId: row.providerSubscriptionId || row.dodoSubscriptionId, customerId: row.providerCustomerId || row.dodoCustomerId, planKey: row.planKey, cancellationConfirmed: true })),
      verifiedProviderSubscriptions: subscriptionsToCancel,
      payments, credits, orders,
    }, updatedAt: new Date() }).where(eq(accountClosures.userId, userId));
  }
  async function complete(userId: string) {
    await deps.db.update(accountClosures).set({ status: "closed", closedAt: new Date(), updatedAt: new Date() }).where(eq(accountClosures.userId, userId));
  }
  return { prepare, complete };
}

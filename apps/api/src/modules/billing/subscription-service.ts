import { createInvoiceReversalStore, recordArchivedRefundFailure } from "./invoice-reversals";
import { and, desc, eq, gt, ilike, inArray, isNotNull, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";

import {
  accountClosures,
  subscriptionEvents,
  subscriptionPayments,
  type SubscriptionPaymentStatus as StoredSubscriptionPaymentStatus,
  type SubscriptionStatus,
  user,
  userSubscriptions,
} from "@platform/platform-db";
import type { PlatformDb, PlatformDbExecutor } from "@platform/platform-db";

import { subscriptionPlans } from "../../config/billing";
import { escapeLikePattern, normalizeLimit, normalizeOffset } from "../../lib/utils";
import { redactLogValue } from "../../observability/redaction";
import type { PaymentProvider } from "../payments/provider";

type SubscriptionServiceDeps = {
  db: PlatformDb;
  paymentProvider?: PaymentProvider;
};

type SubscriptionPaymentStatus = "completed" | "pending" | "failed" | "refunded";

const customerVisibleSubscriptionPaymentStatuses = ["completed", "refunded"] as const satisfies readonly StoredSubscriptionPaymentStatus[];

export function isCustomerVisibleSubscriptionPaymentStatus(status: StoredSubscriptionPaymentStatus) {
  return customerVisibleSubscriptionPaymentStatuses.some((visibleStatus) => visibleStatus === status);
}

type RecordSubscriptionPaymentInput = {
  userId: string;
  planKey: string;
  paymentId: string;
  paymentStatus: SubscriptionPaymentStatus;
  providerCustomerId?: string | null;
  providerSubscriptionId?: string | null;
  dodoCustomerId?: string | null;
  dodoSubscriptionId?: string | null;
  pricing: {
    priceExclVat: number;
    priceInclVat: number;
    vatAmount: number;
    currency: string;
  };
};

type CreateSubscriptionRefundInput = {
  paymentId: string;
  reason?: string | null;
  actorUserId?: string | null;
};

const subscriptionStatuses = [
  "active",
  "trialing",
  "past_due",
  "paused",
  "canceled",
  "expired",
] as const satisfies readonly SubscriptionStatus[];

const supportedStatuses = new Set<SubscriptionStatus>(subscriptionStatuses);

/**
 * Provider event timestamps are second-granular, so two distinct events routinely carry the same
 * instant. A tie has to resolve the same way whichever order the deliveries arrive in, and it
 * resolves toward the more restrictive status: a stale event that restores access is the
 * expensive mistake, while access withheld a moment too long is corrected by the next event or
 * by the reconciliation job.
 */
const statusRestrictiveness: Record<SubscriptionStatus, number> = {
  active: 0,
  trialing: 0,
  past_due: 1,
  paused: 2,
  canceled: 3,
  expired: 4,
};

function statusesNoMoreRestrictiveThan(status: SubscriptionStatus) {
  return subscriptionStatuses.filter((entry) => statusRestrictiveness[entry] <= statusRestrictiveness[status]);
}

export type UpsertUserSubscriptionInput = {
  userId: string;
  planKey: string;
  providerCustomerId?: string | null;
  providerSubscriptionId?: string | null;
  dodoCustomerId?: string | null;
  dodoSubscriptionId: string;
  status: SubscriptionStatus | "cancelled";
  currentPeriodStart?: Date | null;
  currentPeriodEnd?: Date | null;
  gracePeriodEnd?: Date | null;
  cancelAtPeriodEnd?: boolean;
  /**
   * Required, and deliberately not defaulted: an event the provider did not sign a timestamp for
   * cannot be ordered against stored state, and substituting `now` would make every such event
   * win. The webhook boundary refuses those before they reach here.
   */
  providerEventAt: Date;
};

export type RecordSubscriptionEventInput = {
  userId?: string | null;
  providerSubscriptionId?: string | null;
  dodoSubscriptionId?: string | null;
  eventType: string;
  status?: SubscriptionStatus | "cancelled" | null;
  providerEventAt?: Date | null;
  payload?: unknown;
};

export function normalizeSubscriptionStatus(status: string): SubscriptionStatus {
  const normalized = status === "cancelled" ? "canceled" : status;

  if (supportedStatuses.has(normalized as SubscriptionStatus)) {
    return normalized as SubscriptionStatus;
  }

  if (status === "failed") {
    return "past_due";
  }

  if (status === "on_hold") {
    return "paused";
  }

  if (status === "pending") {
    return "paused";
  }

  throw new Error(`Unsupported subscription status: ${status}`);
}

/**
 * A failed charge must not revoke access on the next request: dunning retries run for days,
 * and the customer has already paid for the period they are inside.
 */
export const SUBSCRIPTION_DUNNING_GRACE_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * The single definition of which subscription rows confer plan access. `graceMs === null`
 * means the status grants access outright; a number means access lasts until
 * `currentPeriodEnd + graceMs`, unless the provider supplies a specific past-due deadline.
 * Statuses absent from this table never confer access —
 * `trialing` among them: trials are not enabled by this platform policy. A provider
 * `pending` contract maps to `paused` and must never confer paid access.
 */
const subscriptionAccessRules = [
  { status: "active", graceMs: null },
  { status: "canceled", graceMs: 0 },
  { status: "past_due", graceMs: SUBSCRIPTION_DUNNING_GRACE_MS },
] as const satisfies readonly { status: SubscriptionStatus; graceMs: number | null }[];

/**
 * Drizzle projection of `subscriptionAccessRules`, so entitlement queries stay one round trip
 * instead of reading every row and filtering in memory. An absent condition would widen the
 * caller's `where` to every row, so the impossible empty case fails loudly instead.
 */
export function subscriptionAccessCondition(now = new Date()): SQL {
  const condition = or(
    ...subscriptionAccessRules.map((rule) => (rule.graceMs === null
      ? eq(userSubscriptions.status, rule.status)
      : rule.status === "past_due" ? and(
          eq(userSubscriptions.status, rule.status),
          gt(sql`coalesce(${userSubscriptions.gracePeriodEnd}, ${userSubscriptions.currentPeriodEnd} + interval '3 days')`, now.toISOString()),
        ) : and(
          eq(userSubscriptions.status, rule.status),
          isNotNull(userSubscriptions.currentPeriodEnd),
          gt(userSubscriptions.currentPeriodEnd, new Date(now.getTime() - rule.graceMs)),
        ))),
  );

  if (!condition) {
    throw new Error("No subscription access rules are defined");
  }

  return condition;
}

/** In-memory projection of `subscriptionAccessRules` for rows already loaded. */
export function subscriptionConfersAccess(
  subscription: { status: SubscriptionStatus; currentPeriodEnd?: Date | null; gracePeriodEnd?: Date | null },
  now = new Date(),
) {
  const rule = subscriptionAccessRules.find((entry) => entry.status === subscription.status);

  if (!rule) {
    return false;
  }

  if (rule.graceMs === null) {
    return true;
  }

  if (subscription.status === "past_due" && subscription.gracePeriodEnd) {
    return subscription.gracePeriodEnd.getTime() > now.getTime();
  }

  return subscription.currentPeriodEnd != null
    && subscription.currentPeriodEnd.getTime() > now.getTime() - rule.graceMs;
}

export function calculateSubscriptionRecurringRevenue(
  subscriptions: Array<{ planKey: string; status: SubscriptionStatus; currentPeriodEnd?: Date | null; gracePeriodEnd?: Date | null }>,
  now = new Date(),
) {
  const monthlyRecurringRevenueCents = subscriptions.reduce((total, subscription) => {
    if (!subscriptionConfersAccess(subscription, now)) {
      return total;
    }

    const plan = subscriptionPlans.find((entry) => entry.key === subscription.planKey);
    if (!plan) return total;
    return total + (plan.interval === "year" ? plan.price / 12 : plan.price);
  }, 0);
  const monthlyRecurringRevenue = monthlyRecurringRevenueCents / 100;

  return {
    monthlyRecurringRevenue,
    annualRecurringRevenue: monthlyRecurringRevenue * 12,
  };
}

function normalizeSearchEmail(searchEmail?: string) {
  const normalized = searchEmail?.trim();
  return normalized ? normalized.slice(0, 255) : undefined;
}

export function createSubscriptionService(deps: SubscriptionServiceDeps) {
  async function getUserSubscription(userId: string) {
    const accessRank = sql`case when ${subscriptionAccessCondition()} then 1 else 0 end`;
    const [subscription] = await deps.db
      .select()
      .from(userSubscriptions)
      .where(eq(userSubscriptions.userId, userId))
      .orderBy(desc(accessRank), desc(userSubscriptions.createdAt))
      .limit(1);

    return subscription
      ? {
          ...subscription,
          providerCustomerId: subscription.providerCustomerId ?? subscription.dodoCustomerId,
          providerSubscriptionId: subscription.providerSubscriptionId ?? subscription.dodoSubscriptionId,
        }
      : null;
  }

  async function recordSubscriptionPayment(input: RecordSubscriptionPaymentInput) {
    const now = new Date();
    const providerCustomerId = input.providerCustomerId ?? input.dodoCustomerId ?? null;
    const providerSubscriptionId = input.providerSubscriptionId ?? input.dodoSubscriptionId ?? null;
    const paymentProvider = deps.paymentProvider?.name ?? "dodo";
    const paymentSnapshot = {
      provider: paymentProvider,
      planKey: input.planKey,
      customerId: providerCustomerId ?? undefined,
      subscriptionId: providerSubscriptionId ?? undefined,
      priceExclVat: input.pricing.priceExclVat,
      priceInclVat: input.pricing.priceInclVat,
      vatAmount: input.pricing.vatAmount,
      currency: input.pricing.currency,
    };

    return deps.db.transaction(async (tx) => { const existing = await tx.query.subscriptionPayments.findFirst({
      where: and(
        eq(subscriptionPayments.paymentProvider, paymentProvider),
        eq(subscriptionPayments.paymentId, input.paymentId),
      ),
    });
    
    if (existing && existing.userId !== input.userId) {
      throw new Error(`Payment ${input.paymentId} is already associated with another user`);
    }
    
    const [payment] = await tx
      .insert(subscriptionPayments)
      .values({
        userId: input.userId,
        paymentId: input.paymentId,
        paymentProvider,
        planKey: input.planKey,
        providerCustomerId,
        providerSubscriptionId,
        dodoCustomerId: providerCustomerId,
        dodoSubscriptionId: providerSubscriptionId,
        paymentStatus: input.paymentStatus,
        priceExclVat: input.pricing.priceExclVat,
        priceInclVat: input.pricing.priceInclVat,
        vatAmount: input.pricing.vatAmount,
        currency: input.pricing.currency,
        paymentSnapshot,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [subscriptionPayments.paymentProvider, subscriptionPayments.paymentId],
        // Evaluate on the locked conflicting row, not the earlier application
        // read: late processing/failure deliveries must never undo settlement.
        setWhere: and(
          eq(subscriptionPayments.userId, input.userId),
          inArray(subscriptionPayments.paymentStatus, ["pending", "failed"]),
        ),
        set: {
          paymentStatus: input.paymentStatus,
          providerCustomerId: providerCustomerId ?? existing?.providerCustomerId ?? existing?.dodoCustomerId ?? null,
          providerSubscriptionId: providerSubscriptionId ?? existing?.providerSubscriptionId ?? existing?.dodoSubscriptionId ?? null,
          dodoCustomerId: providerCustomerId ?? existing?.dodoCustomerId ?? null,
          dodoSubscriptionId: providerSubscriptionId ?? existing?.dodoSubscriptionId ?? null,
          priceExclVat: input.pricing.priceExclVat,
          priceInclVat: input.pricing.priceInclVat,
          vatAmount: input.pricing.vatAmount,
          currency: input.pricing.currency,
          paymentSnapshot,
          updatedAt: now,
        },
      })
      .returning();
    
    if (payment) return payment;
    const retained = await tx.query.subscriptionPayments.findFirst({
      where: and(eq(subscriptionPayments.paymentProvider, paymentProvider), eq(subscriptionPayments.paymentId, input.paymentId)),
    });
    if (!retained || retained.userId !== input.userId) throw new Error("Payment belongs to another account");
    return retained; });
  }

  /**
   * A refunded or charged-back subscription invoice must stop looking settled locally, otherwise
   * hourly reconciliation reports `payment_status_mismatch` forever and the customer still sees
   * the payment as paid. Access itself is not touched here: the provider drives entitlement
   * through the `subscription.*` events, and one reversed invoice does not cancel a subscription.
   */
  const recordSubscriptionPaymentReversal = createInvoiceReversalStore(deps.db, deps.paymentProvider?.name ?? "dodo");

  async function listUserSubscriptionPayments(userId: string, limit = 50) {
    const normalizedLimit = normalizeLimit(limit, 100);

    return deps.db
      .select({
        id: subscriptionPayments.id,
        planKey: subscriptionPayments.planKey,
        providerSubscriptionId: subscriptionPayments.providerSubscriptionId,
        dodoSubscriptionId: subscriptionPayments.dodoSubscriptionId,
        paymentStatus: subscriptionPayments.paymentStatus,
        paymentId: subscriptionPayments.paymentId,
        priceExclVat: subscriptionPayments.priceExclVat,
        priceInclVat: subscriptionPayments.priceInclVat,
        vatAmount: subscriptionPayments.vatAmount,
        currency: subscriptionPayments.currency,
        createdAt: subscriptionPayments.createdAt,
      })
      .from(subscriptionPayments)
      .where(and(
        eq(subscriptionPayments.userId, userId),
        inArray(subscriptionPayments.paymentStatus, customerVisibleSubscriptionPaymentStatuses),
      ))
      .orderBy(desc(subscriptionPayments.createdAt))
      .limit(normalizedLimit);
  }

  async function listSubscriptionPayments(limit = 20, offset = 0, searchEmail?: string) {
    const normalizedLimit = normalizeLimit(limit, 100);
    const normalizedOffset = normalizeOffset(offset);
    const normalizedSearchEmail = normalizeSearchEmail(searchEmail);
    const whereCondition = normalizedSearchEmail ? ilike(user.email, `%${escapeLikePattern(normalizedSearchEmail)}%`) : undefined;

    const [payments, totalCountResult] = await Promise.all([
      deps.db
        .select({
          id: subscriptionPayments.id,
          userId: subscriptionPayments.userId,
          planKey: subscriptionPayments.planKey,
          providerSubscriptionId: subscriptionPayments.providerSubscriptionId,
          dodoSubscriptionId: subscriptionPayments.dodoSubscriptionId,
          paymentStatus: subscriptionPayments.paymentStatus,
          paymentId: subscriptionPayments.paymentId,
          priceExclVat: subscriptionPayments.priceExclVat,
          priceInclVat: subscriptionPayments.priceInclVat,
          vatAmount: subscriptionPayments.vatAmount,
          currency: subscriptionPayments.currency,
          paymentMethod: subscriptionPayments.paymentMethod,
          paymentMethodType: subscriptionPayments.paymentMethodType,
          refundStatus: subscriptionPayments.refundStatus,
          errorCode: subscriptionPayments.errorCode,
          errorMessage: subscriptionPayments.errorMessage,
          createdAt: subscriptionPayments.createdAt,
          userName: user.name,
          userEmail: user.email,
        })
        .from(subscriptionPayments)
        .innerJoin(user, eq(subscriptionPayments.userId, user.id))
        .where(whereCondition)
        .orderBy(desc(subscriptionPayments.createdAt))
        .limit(normalizedLimit)
        .offset(normalizedOffset),
      deps.db
        .select({ count: sql<number>`COUNT(*)` })
        .from(subscriptionPayments)
        .innerJoin(user, eq(subscriptionPayments.userId, user.id))
        .where(whereCondition),
    ]);

    const total = totalCountResult[0]?.count ?? 0;
    return {
      payments,
      total,
      hasMore: normalizedOffset + normalizedLimit < total,
    };
  }

  async function downloadSubscriptionInvoice(userId: string, paymentId: string) {
    const [payment] = await deps.db
      .select({
        id: subscriptionPayments.id,
        userId: subscriptionPayments.userId,
        paymentStatus: subscriptionPayments.paymentStatus,
      })
      .from(subscriptionPayments)
      .where(eq(subscriptionPayments.paymentId, paymentId))
      .limit(1);

    if (!payment) {
      throw new Error("Subscription payment not found");
    }

    if (payment.userId !== userId) {
      throw new Error("Unauthorized");
    }

    if (payment.paymentStatus !== "completed") {
      throw new Error("Invoice not available for this payment");
    }

    if (!deps.paymentProvider?.getInvoice) {
      throw new Error("Payment provider invoice support is not configured");
    }

    const invoice = await deps.paymentProvider.getInvoice(paymentId);

    return {
      success: true as const,
      invoiceUrl: invoice.invoiceUrl,
    };
  }

  async function recordRefundState(input: { paymentId: string; refundId: string; status: string; amount?: number; currency?: string; attemptId?: string }) {
    if (input.status === "succeeded") {
      if (input.amount === undefined || !input.currency) throw new Error("Refund reconciliation needs provider amount and currency");
      await recordSubscriptionPaymentReversal({ paymentId: input.paymentId, kind: "refund", referenceId: input.refundId, amount: input.amount, currency: input.currency });
      return;
    }
    const row = await deps.db.query.subscriptionPayments.findFirst({ where: and(eq(subscriptionPayments.paymentId, input.paymentId), eq(subscriptionPayments.paymentProvider, deps.paymentProvider?.name ?? "dodo")) });
    if (!["pending", "failed"].includes(input.status)) throw new Error("Unknown refund state");
    if (!row) return recordArchivedRefundFailure(deps.db, deps.paymentProvider?.name ?? "dodo", input);
    if (row.paymentStatus === "refunded" || row.refundStatus === "partially_refunded") return;
    const snapshot = row.paymentSnapshot as { refundAttemptId?: string; adminRefund?: { refundId?: string } } | null;
    const matches = input.attemptId && input.attemptId === snapshot?.refundAttemptId
      || !snapshot?.refundAttemptId && input.refundId === snapshot?.adminRefund?.refundId;
    if (!matches) throw new Error("Refund attempt is ambiguous; operator reconciliation required");
    const [updated] = await deps.db.update(subscriptionPayments).set({ refundStatus: input.status, updatedAt: new Date() }).where(and(
      eq(subscriptionPayments.id, row.id), eq(subscriptionPayments.paymentStatus, "completed"),
      sql`${subscriptionPayments.paymentSnapshot} is not distinct from ${JSON.stringify(row.paymentSnapshot)}::jsonb`,
    )).returning({ id: subscriptionPayments.id });
    if (!updated) throw new Error("Refund changed during reconciliation; retry with fresh provider state");
  }

  async function createSubscriptionRefund(input: CreateSubscriptionRefundInput) {
    if (!deps.paymentProvider?.createRefund) {
      throw new Error("Payment provider refund support is not configured");
    }

    // Claim the refund atomically. A charge remains completed while its refund
    // is pending; settlement and refund progress are separate facts.
    const attemptId = crypto.randomUUID();
    const providerName = deps.paymentProvider.name;
    const payment = await deps.db.transaction(async tx => {
      const owner = await tx.query.subscriptionPayments.findFirst({ where: and(eq(subscriptionPayments.paymentProvider, providerName), eq(subscriptionPayments.paymentId, input.paymentId)), columns: { userId: true } });
      if (!owner) throw new Error("Payment is not refundable or already has a refund in progress");
      await tx.execute(sql`select id from "user" where id = ${owner.userId} for update`);
      if (await tx.query.accountClosures.findFirst({ where: eq(accountClosures.userId, owner.userId) })) throw new Error("Account closure is in progress; new refund requests are disabled");
      const [claimed] = await tx.update(subscriptionPayments)
      .set({ refundStatus: "requested", paymentSnapshot: sql`coalesce(${subscriptionPayments.paymentSnapshot}, '{}'::jsonb) || ${JSON.stringify({ refundAttemptId: attemptId })}::jsonb`, updatedAt: new Date() })
      .where(and(
        eq(subscriptionPayments.paymentProvider, providerName),
        eq(subscriptionPayments.paymentId, input.paymentId),
        eq(subscriptionPayments.paymentStatus, "completed"),
        or(isNull(subscriptionPayments.refundStatus), eq(subscriptionPayments.refundStatus, "failed")),
        sql`not exists (select 1 from jsonb_array_elements(coalesce(${subscriptionPayments.paymentSnapshot}->'financialReversals', '[]'::jsonb)) entry where entry->>'kind' = 'refund')`,
      )).returning();
      return claimed;
    });
    if (!payment) throw new Error("Payment is not refundable or already has a refund in progress");

    try {
      const refund = await deps.paymentProvider.createRefund({
        paymentId: payment.paymentId,
        reason: input.reason || null,
        metadata: {
          initiated_by: "admin_api",
          refund_attempt_id: attemptId,
          ...(input.actorUserId ? { actor_user_id: input.actorUserId } : {}),
          user_id: payment.userId,
          local_subscription_payment_id: payment.id,
        },
        idempotencyKey: `subscription-refund:${payment.paymentProvider}:${payment.paymentId}:${attemptId}`,
      });

      const paymentSnapshot = {
        ...(payment.paymentSnapshot && typeof payment.paymentSnapshot === "object" ? payment.paymentSnapshot : {}),
        adminRefund: refund,
      };

      const [updatedPayment] = await deps.db
        .update(subscriptionPayments)
        .set({
          paymentStatus: refund.status === "succeeded" ? "refunded" : "completed",
          refundStatus: refund.status,
          paymentSnapshot,
          updatedAt: new Date(),
        })
        .where(and(eq(subscriptionPayments.id, payment.id), eq(subscriptionPayments.refundStatus, "requested")))
        .returning();

      // A webhook may have settled the refund before the HTTP response arrived.
      const currentPayment = updatedPayment ?? await deps.db.query.subscriptionPayments.findFirst({ where: eq(subscriptionPayments.id, payment.id) });
      return {
        payment: currentPayment ?? payment,
        refund,
      };
    } catch (error) {
      await deps.db
        .update(subscriptionPayments)
        .set({ refundStatus: "uncertain", updatedAt: new Date() })
        .where(and(eq(subscriptionPayments.id, payment.id), eq(subscriptionPayments.refundStatus, "requested")));

      throw error;
    }
  }

  async function resolveSubscriptionProduct(userId: string, subscriptionId: string) {
    const owned = await deps.db.query.userSubscriptions.findFirst({ where: and(
      eq(userSubscriptions.userId, userId), eq(userSubscriptions.providerSubscriptionId, subscriptionId),
    ) });
    if (!owned || !deps.paymentProvider?.getSubscription) return null;
    const current = await deps.paymentProvider.getSubscription(subscriptionId);
    if (current.subscriptionId !== subscriptionId || (owned.providerCustomerId && current.customer?.id !== owned.providerCustomerId)) {
      throw new Error("Provider subscription ownership mismatch");
    }
    return current.productId;
  }

  async function getLatestProviderCustomerId(userId: string) {
    const [subscription] = await deps.db
      .select({
        providerCustomerId: userSubscriptions.providerCustomerId,
        dodoCustomerId: userSubscriptions.dodoCustomerId,
      })
      .from(userSubscriptions)
      .where(and(eq(userSubscriptions.userId, userId), isNotNull(userSubscriptions.providerCustomerId)))
      .orderBy(desc(userSubscriptions.createdAt))
      .limit(1);

    if (subscription?.providerCustomerId) {
      return subscription.providerCustomerId;
    }

    const [legacySubscription] = await deps.db
      .select({ dodoCustomerId: userSubscriptions.dodoCustomerId })
      .from(userSubscriptions)
      .where(and(eq(userSubscriptions.userId, userId), isNotNull(userSubscriptions.dodoCustomerId)))
      .orderBy(desc(userSubscriptions.createdAt))
      .limit(1);

    if (legacySubscription?.dodoCustomerId) {
      return legacySubscription.dodoCustomerId;
    }

    const [payment] = await deps.db
      .select({
        providerCustomerId: subscriptionPayments.providerCustomerId,
        dodoCustomerId: subscriptionPayments.dodoCustomerId,
      })
      .from(subscriptionPayments)
      .where(and(eq(subscriptionPayments.userId, userId), isNotNull(subscriptionPayments.providerCustomerId)))
      .orderBy(desc(subscriptionPayments.createdAt))
      .limit(1);

    if (payment?.providerCustomerId) {
      return payment.providerCustomerId;
    }

    const [legacyPayment] = await deps.db
      .select({ dodoCustomerId: subscriptionPayments.dodoCustomerId })
      .from(subscriptionPayments)
      .where(and(eq(subscriptionPayments.userId, userId), isNotNull(subscriptionPayments.dodoCustomerId)))
      .orderBy(desc(subscriptionPayments.createdAt))
      .limit(1);

    return legacyPayment?.dodoCustomerId ?? null;
  }

  async function upsertUserSubscriptionWith(executor: PlatformDbExecutor, input: UpsertUserSubscriptionInput) {
    const status = normalizeSubscriptionStatus(input.status);
    const providerCustomerId = input.providerCustomerId ?? input.dodoCustomerId ?? null;
    const providerSubscriptionId = input.providerSubscriptionId ?? input.dodoSubscriptionId;
    const providerEventAt = input.providerEventAt;
    const values = {
      userId: input.userId,
      planKey: input.planKey,
      providerCustomerId,
      providerSubscriptionId,
      dodoCustomerId: providerCustomerId,
      dodoSubscriptionId: providerSubscriptionId,
      status,
      currentPeriodStart: input.currentPeriodStart ?? null,
      currentPeriodEnd: input.currentPeriodEnd ?? null,
      gracePeriodEnd: status === "past_due" ? input.gracePeriodEnd ?? null : null,
      cancelAtPeriodEnd: input.cancelAtPeriodEnd ?? false,
      providerEventAt,
      updatedAt: new Date(),
    };

    const [subscription] = await executor
      .insert(userSubscriptions)
      .values(values)
      .onConflictDoUpdate({
        target: userSubscriptions.providerSubscriptionId,
        set: {
          ...values,
          // Dodo's general subscription snapshots can omit a deadline supplied by
          // its past_due event. Preserve that deadline until recovery clears it.
          gracePeriodEnd: status === "past_due" && input.gracePeriodEnd === undefined
            ? userSubscriptions.gracePeriodEnd : values.gracePeriodEnd,
        },
        setWhere: or(
          lt(userSubscriptions.providerEventAt, providerEventAt),
          and(
            eq(userSubscriptions.providerEventAt, providerEventAt),
            inArray(userSubscriptions.status, statusesNoMoreRestrictiveThan(status)),
          ),
        ),
      })
      .returning();

    return subscription ?? null;
  }

  async function recordSubscriptionEventWith(executor: PlatformDbExecutor, input: RecordSubscriptionEventInput) {
    await executor
      .insert(subscriptionEvents)
      .values({
        userId: input.userId ?? null,
        providerSubscriptionId: input.providerSubscriptionId ?? input.dodoSubscriptionId ?? null,
        dodoSubscriptionId: input.providerSubscriptionId ?? input.dodoSubscriptionId ?? null,
        eventType: input.eventType,
        status: input.status ? normalizeSubscriptionStatus(input.status) : null,
        providerEventAt: input.providerEventAt ?? null,
        payload: redactLogValue(input.payload) ?? null,
      })
      .onConflictDoNothing();
  }

  /**
   * The audit row and the subscription row must move together: a replayed event would
   * otherwise duplicate the audit trail, and a failed upsert would leave the audit log
   * claiming a status that was never applied.
   */
  async function applySubscriptionWebhookEvent(input: {
    event: RecordSubscriptionEventInput;
    subscription: UpsertUserSubscriptionInput;
  }) {
    return deps.db.transaction(async (tx) => {
      await recordSubscriptionEventWith(tx, input.event);
      return upsertUserSubscriptionWith(tx, input.subscription);
    });
  }

  async function upsertUserSubscription(input: UpsertUserSubscriptionInput) {
    return upsertUserSubscriptionWith(deps.db, input);
  }

  async function recordSubscriptionEvent(input: RecordSubscriptionEventInput) {
    await recordSubscriptionEventWith(deps.db, input);
  }

  async function listSubscriptions(limit = 20, offset = 0, searchEmail?: string) {
    const normalizedLimit = normalizeLimit(limit, 100);
    const normalizedOffset = normalizeOffset(offset);
    const normalizedSearchEmail = normalizeSearchEmail(searchEmail);
    const whereCondition = normalizedSearchEmail ? ilike(user.email, `%${escapeLikePattern(normalizedSearchEmail)}%`) : undefined;

    const [subscriptions, totalCountResult] = await Promise.all([
      deps.db
        .select({
          id: userSubscriptions.id,
          userId: userSubscriptions.userId,
          planKey: userSubscriptions.planKey,
          providerCustomerId: userSubscriptions.providerCustomerId,
          providerSubscriptionId: userSubscriptions.providerSubscriptionId,
          dodoCustomerId: userSubscriptions.dodoCustomerId,
          dodoSubscriptionId: userSubscriptions.dodoSubscriptionId,
          status: userSubscriptions.status,
          currentPeriodStart: userSubscriptions.currentPeriodStart,
          currentPeriodEnd: userSubscriptions.currentPeriodEnd,
          gracePeriodEnd: userSubscriptions.gracePeriodEnd,
          cancelAtPeriodEnd: userSubscriptions.cancelAtPeriodEnd,
          createdAt: userSubscriptions.createdAt,
          updatedAt: userSubscriptions.updatedAt,
          userName: user.name,
          userEmail: user.email,
        })
        .from(userSubscriptions)
        .innerJoin(user, eq(userSubscriptions.userId, user.id))
        .where(whereCondition)
        .orderBy(desc(userSubscriptions.createdAt))
        .limit(normalizedLimit)
        .offset(normalizedOffset),
      deps.db
        .select({ count: sql<number>`COUNT(*)` })
        .from(userSubscriptions)
        .innerJoin(user, eq(userSubscriptions.userId, user.id))
        .where(whereCondition),
    ]);

    const total = totalCountResult[0]?.count ?? 0;
    return {
      subscriptions,
      total,
      hasMore: normalizedOffset + normalizedLimit < total,
    };
  }

  async function getSubscriptionStats() {
    const subscriptions = await deps.db
      .select({
        planKey: userSubscriptions.planKey,
        status: userSubscriptions.status,
        currentPeriodEnd: userSubscriptions.currentPeriodEnd,
          gracePeriodEnd: userSubscriptions.gracePeriodEnd,
      })
      .from(userSubscriptions);
    const recurringRevenue = calculateSubscriptionRecurringRevenue(subscriptions);

    return {
      totalSubscriptions: subscriptions.length,
      activeSubscriptions: subscriptions.filter((item: { status: SubscriptionStatus }) => item.status === "active").length,
      trialingSubscriptions: subscriptions.filter((item: { status: SubscriptionStatus }) => item.status === "trialing").length,
      pastDueSubscriptions: subscriptions.filter((item: { status: SubscriptionStatus }) => item.status === "past_due").length,
      canceledSubscriptions: subscriptions.filter((item: { status: SubscriptionStatus }) => item.status === "canceled").length,
      ...recurringRevenue,
    };
  }

  async function getSubscriptionFinanceSummary() {
    const [localPayments, providerPayments, providerSubscriptions] = await Promise.all([
      deps.db
        .select({
          paymentId: subscriptionPayments.paymentId,
          providerSubscriptionId: subscriptionPayments.providerSubscriptionId,
          dodoSubscriptionId: subscriptionPayments.dodoSubscriptionId,
          paymentStatus: subscriptionPayments.paymentStatus,
          priceInclVat: subscriptionPayments.priceInclVat,
          currency: subscriptionPayments.currency,
        })
        .from(subscriptionPayments),
      deps.paymentProvider?.finance?.listPayments?.({ pageSize: 100 }).catch(() => null) ?? Promise.resolve(null),
      deps.paymentProvider?.finance?.listSubscriptions?.({ pageSize: 100 }).catch(() => null) ?? Promise.resolve(null),
    ]);

    const localPaymentIds = new Set(localPayments.map((payment: { paymentId: string }) => payment.paymentId));
    const localSubscriptionIds = new Set(
      localPayments
        .map((payment: { providerSubscriptionId?: string | null; dodoSubscriptionId?: string | null }) => payment.providerSubscriptionId ?? payment.dodoSubscriptionId)
        .filter((id: string | null | undefined): id is string => typeof id === "string" && id.length > 0),
    );
    const primaryCurrency = localPayments.find((payment: { currency?: string | null }) => payment.currency)?.currency ?? "EUR";

    const totals = localPayments.reduce<{
      grossRevenue: number;
      refundedRevenue: number;
      completedPayments: number;
      refundedPayments: number;
      failedPayments: number;
      pendingPayments: number;
    }>((summary, payment) => {
      if (payment.paymentStatus === "completed") {
        summary.completedPayments += 1;
        summary.grossRevenue += Number(payment.priceInclVat ?? 0);
      } else if (payment.paymentStatus === "refunded") {
        summary.refundedPayments += 1;
        summary.refundedRevenue += Number(payment.priceInclVat ?? 0);
      } else if (payment.paymentStatus === "failed") {
        summary.failedPayments += 1;
      } else if (payment.paymentStatus === "pending") {
        summary.pendingPayments += 1;
      }

      return summary;
    }, {
      grossRevenue: 0,
      refundedRevenue: 0,
      completedPayments: 0,
      refundedPayments: 0,
      failedPayments: 0,
      pendingPayments: 0,
    });

    const providerPaymentItems = providerPayments?.items ?? [];
    const providerSubscriptionItems = providerSubscriptions?.items ?? [];
    const unmatchedProviderPayments = providerPaymentItems.filter((payment) => !localPaymentIds.has(payment.paymentId)).length;
    const unmatchedProviderSubscriptions = providerSubscriptionItems.filter((subscription) => !localSubscriptionIds.has(subscription.subscriptionId)).length;

    return {
      currency: primaryCurrency,
      grossRevenue: totals.grossRevenue / 100,
      refundedRevenue: totals.refundedRevenue / 100,
      netRevenue: (totals.grossRevenue - totals.refundedRevenue) / 100,
      totalPayments: localPayments.length,
      completedPayments: totals.completedPayments,
      refundedPayments: totals.refundedPayments,
      failedPayments: totals.failedPayments,
      pendingPayments: totals.pendingPayments,
      providerFinanceAvailable: Boolean(providerPayments && providerSubscriptions),
      providerPaymentsChecked: providerPaymentItems.length,
      providerSubscriptionsChecked: providerSubscriptionItems.length,
      unmatchedProviderPayments,
      unmatchedProviderSubscriptions,
    };
  }

  async function getPlanDistribution() {
    const rows = await deps.db
      .select({
        planKey: userSubscriptions.planKey,
        count: sql<number>`COUNT(*)`,
      })
      .from(userSubscriptions)
      .groupBy(userSubscriptions.planKey);

    return rows.map((row: { planKey: string; count: number | string | bigint }) => ({
      planKey: row.planKey,
      count: Number(row.count),
    }));
  }

  async function listSubscriptionEvents(limit = 50) {
    const normalizedLimit = normalizeLimit(limit, 100);

    return deps.db
      .select({
        id: subscriptionEvents.id,
        userId: subscriptionEvents.userId,
        providerSubscriptionId: subscriptionEvents.providerSubscriptionId,
        dodoSubscriptionId: subscriptionEvents.dodoSubscriptionId,
        eventType: subscriptionEvents.eventType,
        status: subscriptionEvents.status,
        createdAt: subscriptionEvents.createdAt,
      })
      .from(subscriptionEvents)
      .orderBy(desc(subscriptionEvents.createdAt))
      .limit(normalizedLimit);
  }

  return {
    getUserSubscription,
    recordSubscriptionPayment,
    recordSubscriptionPaymentReversal,
    listUserSubscriptionPayments,
    listSubscriptionPayments,
    downloadSubscriptionInvoice,
    createSubscriptionRefund,
    recordRefundState,
    getLatestProviderCustomerId,
    resolveSubscriptionProduct,
    getLatestDodoCustomerId: getLatestProviderCustomerId,
    upsertUserSubscription,
    recordSubscriptionEvent,
    applySubscriptionWebhookEvent,
    listSubscriptions,
    getSubscriptionStats,
    getSubscriptionFinanceSummary,
    getPlanDistribution,
    listSubscriptionEvents,
  };
}

import { z } from "zod";

import type { SubscriptionStatus } from "@platform/platform-db";

import { subscriptionPlanForProductId, subscriptionPlans } from "../../config/billing";
import {
  normalizeSubscriptionStatus,
  subscriptionConfersAccess,
  SUBSCRIPTION_DUNNING_GRACE_MS,
  type RecordSubscriptionEventInput,
  type UpsertUserSubscriptionInput,
} from "./subscription-service";

const subscriptionWebhookEventTypes = [
  "subscription.active",
  "subscription.renewed",
  "subscription.cancelled",
  "subscription.failed",
  "subscription.expired",
  "subscription.on_hold",
  "subscription.past_due",
  "subscription.paused",
  "subscription.unpaused",
  "subscription.update_payment_method",
  "subscription.plan_changed",
  "subscription.updated",
] as const;

type SubscriptionWebhookEventType = typeof subscriptionWebhookEventTypes[number];

const subscriptionWebhookSchema = z.object({
  event_type: z.enum(subscriptionWebhookEventTypes),
  data: z.object({
    subscription_id: z.string().min(1),
    product_id: z.string().min(1),
    status: z.string().min(1),
    customer: z.object({
      customer_id: z.string().min(1).optional(),
    }).passthrough().optional(),
    metadata: z.record(z.string(), z.string()).optional().nullable(),
    previous_billing_date: z.string().optional().nullable(),
    next_billing_date: z.string().optional().nullable(),
    past_due_ends_at: z.string().datetime({ offset: true }).optional().nullable(),
    cancel_at_next_billing_date: z.boolean().optional(),
  }).passthrough(),
});

export type SubscriptionWebhookDeps = {
  subscriptions: {
    recordSubscriptionEvent: (input: RecordSubscriptionEventInput) => Promise<void>;
    applySubscriptionWebhookEvent: (input: {
      event: RecordSubscriptionEventInput;
      subscription: UpsertUserSubscriptionInput;
    }) => Promise<{ gracePeriodEnd?: Date | null } | null>;
  };
  notifications?: {
    subscriptionCanceled: (userId: string, endDate: string) => Promise<unknown>;
    subscriptionRenewed: (userId: string, planName: string, amount: string) => Promise<unknown>;
    subscriptionPaymentFailed: (userId: string, accessUntil: string) => Promise<unknown>;
    subscriptionInactive: (userId: string) => Promise<unknown>;
  };
};

export function isProviderSubscriptionWebhookEvent(eventType: string): eventType is SubscriptionWebhookEventType {
  return subscriptionWebhookEventTypes.includes(eventType as SubscriptionWebhookEventType);
}

export const isDodoSubscriptionWebhookEvent = isProviderSubscriptionWebhookEvent;

export function getSubscriptionWebhookStatus(eventType: SubscriptionWebhookEventType, payloadStatus: string) {
  // Dodo sends current resource state at delivery, even when retrying an old
  // event type. The type is an audit trigger, not the current subscription status.
  void eventType;
  return normalizeSubscriptionStatus(payloadStatus);
}

function parseDate(value: string | null | undefined) {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("Invalid subscription date");
  return date;
}

/**
 * See `subscriptionPlanForProductId`: the billed product wins, metadata is the last resort.
 */
function resolvePlanKey(productId: string, metadata: Record<string, string> | null | undefined) {
  const plan = subscriptionPlanForProductId(productId);

  if (plan) {
    return plan.key;
  }

  const fallbackKey = metadata?.planKey;
  return productId ? null : fallbackKey && subscriptionPlans.some((entry) => entry.key === fallbackKey) ? fallbackKey : null;
}

function isoDay(value: Date) {
  return value.toISOString().slice(0, 10);
}

/**
 * Dunning is only worth as much as the warning that precedes it. `failed`, `on_hold` and
 * `expired` each time-box or end paid access, so each one owes the customer a message; the
 * deadline quoted for a failed charge is the same `SUBSCRIPTION_DUNNING_GRACE_MS` the
 * entitlement predicate enforces, so the copy cannot drift from the behaviour.
 *
 * Best-effort: the subscription row is already committed, and a notification the user never
 * receives must not turn a processed webhook into a provider retry.
 */
async function notifySubscriptionChange(
  notifications: NonNullable<SubscriptionWebhookDeps["notifications"]>,
  eventType: SubscriptionWebhookEventType,
  subscription: {
    userId: string;
    planKey: string;
    status: SubscriptionStatus;
    currentPeriodEnd: Date | null;
    gracePeriodEnd: Date | null;
  },
  now: Date,
) {
  if (eventType === "subscription.renewed") {
    const plan = subscriptionPlans.find((entry) => entry.key === subscription.planKey);

    if (!plan) {
      return;
    }

    const amount = new Intl.NumberFormat("en", { style: "currency", currency: plan.currency })
      .format(plan.price / 100);
    await notifications.subscriptionRenewed(subscription.userId, plan.key, amount).catch(() => undefined);
    return;
  }

  const periodEnd = subscription.currentPeriodEnd;
  const keepsAccess = subscriptionConfersAccess(subscription, now);

  if (eventType === "subscription.cancelled" && subscription.status === "canceled") {
    await (keepsAccess && periodEnd
      ? notifications.subscriptionCanceled(subscription.userId, isoDay(periodEnd))
      : notifications.subscriptionInactive(subscription.userId)).catch(() => undefined);
    return;
  }

  if ((eventType === "subscription.failed" || eventType === "subscription.past_due") && subscription.status === "past_due") {
    const accessUntil = subscription.gracePeriodEnd ?? (periodEnd ? new Date(periodEnd.getTime() + SUBSCRIPTION_DUNNING_GRACE_MS) : null);
    await (keepsAccess && accessUntil
      ? notifications.subscriptionPaymentFailed(
          subscription.userId,
          isoDay(accessUntil),
        )
      : notifications.subscriptionInactive(subscription.userId)).catch(() => undefined);
    return;
  }

  if ((eventType === "subscription.on_hold" || eventType === "subscription.paused" || eventType === "subscription.expired") && !keepsAccess) {
    await notifications.subscriptionInactive(subscription.userId).catch(() => undefined);
  }
}

/**
 * An event the provider did not sign a timestamp for cannot be ordered against stored state, so
 * it is refused rather than applied with a substituted clock that would always win.
 */
function refusalReason(input: {
  userId: string | null;
  planKey: string | null;
  eventTimestamp: Date | null;
  productId: string;
}) {
  if (!input.eventTimestamp) {
    return "Subscription webhook has no verified event timestamp to order it by";
  }

  if (!input.userId) {
    return "Subscription webhook is missing user metadata";
  }

  return `Subscription webhook references an unknown plan for product ${input.productId}`;
}

export function createSubscriptionWebhookHandler(deps: SubscriptionWebhookDeps) {
  return async function handleSubscriptionWebhook(payload: unknown, context: { eventTimestamp: Date | null }) {
    const parsed = subscriptionWebhookSchema.parse(payload);
    const data = parsed.data;
    const status = getSubscriptionWebhookStatus(parsed.event_type, data.status);
    const userId = data.metadata?.userId ?? null;
    const planKey = resolvePlanKey(data.product_id, data.metadata);
    const eventTimestamp = context.eventTimestamp;
    const event: RecordSubscriptionEventInput = {
      userId,
      providerSubscriptionId: data.subscription_id,
      eventType: parsed.event_type,
      status,
      providerEventAt: eventTimestamp,
      payload,
    };

    if (!userId || !planKey || !eventTimestamp) {
      await deps.subscriptions.recordSubscriptionEvent(event);
      throw new Error(refusalReason({ userId, planKey, eventTimestamp, productId: data.product_id }));
    }

    const currentPeriodEnd = parseDate(data.next_billing_date);
    const gracePeriodEnd = status === "past_due"
      ? data.past_due_ends_at == null ? undefined : parseDate(data.past_due_ends_at)
      : null;

    const applied = await deps.subscriptions.applySubscriptionWebhookEvent({
      event,
      subscription: {
        userId,
        planKey,
        providerCustomerId: data.customer?.customer_id ?? null,
        providerSubscriptionId: data.subscription_id,
        dodoSubscriptionId: data.subscription_id,
        status,
        currentPeriodStart: parseDate(data.previous_billing_date),
        currentPeriodEnd,
        gracePeriodEnd,
        cancelAtPeriodEnd: data.cancel_at_next_billing_date ?? false,
        providerEventAt: eventTimestamp,
      },
    });

    if (applied && deps.notifications) {
      await notifySubscriptionChange(
        deps.notifications,
        parsed.event_type,
        { userId, planKey, status, currentPeriodEnd, gracePeriodEnd: applied.gracePeriodEnd ?? gracePeriodEnd ?? null },
        eventTimestamp,
      );
    }
  };
}

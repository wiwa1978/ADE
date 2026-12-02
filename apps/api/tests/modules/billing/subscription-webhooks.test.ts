import "../../support/mock-billing-catalog";
import { describe, expect, it, vi } from "vitest";

import {
  createSubscriptionWebhookHandler,
  getSubscriptionWebhookStatus,
  isProviderSubscriptionWebhookEvent,
} from "../../../src/modules/billing/subscription-webhooks";

const monthlyProductId = "pdt_Fixture4";
const yearlyProductId = "pdt_Fixture5";

function subscriptionDeps() {
  const recordSubscriptionEvent = vi.fn().mockResolvedValue(undefined);
  const applySubscriptionWebhookEvent = vi.fn().mockResolvedValue({ id: "us_1" });
  const notifications = {
    subscriptionCanceled: vi.fn().mockResolvedValue(undefined),
    subscriptionRenewed: vi.fn().mockResolvedValue(undefined),
    subscriptionPaymentFailed: vi.fn().mockResolvedValue(undefined),
    subscriptionInactive: vi.fn().mockResolvedValue(undefined),
  };

  return {
    recordSubscriptionEvent,
    applySubscriptionWebhookEvent,
    notifications,
    handler: createSubscriptionWebhookHandler({
      subscriptions: { recordSubscriptionEvent, applySubscriptionWebhookEvent },
      notifications,
    }),
  };
}

function webhookPayload(overrides: {
  eventType?: string;
  productId?: string;
  status?: string;
  metadata?: Record<string, string> | null;
  nextBillingDate?: string | null;
  cancelAtNextBillingDate?: boolean;
} = {}) {
  return {
    event_type: overrides.eventType ?? "subscription.active",
    data: {
      subscription_id: "sub_123",
      product_id: overrides.productId ?? monthlyProductId,
      status: overrides.status ?? "active",
      customer: { customer_id: "cus_123" },
      metadata: overrides.metadata === undefined
        ? { userId: "user-1", planKey: "ProMonthly" }
        : overrides.metadata,
      previous_billing_date: "2026-04-01T00:00:00.000Z",
      next_billing_date: overrides.nextBillingDate === undefined
        ? "2026-05-01T00:00:00.000Z"
        : overrides.nextBillingDate,
      cancel_at_next_billing_date: overrides.cancelAtNextBillingDate ?? false,
    },
  };
}

describe("subscription webhooks", () => {
  it("uses the provider grace deadline in access notifications", async () => {
    const deps = subscriptionDeps();
    const payload = webhookPayload({ eventType: "subscription.past_due", status: "past_due", nextBillingDate: "2026-04-01T00:00:00Z" });
    await deps.handler({ ...payload, data: { ...payload.data, past_due_ends_at: "2026-04-20T00:00:00Z" } }, { eventTimestamp: new Date("2026-04-15") });
    expect(deps.applySubscriptionWebhookEvent).toHaveBeenCalledWith(expect.objectContaining({ subscription: expect.objectContaining({ gracePeriodEnd: new Date("2026-04-20"), status: "past_due" }) }));
    expect(deps.notifications.subscriptionPaymentFailed).toHaveBeenCalledWith("user-1", "2026-04-20");
  });
  it("rejects malformed provider grace dates", async () => {
    const deps = subscriptionDeps();
    const payload = webhookPayload({ eventType: "subscription.past_due", status: "past_due" });
    await expect(deps.handler({ ...payload, data: { ...payload.data, past_due_ends_at: "tomorrow" } }, { eventTimestamp: new Date() })).rejects.toThrow();
    expect(deps.applySubscriptionWebhookEvent).not.toHaveBeenCalled();
  });

  it.each(["subscription.failed", "subscription.on_hold", "subscription.expired"] as const)(
    "uses current active state when an old %s event is redelivered", async (eventType) => {
      const deps = subscriptionDeps();
      await deps.handler(webhookPayload({ eventType, status: "active" }), { eventTimestamp: new Date("2026-04-15") });
      expect(deps.applySubscriptionWebhookEvent).toHaveBeenCalledWith(expect.objectContaining({
        subscription: expect.objectContaining({ status: "active" }),
      }));
      expect(deps.notifications.subscriptionInactive).not.toHaveBeenCalled();
      expect(deps.notifications.subscriptionPaymentFailed).not.toHaveBeenCalled();
    },
  );
  it("detects provider subscription events", () => {
    expect(isProviderSubscriptionWebhookEvent("subscription.active")).toBe(true);
    expect(isProviderSubscriptionWebhookEvent("payment.succeeded")).toBe(false);
  });

  it("maps provider subscription events to local statuses", () => {
    expect(getSubscriptionWebhookStatus("subscription.active", "active")).toBe("active");
    expect(getSubscriptionWebhookStatus("subscription.renewed", "active")).toBe("active");
    expect(getSubscriptionWebhookStatus("subscription.cancelled", "cancelled")).toBe("canceled");
    expect(getSubscriptionWebhookStatus("subscription.failed", "failed")).toBe("past_due");
    expect(getSubscriptionWebhookStatus("subscription.expired", "expired")).toBe("expired");
    expect(getSubscriptionWebhookStatus("subscription.on_hold", "on_hold")).toBe("paused");
  });

  it("applies the audit row and the subscription row as one unit", async () => {
    const deps = subscriptionDeps();
    const eventTimestamp = new Date("2026-04-01T00:00:05.000Z");

    await deps.handler(webhookPayload(), { eventTimestamp });

    expect(deps.recordSubscriptionEvent).not.toHaveBeenCalled();
    expect(deps.applySubscriptionWebhookEvent).toHaveBeenCalledWith({
      event: {
        userId: "user-1",
        providerSubscriptionId: "sub_123",
        eventType: "subscription.active",
        status: "active",
        providerEventAt: eventTimestamp,
        payload: expect.any(Object),
      },
      subscription: {
        userId: "user-1",
        planKey: "ProMonthly",
        providerCustomerId: "cus_123",
        providerSubscriptionId: "sub_123",
        dodoSubscriptionId: "sub_123",
        status: "active",
        currentPeriodStart: new Date("2026-04-01T00:00:00.000Z"),
        currentPeriodEnd: new Date("2026-05-01T00:00:00.000Z"),
        gracePeriodEnd: null,
        cancelAtPeriodEnd: false,
        providerEventAt: eventTimestamp,
      },
    });
  });

  // Regression: checkout metadata is written once and never re-derived, so a mid-cycle plan
  // change kept persisting the plan the customer is no longer billed for.
  it("resolves plan_changed from the billed product, not stale checkout metadata", async () => {
    const deps = subscriptionDeps();

    await deps.handler(
      webhookPayload({
        eventType: "subscription.plan_changed",
        productId: yearlyProductId,
        metadata: { userId: "user-1", planKey: "ProMonthly" },
      }),
      { eventTimestamp: new Date("2026-04-15T00:00:00.000Z") },
    );

    const applied = deps.applySubscriptionWebhookEvent.mock.calls[0]![0];
    expect(applied.subscription.planKey).toBe("ProYearly");
  });

  it("rejects an event whose plan cannot be resolved to a known plan", async () => {
    const deps = subscriptionDeps();

    await expect(deps.handler(
      webhookPayload({
        eventType: "subscription.plan_changed",
        productId: "pdt_not_in_catalog",
        metadata: { userId: "user-1", planKey: "enterprise" },
      }),
      { eventTimestamp: new Date("2026-04-15T00:00:00.000Z") },
    )).rejects.toThrow(/unknown plan/);

    expect(deps.applySubscriptionWebhookEvent).not.toHaveBeenCalled();
    expect(deps.recordSubscriptionEvent).toHaveBeenCalledWith(expect.objectContaining({
      eventType: "subscription.plan_changed",
    }));
  });

  // A provider that signed no timestamp leaves the event unorderable, and the ordering guard used
  // to paper over that with the local clock — which made every such event the newest one.
  it("refuses an event the provider signed no timestamp for, after auditing it", async () => {
    const deps = subscriptionDeps();

    await expect(deps.handler(webhookPayload(), { eventTimestamp: null }))
      .rejects.toThrow(/no verified event timestamp/);

    expect(deps.recordSubscriptionEvent).toHaveBeenCalledTimes(1);
    expect(deps.recordSubscriptionEvent.mock.calls[0]![0].providerEventAt).toBeNull();
    expect(deps.applySubscriptionWebhookEvent).not.toHaveBeenCalled();
  });

  // Regression: a failed charge revoked access on the very next request; the row must keep the
  // period end so the dunning grace in the entitlement predicate has something to measure.
  it("keeps the paid period on a failed charge so dunning grace applies", async () => {
    const deps = subscriptionDeps();

    await deps.handler(
      webhookPayload({ eventType: "subscription.failed", status: "failed" }),
      { eventTimestamp: new Date("2026-04-20T00:00:00.000Z") },
    );

    const applied = deps.applySubscriptionWebhookEvent.mock.calls[0]![0];
    expect(applied.subscription.status).toBe("past_due");
    expect(applied.subscription.currentPeriodEnd).toEqual(new Date("2026-05-01T00:00:00.000Z"));
  });

  // The date in the copy has to be the date the entitlement predicate will actually enforce:
  // period end plus the dunning grace, not the period end the invoice mentions.
  it("warns the user that a failed charge time-boxes access to the dunning deadline", async () => {
    const deps = subscriptionDeps();

    await deps.handler(
      webhookPayload({ eventType: "subscription.failed", status: "failed" }),
      { eventTimestamp: new Date("2026-04-20T00:00:00.000Z") },
    );

    expect(deps.notifications.subscriptionPaymentFailed).toHaveBeenCalledWith("user-1", "2026-05-04");
    expect(deps.notifications.subscriptionInactive).not.toHaveBeenCalled();
  });

  it("tells the user access has stopped when the grace window is already spent", async () => {
    const deps = subscriptionDeps();

    await deps.handler(
      webhookPayload({
        eventType: "subscription.failed",
        status: "failed",
        nextBillingDate: "2026-04-01T00:00:00.000Z",
      }),
      { eventTimestamp: new Date("2026-04-20T00:00:00.000Z") },
    );

    expect(deps.notifications.subscriptionInactive).toHaveBeenCalledWith("user-1");
    expect(deps.notifications.subscriptionPaymentFailed).not.toHaveBeenCalled();
  });

  it("holds an on_hold subscription immediately rather than granting a grace", async () => {
    const deps = subscriptionDeps();

    await deps.handler(
      webhookPayload({ eventType: "subscription.on_hold", status: "on_hold" }),
      { eventTimestamp: new Date("2026-04-20T00:00:00.000Z") },
    );

    const applied = deps.applySubscriptionWebhookEvent.mock.calls[0]![0];
    expect(applied.subscription.status).toBe("paused");
  });

  it("tells the user when a hold or an expiry removes access", async () => {
    for (const eventType of ["subscription.on_hold", "subscription.expired"] as const) {
      const deps = subscriptionDeps();

      await deps.handler(
        webhookPayload({ eventType, status: eventType.slice("subscription.".length) }),
        { eventTimestamp: new Date("2026-04-20T00:00:00.000Z") },
      );

      expect(deps.notifications.subscriptionInactive).toHaveBeenCalledWith("user-1");
    }
  });

  it("tells the user when a cancellation takes effect", async () => {
    const deps = subscriptionDeps();

    await deps.handler(
      webhookPayload({
        eventType: "subscription.cancelled",
        status: "cancelled",
        cancelAtNextBillingDate: true,
      }),
      { eventTimestamp: new Date("2026-04-20T00:00:00.000Z") },
    );

    expect(deps.notifications.subscriptionCanceled).toHaveBeenCalledWith("user-1", "2026-05-01");
    expect(deps.notifications.subscriptionRenewed).not.toHaveBeenCalled();
  });

  // The UX promises "access until the period end"; an immediate cancellation has no such date and
  // must not be announced with one.
  it("announces an immediate cancellation as inactive rather than dated", async () => {
    const deps = subscriptionDeps();

    await deps.handler(
      webhookPayload({
        eventType: "subscription.cancelled",
        status: "cancelled",
        nextBillingDate: null,
      }),
      { eventTimestamp: new Date("2026-04-20T00:00:00.000Z") },
    );

    expect(deps.notifications.subscriptionInactive).toHaveBeenCalledWith("user-1");
    expect(deps.notifications.subscriptionCanceled).not.toHaveBeenCalled();
  });

  it("tells the user when a subscription renews", async () => {
    const deps = subscriptionDeps();

    await deps.handler(
      webhookPayload({ eventType: "subscription.renewed" }),
      { eventTimestamp: new Date("2026-05-01T00:00:00.000Z") },
    );

    expect(deps.notifications.subscriptionRenewed).toHaveBeenCalledWith("user-1", "ProMonthly", "€7.99");
    expect(deps.notifications.subscriptionCanceled).not.toHaveBeenCalled();
  });

  // A replayed stale event is rejected by the upsert's ordering guard, which returns no row;
  // notifying from it would tell a live subscriber their subscription had been canceled.
  it("stays silent when a stale event does not overwrite newer state", async () => {
    const deps = subscriptionDeps();
    deps.applySubscriptionWebhookEvent.mockResolvedValue(null);

    await deps.handler(
      webhookPayload({ eventType: "subscription.cancelled", status: "cancelled" }),
      { eventTimestamp: new Date("2026-04-01T00:00:00.000Z") },
    );

    expect(deps.applySubscriptionWebhookEvent).toHaveBeenCalledTimes(1);
    expect(deps.notifications.subscriptionCanceled).not.toHaveBeenCalled();
  });

  it("rejects an event with no user metadata after auditing it", async () => {
    const deps = subscriptionDeps();

    await expect(deps.handler(
      webhookPayload({ metadata: null }),
      { eventTimestamp: new Date("2026-04-01T00:00:00.000Z") },
    )).rejects.toThrow(/missing user metadata/);

    expect(deps.recordSubscriptionEvent).toHaveBeenCalledTimes(1);
    expect(deps.applySubscriptionWebhookEvent).not.toHaveBeenCalled();
  });
});

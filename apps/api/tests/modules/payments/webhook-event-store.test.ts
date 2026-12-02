import { describe, expect, it, vi } from "vitest";

import { mapDodoEvent } from "@platform/payments-core";
import { paymentWebhookEvents, type PlatformDb } from "@platform/platform-db";

import { createPaymentWebhookEventStore } from "../../../src/modules/payments/webhook-event-store";

describe("createPaymentWebhookEventStore", () => {
  it("claims new webhook events", async () => {
    const returning = vi.fn().mockResolvedValue([{ id: "row-1" }]);
    const onConflictDoNothing = vi.fn().mockReturnValue({ returning });
    const values = vi.fn().mockReturnValue({ onConflictDoNothing });
    const db = {
      insert: vi.fn().mockReturnValue({ values }),
    };
    const store = createPaymentWebhookEventStore({ db } as any);

    const result = await store.claim({
      provider: "dodo",
      providerEventId: "evt_1",
      eventType: "payment.succeeded",
      paymentId: "pay_1",
      signatureTimestamp: new Date("2026-04-26T12:00:00Z"),
      sanitizedPayload: { id: "evt_1", data: { payment_id: "pay_1" } },
      requestId: "req_1",
      correlationId: "corr_1",
    });

    expect(result).toEqual({ claimed: true });
    expect(db.insert).toHaveBeenCalledWith(paymentWebhookEvents);
    expect(values).toHaveBeenCalledWith(expect.objectContaining({
      provider: "dodo",
      providerEventId: "evt_1",
      processingStatus: "processing",
      sanitizedPayload: { id: "evt_1", data: { payment_id: "pay_1" } },
      requestId: "req_1",
      correlationId: "corr_1",
    }));
    expect(onConflictDoNothing).toHaveBeenCalledWith({
      target: [paymentWebhookEvents.provider, paymentWebhookEvents.providerEventId],
    });
  });

  it("does not claim already processed events", async () => {
    const db = {
      insert: vi.fn().mockReturnValue({
        values: vi.fn().mockReturnValue({
          onConflictDoNothing: vi.fn().mockReturnValue({
            returning: vi.fn().mockResolvedValue([]),
          }),
        }),
      }),
      query: {
        paymentWebhookEvents: {
          findFirst: vi.fn().mockResolvedValue({ processingStatus: "processed" }),
        },
      },
      update: vi.fn(),
    };
    const store = createPaymentWebhookEventStore({ db } as any);

    await expect(
      store.claim({ provider: "dodo", providerEventId: "evt_1", eventType: "payment.succeeded", paymentId: "pay_1" }),
    ).resolves.toEqual({ claimed: false, status: "processed" });
    expect(db.update).not.toHaveBeenCalled();
  });

  it("reclaims failed events for retry", async () => {
    const updateReturning = vi.fn().mockResolvedValue([{ id: "row-1" }]);
    const db = {
      insert: vi.fn().mockReturnValue({
        values: vi.fn().mockReturnValue({
          onConflictDoNothing: vi.fn().mockReturnValue({
            returning: vi.fn().mockResolvedValue([]),
          }),
        }),
      }),
      query: {
        paymentWebhookEvents: {
          findFirst: vi.fn().mockResolvedValue({ processingStatus: "failed" }),
        },
      },
      update: vi.fn().mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({ returning: updateReturning }),
        }),
      }),
    };
    const store = createPaymentWebhookEventStore({ db } as any);

    await expect(
      store.claim({
        provider: "dodo",
        providerEventId: "evt_1",
        eventType: "payment.succeeded",
        paymentId: "pay_1",
        sanitizedPayload: { id: "evt_1" },
        requestId: "req_2",
        correlationId: "corr_2",
      }),
    ).resolves.toEqual({ claimed: true });
    expect(db.update).toHaveBeenCalledWith(paymentWebhookEvents);
    expect(db.update().set).toHaveBeenCalledWith(expect.objectContaining({
      sanitizedPayload: { id: "evt_1" },
      requestId: "req_2",
      correlationId: "corr_2",
      durationMs: null,
    }));
  });

  it("marks processed events with duration", async () => {
    const set = vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) });
    const db = {
      update: vi.fn().mockReturnValue({ set }),
    };
    const store = createPaymentWebhookEventStore({ db } as any);

    await store.markProcessed({ provider: "dodo", providerEventId: "evt_1", durationMs: 42 });

    expect(set).toHaveBeenCalledWith(expect.objectContaining({
      processingStatus: "processed",
      durationMs: 42,
    }));
  });

  it("marks failed events with sanitized error details and duration", async () => {
    const set = vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) });
    const db = {
      update: vi.fn().mockReturnValue({ set }),
    };
    const store = createPaymentWebhookEventStore({ db } as any);
    const error = new Error("provider exploded");
    error.stack = "Error: provider exploded\n    at handler (/app/src/payment.ts:10:5)";
    (error as Error & { code: string; status: number; secret: string }).code = "provider_error";
    (error as Error & { code: string; status: number; secret: string }).status = 503;
    (error as Error & { code: string; status: number; secret: string }).secret = "sk_live_secret";

    await store.markFailed({ provider: "dodo", providerEventId: "evt_1", error, durationMs: 87 });

    expect(set).toHaveBeenCalledWith(expect.objectContaining({
      processingStatus: "failed",
      durationMs: 87,
      errorDetails: {
        name: "Error",
        message: "provider exploded",
        code: "provider_error",
        status: 503,
        stack: "Error: provider exploded\n    at handler (/app/src/payment.ts:10:5)",
      },
    }));
  });

  it("sanitizes sensitive payload fields before storage", async () => {
    const returning = vi.fn().mockResolvedValue([{ id: "row-1" }]);
    const onConflictDoNothing = vi.fn().mockReturnValue({ returning });
    const values = vi.fn().mockReturnValue({ onConflictDoNothing });
    const db = {
      insert: vi.fn().mockReturnValue({ values }),
    };
    const store = createPaymentWebhookEventStore({ db } as any);

    await store.claim({
      provider: "dodo",
      providerEventId: "evt_1",
      eventType: "payment.succeeded",
      paymentId: "pay_1",
      sanitizedPayload: {
        id: "evt_1",
        customer_email: "buyer@example.com",
        token: "tok_secret",
        nested: { authorization: "Bearer secret", keep: "safe" },
      },
    });

    expect(values).toHaveBeenCalledWith(expect.objectContaining({
      sanitizedPayload: {
        id: "evt_1",
        customer_email: "[redacted]",
        token: "[redacted]",
        nested: { authorization: "[redacted]", keep: "safe" },
      },
    }));
  });

  it("stores a payload that webhook recovery can still map after redaction", async () => {
    // Recovery replays the *stored* payload, so sanitization and the provider mapper share a
    // contract: whatever survives redaction must still parse. Requiring an RFC-valid
    // `customer.email` in the mapper silently broke this for every real payment event.
    const returning = vi.fn().mockResolvedValue([{ id: "row-1" }]);
    const values = vi.fn().mockReturnValue({
      onConflictDoNothing: vi.fn().mockReturnValue({ returning }),
    });
    const db = { insert: vi.fn().mockReturnValue({ values }) } as unknown as PlatformDb;
    const store = createPaymentWebhookEventStore({ db });

    await store.claim({
      provider: "dodo",
      providerEventId: "evt_replay",
      eventType: "payment.succeeded",
      paymentId: "pay_replay",
      sanitizedPayload: {
        event_id: "evt_replay",
        type: "payment.succeeded",
        data: {
          payment_id: "pay_replay",
          currency: "EUR",
          total_amount: 799,
          tax: 0,
          metadata: { userId: "user-1", planKey: "ProMonthly" },
          customer: { email: "buyer@example.com", customer_id: "cus_1" },
        },
      },
    });

    const stored = values.mock.calls[0]?.[0].sanitizedPayload;
    expect(stored).toMatchObject({ data: { customer: { email: "[redacted]" } } });

    const replayed = mapDodoEvent(stored);
    expect(replayed).toMatchObject({
      provider: "dodo",
      providerEventId: "evt_replay",
      paymentId: "pay_replay",
      eventType: "payment.succeeded",
    });
  });

  it("serializes Date values in sanitized payloads as ISO strings", async () => {
    const returning = vi.fn().mockResolvedValue([{ id: "row-1" }]);
    const values = vi.fn().mockReturnValue({
      onConflictDoNothing: vi.fn().mockReturnValue({ returning }),
    });
    const db = {
      insert: vi.fn().mockReturnValue({ values }),
    };
    const store = createPaymentWebhookEventStore({ db } as any);
    const timestamp = new Date("2026-08-04T12:00:00.000Z");

    await store.claim({
      provider: "dodo",
      providerEventId: "evt_date",
      eventType: "payment.succeeded",
      sanitizedPayload: { timestamp, nested: { createdAt: timestamp } },
    });

    expect(values).toHaveBeenCalledWith(expect.objectContaining({
      sanitizedPayload: {
        timestamp: "2026-08-04T12:00:00.000Z",
        nested: { createdAt: "2026-08-04T12:00:00.000Z" },
      },
    }));
  });
});

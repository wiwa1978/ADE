import "../support/mock-billing-catalog";
import { describe, expect, it, vi } from "vitest";
import { Webhook } from "standardwebhooks";
import { createPaymentsModule } from "@platform/payments-core";

describe("authenticated deployment webhook probe", () => {
  it("verifies the receiver without processing or storing a financial event", async () => {
    const secret = `whsec_${Buffer.from("probe-fixture-signing-key").toString("base64")}`;
    const onPaymentEvent = vi.fn();
    const claim = vi.fn();
    const module = createPaymentsModule({ dodoWebhookSecret: secret, onPaymentEvent, webhookEventStore: { claim, markFailed: vi.fn(), markProcessed: vi.fn() } });
    const body = JSON.stringify({ type: "platform.payment_webhook_probe" });
    const id = "probe-test"; const now = new Date();
    const headers = { "webhook-id": id, "webhook-timestamp": Math.floor(now.getTime() / 1000).toString(), "webhook-signature": new Webhook(secret).sign(id, now, body) };
    const verified = await module.router.request("/webhooks/dodo", { method: "POST", body, headers });
    expect(verified.status).toBe(200);
    expect(await verified.json()).toEqual({ success: true, data: { verified: true } });
    expect(onPaymentEvent).not.toHaveBeenCalled(); expect(claim).not.toHaveBeenCalled();
    const rejected = await module.router.request("/webhooks/dodo", { method: "POST", body, headers: { ...headers, "webhook-signature": "v1,invalid" } });
    expect(rejected.status).toBe(401);
    expect(onPaymentEvent).not.toHaveBeenCalled(); expect(claim).not.toHaveBeenCalled();
  });
});

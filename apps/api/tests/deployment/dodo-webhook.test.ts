import { describe, expect, it, vi } from "vitest";
import { Webhook } from "standardwebhooks";
import { verifyDodoWebhook } from "../../../../scripts/verify-dodo-webhook";

const url = "https://api.example.test/payments/webhooks/dodo";
const secret = `whsec_${Buffer.from("deployment-signing-key").toString("base64")}`;
function fixture(overrides = {}) {
  const client = { webhooks: { retrieve: vi.fn().mockResolvedValue({ url, disabled: true, filter_types: null, ...overrides }), retrieveSecret: vi.fn().mockResolvedValue({ secret }), update: vi.fn().mockResolvedValue({ url, disabled: false }) } };
  return { client, input: { client: client as unknown as Parameters<typeof verifyDodoWebhook>[0]["client"], id: "hook", url, secret, activate: true } };
}
describe("Dodo deployment wiring", () => {
  it("enables only after a correctly signed probe is acknowledged by the deployed app", async () => {
    const { client, input } = fixture();
    const request = vi.fn<typeof fetch>(async (_url, init) => {
      const headers = new Headers(init!.headers);
      expect(new Webhook(secret).verify(init!.body as string, { "webhook-id": headers.get("webhook-id")!, "webhook-timestamp": headers.get("webhook-timestamp")!, "webhook-signature": headers.get("webhook-signature")! })).toMatchObject({ type: "platform.payment_webhook_probe" });
      return Response.json({ success: true, data: { verified: true } });
    });
    await verifyDodoWebhook(input, request);
    expect(client.webhooks.update).toHaveBeenCalledWith("hook", { disabled: false });
  });
  it.each([{ url: "https://another-app.test/payments/webhooks/dodo" }, { filter_types: ["payment.succeeded"] }])("rejects wrong application routing or missing lifecycle events", async override => {
    const { client, input } = fixture(override);
    await expect(verifyDodoWebhook(input, vi.fn())).rejects.toThrow();
    expect(client.webhooks.update).not.toHaveBeenCalled();
  });
  it("rejects a mismatched provider signing secret before making a probe", async () => {
    const { client, input } = fixture();
    const request = vi.fn<typeof fetch>();
    await expect(verifyDodoWebhook({ ...input, secret: "wrong" }, request)).rejects.toThrow("signing keys differ");
    expect(request).not.toHaveBeenCalled();
    expect(client.webhooks.update).not.toHaveBeenCalled();
  });
  it("keeps delivery disabled when the deployed signing key is wrong", async () => {
    const { client, input } = fixture();
    await expect(verifyDodoWebhook(input, vi.fn<typeof fetch>().mockResolvedValue(Response.json({ success: false }, { status: 401 })))).rejects.toThrow("probe failed");
    expect(client.webhooks.update).not.toHaveBeenCalled();
  });
});

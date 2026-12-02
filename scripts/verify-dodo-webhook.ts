import { timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";
import { Webhook } from "standardwebhooks";
import DodoPayments from "dodopayments";

type Client = Pick<DodoPayments, "webhooks">;
export async function verifyDodoWebhook(input: { client: Client; id: string; url: string; secret: string; activate?: boolean }, request: typeof fetch = fetch) {
  const url = new URL(input.url);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/payments/webhooks/dodo" || url.search || url.hash) throw new Error("Expected the HTTPS Dodo receiver URL");
  const hook = await input.client.webhooks.retrieve(input.id);
  if (hook.url !== input.url) throw new Error("Provider webhook points to a different application URL");
  const required = ["payment.succeeded", "payment.failed", "payment.processing", "payment.cancelled", "subscription.updated", "subscription.active", "subscription.renewed", "subscription.plan_changed", "subscription.cancelled", "subscription.failed", "subscription.expired", "subscription.on_hold", "subscription.past_due", "subscription.paused", "subscription.unpaused", "refund.succeeded", "refund.failed", "dispute.lost", "dispute.accepted"];
  required.push("subscription.update_payment_method");
  if (hook.filter_types && required.some(event => !hook.filter_types!.includes(event))) throw new Error("Provider webhook omits required billing lifecycle events");
  const actual = Buffer.from((await input.client.webhooks.retrieveSecret(input.id)).secret);
  const expected = Buffer.from(input.secret);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error("Deployment and provider webhook signing keys differ");
  if (input.activate) {
    const body = JSON.stringify({ type: "platform.payment_webhook_probe" });
    const id = `deployment-probe-${crypto.randomUUID()}`;
    const timestamp = new Date();
    const signature = new Webhook(input.secret).sign(id, timestamp, body);
    const response = await request(url, { method: "POST", redirect: "error", signal: AbortSignal.timeout(20_000), headers: {
      "content-type": "application/json", "webhook-id": id, "webhook-timestamp": Math.floor(timestamp.getTime() / 1000).toString(), "webhook-signature": signature,
    }, body });
    const result = await response.json() as { success?: boolean; data?: { verified?: boolean } };
    if (!response.ok || result.success !== true || result.data?.verified !== true) throw new Error(`Deployed webhook signature probe failed (HTTP ${response.status})`);
    if (hook.disabled) {
      const enabled = await input.client.webhooks.update(input.id, { disabled: false });
      if (enabled.disabled || enabled.url !== input.url) throw new Error("Provider did not confirm webhook activation");
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { paymentConfig } = await import("../apps/api/src/config/billing");
  const { productDefinition } = await import("../apps/api/src/composition/product-definition");
  if (!productDefinition.billing.enabled) { console.log("Billing disabled: webhook verification skipped"); process.exit(0); }
  const { DODO_PAYMENTS_API_KEY: key, DODO_PAYMENTS_WEBHOOK_SECRET: secret } = process.env;
  const environment = paymentConfig.environment;
  const id = paymentConfig.dodo[environment].webhookId;
  if (!key || !secret || !id || !["test_mode", "live_mode"].includes(environment ?? "")) throw new Error("Dodo credentials and payments.dodo webhookId in product-billing.json are required");
  const client = new DodoPayments({ bearerToken: key, environment: environment as "test_mode" | "live_mode", maxRetries: 1, timeout: 20_000 });
  await verifyDodoWebhook({ client, id, secret, url: process.argv[2] ?? "", activate: process.argv.includes("--activate") });
  console.log(process.argv.includes("--activate") ? "Dodo receiver signature verified and webhook enabled" : "Dodo webhook URL, events and signing key verified");
}

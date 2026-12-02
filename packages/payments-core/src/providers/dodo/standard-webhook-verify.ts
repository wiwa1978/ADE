import { Webhook } from "standardwebhooks";
import type { WebhookVerifyResult } from "../../types";

/** Dodo signs webhook-id.timestamp.rawBody using Standard Webhooks. */
export function verifyDodoStandardWebhook(rawBody: string, headers: Headers, secret?: string): WebhookVerifyResult {
  if (!secret) return { ok: false, reason: "missing_secret" };
  const id = headers.get("webhook-id");
  const signature = headers.get("webhook-signature");
  const timestamp = headers.get("webhook-timestamp");
  if (!id || !signature || !timestamp) return { ok: false, reason: "missing_header" };
  if (!/^\d+$/.test(timestamp)) return { ok: false, reason: "malformed_header" };
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return { ok: false, reason: "timestamp_out_of_window" };
  try {
    new Webhook(secret).verify(rawBody, {
      "webhook-id": id, "webhook-signature": signature, "webhook-timestamp": timestamp,
    });
    return { ok: true };
  } catch (error) {
    // standardwebhooks parses JSON only after authenticating the signature.
    // Preserve our API's separate 400 invalid-JSON response for an authenticated malformed body.
    if (error instanceof SyntaxError) return { ok: true };
    return { ok: false, reason: "signature_mismatch" };
  }
}

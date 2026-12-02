import type { JobSchedule, JobTrigger, PlatformJobDefinition } from "@platform/module-contracts";
import { z } from "zod";
import { CronExpressionParser } from "cron-parser";

export type { JobSchedule, JobTrigger };
export type JobDefinition = PlatformJobDefinition;

export function createJobRegistry(definitions: readonly JobDefinition[]) {
  const jobs = new Map<string, JobDefinition>();
  for (const job of definitions) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,179}$/.test(job.key) || job.key.startsWith("__pgboss__") || job.key === "platform-dead-letter" || jobs.has(job.key)) throw new Error(`Invalid or duplicate job key: ${job.key}`);
    if (!Number.isInteger(job.maxAttempts) || job.maxAttempts < 1) throw new Error(`Invalid attempts for ${job.key}`);
    if (!Number.isInteger(job.expireInSeconds) || job.expireInSeconds < 1 || job.expireInSeconds > 86_400) throw new Error(`Invalid expiration for ${job.key}`);
    if (!Number.isInteger(job.heartbeatSeconds) || job.heartbeatSeconds < 10) throw new Error(`Invalid heartbeat for ${job.key}`);
    if (!job.triggers.length) throw new Error(`Missing triggers for ${job.key}`);
    for (const trigger of job.triggers) {
      if (trigger.type === "cron") {
        if (!trigger.expression.trim() || !trigger.timezone.trim()) throw new Error(`Invalid schedule for ${job.key}`);
        CronExpressionParser.parse(trigger.expression, { tz: trigger.timezone }).next();
      }
      if (trigger.type === "event" && !trigger.eventName.trim()) throw new Error(`Invalid event for ${job.key}`);
    }
    jobs.set(job.key, job);
  }
  return jobs;
}

export function nextScheduledAt(job: JobDefinition, now: Date) {
  const times = job.triggers.filter((trigger) => trigger.type === "cron")
    .map((schedule) => CronExpressionParser.parse(schedule.expression, { tz: schedule.timezone, currentDate: now }).next().getTime());
  return times.length ? new Date(Math.min(...times)) : null;
}

const schedule = (expression: string): JobSchedule => ({ type: "cron", expression, timezone: "UTC" });

export type PlatformJobDeps = {
  billingReconciliation: () => Promise<unknown>;
  expireCheckoutIntents: (olderThan: Date) => Promise<unknown>;
  expireTransactionOrders: () => Promise<unknown>;
  releaseTransactionBasketClaims: () => Promise<unknown>;
  recoverWebhooks: () => Promise<unknown>;
  expirePrivacyExports: () => Promise<unknown>;
  generatePrivacyExport: (exportId: string, userId: string) => Promise<{ ok: boolean; error?: string }>;
  deliverEmail: (deliveryId: string) => Promise<unknown>;
  publishPendingEvents: () => Promise<unknown>;
  cleanupEmails: () => Promise<unknown>;
  cleanupOutbox: () => Promise<unknown>;
  cleanupRateLimits: () => Promise<unknown>;
  cleanupOperationalEvents: () => Promise<unknown>;
  cleanupFinancialArchives: () => Promise<unknown>;
  checkOperationalHealth: () => Promise<unknown>;
};

export function createPlatformJobRegistry(deps: PlatformJobDeps) {
  const job = (key: string, name: string, description: string, triggers: readonly JobTrigger[], handler: JobDefinition["handler"], maxAttempts = 5): JobDefinition => ({
    key: `platform-${key}`, name, description, triggers, maxAttempts, expireInSeconds: 900, heartbeatSeconds: 60, handler,
  });
  return createJobRegistry([
    job("billing-reconciliation", "Billing reconciliation", "Reconcile provider billing state.", [
      schedule("0 * * * *"), { type: "event", eventName: "platform/billing.reconciliation.requested" },
    ], deps.billingReconciliation),
    job("expire-checkout-intents", "Expire abandoned checkouts", "Expire checkout intents older than two hours.", [schedule("13 * * * *")], () => deps.expireCheckoutIntents(new Date(Date.now() - 7_200_000))),
    job("transaction-checkout-maintenance", "Checkout maintenance", "Release stale basket claims and expire pending orders.", [schedule("15 * * * *")], async () => ({
      claims: await deps.releaseTransactionBasketClaims(), orders: await deps.expireTransactionOrders(),
    })),
    job("webhook-recovery", "Payment webhook recovery", "Replay failed payment webhooks.", [schedule("*/5 * * * *")], deps.recoverWebhooks),
    job("expire-privacy-exports", "Expire privacy exports", "Remove expired privacy exports.", [schedule("7 * * * *")], deps.expirePrivacyExports),
    job("generate-privacy-export", "Privacy export", "Generate a requested user data export.", [{ type: "event", eventName: "platform/privacy.export.requested" }], async (payload) => {
      const input = z.object({ exportId: z.string().uuid(), userId: z.string().uuid() }).parse(payload);
      const result = await deps.generatePrivacyExport(input.exportId, input.userId);
      if (!result.ok) throw new Error(result.error ?? "Privacy export failed");
      return result;
    }),
    job("deliver-email", "Email delivery", "Deliver a durable email request.", [{ type: "event", eventName: "platform/email.delivery.requested" }], (payload) => {
      const input = z.object({ deliveryId: z.string().uuid() }).parse(payload);
      return deps.deliverEmail(input.deliveryId);
    }),
    job("publish-pending-events", "Dispatch outbox events", "Publish pending durable outbox events.", [schedule("* * * * *")], deps.publishPendingEvents),
    job("cleanup-operational-records", "Clean up operational records", "Apply operational and financial retention policies.", [schedule("23 3 * * *")], async () => ({
      emails: await deps.cleanupEmails(), outbox: await deps.cleanupOutbox(), rateLimits: await deps.cleanupRateLimits(),
      operationalEvents: await deps.cleanupOperationalEvents(), financialArchives: await deps.cleanupFinancialArchives(),
    })),
    job("operational-health", "Operational health check", "Check platform and product operational backlogs.", [schedule("*/5 * * * *")], deps.checkOperationalHealth, 3),
  ]);
}

export type JobRegistry = ReturnType<typeof createJobRegistry>;

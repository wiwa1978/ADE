import { describe, expect, it, vi } from "vitest";
import { createJobRegistry, createPlatformJobRegistry, nextScheduledAt, type JobDefinition, type PlatformJobDeps } from "../../../src/jobs/registry";
import { eventJobId, jobResultSummary, startPgBoss } from "../../../src/jobs/service";
import { withJobWorker } from "../../../../../scripts/configure-job-worker";
import { productionDeploymentScope } from "../../../../../scripts/production-deploy-scope";

const definition: JobDefinition = {
  key: "test", name: "Test", description: "Test", triggers: [{ type: "manual" }], maxAttempts: 3, expireInSeconds: 900, heartbeatSeconds: 60,
  handler: async () => ({}),
};

describe("job registry and schedules", () => {
  it("rejects duplicate/reserved keys, invalid cron, attempts, expiration and heartbeat settings", () => {
    expect(() => createJobRegistry([definition, definition])).toThrow("duplicate");
    expect(() => createJobRegistry([{ ...definition, maxAttempts: 0 }])).toThrow("attempts");
    expect(() => createJobRegistry([{ ...definition, expireInSeconds: 0 }])).toThrow("expiration");
    expect(() => createJobRegistry([{ ...definition, heartbeatSeconds: 0 }])).toThrow("heartbeat");
    expect(() => createJobRegistry([{ ...definition, key: "platform-dead-letter" }])).toThrow("job key");
    expect(() => createJobRegistry([{ ...definition, triggers: [] }])).toThrow("triggers");
    expect(() => createJobRegistry([{ ...definition, triggers: [{ type: "cron", expression: "invalid", timezone: "UTC" }] }])).toThrow();
  });

  describe("queue startup diagnostics", () => {
    it.each(["pg-boss is not installed", "pg-boss database requires migrations"])("explains how to repair %s without running migrations at runtime", async (message) => {
      const cause = new Error(message);
      const start = vi.fn(async () => { throw cause; });
      await expect(startPgBoss({ start })).rejects.toMatchObject({
        message: expect.stringContaining("bun run db:migrate"),
        cause,
      });
      expect(start).toHaveBeenCalledOnce();
    });

    it("preserves connection and permission errors rather than reporting a missing schema", async () => {
      const cause = new Error("permission denied for schema pgboss");
      await expect(startPgBoss({ start: async () => { throw cause; } })).rejects.toBe(cause);
    });

    it("starts a migrated queue normally", async () => {
      const start = vi.fn(async () => undefined);
      await expect(startPgBoss({ start })).resolves.toBeUndefined();
      expect(start).toHaveBeenCalledOnce();
    });
  });

  it("previews real cron schedules and computes stable event identities", () => {
    const schedule = { type: "cron" as const, expression: "23 3 * * *", timezone: "UTC" };
    const now = new Date("2026-10-19T01:00:00Z");
    expect(nextScheduledAt({ ...definition, triggers: [schedule] }, now)?.toISOString()).toBe("2026-10-19T03:23:00.000Z");
    expect(nextScheduledAt(definition, now)).toBeNull();
    const event = crypto.randomUUID();
    expect(eventJobId("one", event)).toBe(eventJobId("one", event));
    expect(eventJobId("one", event)).not.toBe(eventJobId("two", event));
    expect(jobResultSummary({ count: 2, delivered: true, secret: "omit" })).toEqual({ completed: true, count: 2, delivered: true });
  });

  it("maps every platform handler and propagates privacy export errors for retry", async () => {
    const deps: PlatformJobDeps = {
      billingReconciliation: vi.fn(async () => ({})), expireCheckoutIntents: vi.fn(async () => ({})),
      expireTransactionOrders: vi.fn(async () => ({})), releaseTransactionBasketClaims: vi.fn(async () => ({})),
      recoverWebhooks: vi.fn(async () => ({})), expirePrivacyExports: vi.fn(async () => ({})),
      generatePrivacyExport: vi.fn(async () => ({ ok: false, error: "Blob unavailable" })),
      deliverEmail: vi.fn(async () => ({})), publishPendingEvents: vi.fn(async () => ({})),
      cleanupEmails: vi.fn(async () => ({})), cleanupOutbox: vi.fn(async () => ({})),
      cleanupRateLimits: vi.fn(async () => 0), cleanupOperationalEvents: vi.fn(async () => ({})),
      cleanupFinancialArchives: vi.fn(async () => ({})), checkOperationalHealth: vi.fn(async () => ({})),
    };
    const jobs = createPlatformJobRegistry(deps);
    expect(jobs.size).toBe(10);
    const context = { runId: crypto.randomUUID(), signal: new AbortController().signal };
    const deliveryId = crypto.randomUUID();
    await jobs.get("platform-deliver-email")!.handler({ deliveryId }, context);
    expect(deps.deliverEmail).toHaveBeenCalledWith(deliveryId);
    await expect(jobs.get("platform-generate-privacy-export")!.handler({ exportId: crypto.randomUUID(), userId: crypto.randomUUID() }, context)).rejects.toThrow("Blob unavailable");
    await expect(async () => jobs.get("platform-deliver-email")!.handler({}, context)).rejects.toThrow();
    await jobs.get("platform-billing-reconciliation")!.handler({}, context);
    expect(deps.billingReconciliation).toHaveBeenCalledOnce();
    await jobs.get("platform-transaction-checkout-maintenance")!.handler({}, context);
    expect(deps.releaseTransactionBasketClaims).toHaveBeenCalledOnce();
    expect(deps.expireTransactionOrders).toHaveBeenCalledOnce();
    await jobs.get("platform-cleanup-operational-records")!.handler({}, context);
    expect(deps.cleanupFinancialArchives).toHaveBeenCalledOnce();
  });
});

describe("worker deployment template", () => {
  it("deploys the API/worker when only the worker deployment helper changes", () => {
    expect(productionDeploymentScope(["scripts/configure-job-worker.ts"])).toMatchObject({
      deployApi: true, deployWeb: false, deployAdmin: false, anyDeploy: true,
    });
  });
  it("adds a non-public worker container using the same immutable image and secret references", () => {
    const template = withJobWorker({
      containers: [{ name: "api", image: "registry/api:immutable", env: [{ name: "DATABASE_URL", secretRef: "database-url" }], resources: { cpu: 0.5, memory: "1Gi" } }],
      scale: { minReplicas: 0, maxReplicas: 2, cooldownPeriod: 300, pollingInterval: 30 },
    });
    expect(template.scale).toMatchObject({ minReplicas: 1, maxReplicas: 2 });
    expect(template.scale).not.toHaveProperty("pollingInterval");
    expect(template.containers).toHaveLength(2);
    expect(template.containers[1]).toMatchObject({
      name: "worker", image: "registry/api:immutable", command: ["bun", "--cwd", "apps/api", "src/worker.ts"],
      env: [{ name: "DATABASE_URL", secretRef: "database-url" }, { name: "WORKER_HEALTH_PORT", value: "8788" }],
    });
    expect(withJobWorker(template)).toEqual(template);
    expect(() => withJobWorker({ containers: [] })).toThrow("API container");
  });
});

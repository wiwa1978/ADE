import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { eq, inArray } from "drizzle-orm";
import { backgroundEvents, emailDeliveries, user, userDataExportRequests } from "@platform/platform-db";
import {
  adminJobActionResponseSchema, adminJobQueueStatsResponseSchema, adminJobRunResponseSchema,
  adminJobRunsListResponseSchema, adminJobsListResponseSchema,
} from "@platform/contracts";
import { createJobRegistry, type JobDefinition } from "../../src/jobs/registry";
import { configureJobQueues, createJobRunService, createPgBoss, DEAD_LETTER_QUEUE } from "../../src/jobs/service";
import { createJobWorker } from "../../src/jobs/worker";
import { registerAdminOperationsRoutes } from "../../src/routes/admin-operations";
import { createEmailDeliveryService } from "../../src/modules/email/delivery";
import type { AppEnv } from "../../src/context";
import { createFixtureUser, openTestDatabase, requireTestDatabaseUrl } from "../support/database";

let database: ReturnType<typeof openTestDatabase>;
const keys = new Set<string>();
const stop: (() => Promise<unknown>)[] = [];
const log = { error: vi.fn(), warn: vi.fn() };

function setup(overrides: Partial<JobDefinition> = {}) {
  const job: JobDefinition = {
    key: `test-job-${crypto.randomUUID()}`, name: "Integration job", description: "Native pg-boss integration",
    triggers: [{ type: "manual" }], maxAttempts: 3, expireInSeconds: 900, heartbeatSeconds: 60,
    handler: vi.fn(async () => ({ count: 2, secret: "must not persist" })), ...overrides,
  };
  keys.add(job.key);
  const registry = createJobRegistry([job]);
  const connectionString = requireTestDatabaseUrl();
  const jobs = createJobRunService({ db: database.db, registry, connectionString, ...log });
  const boss = createPgBoss(connectionString, log);
  stop.push(() => jobs.stop(), () => boss.stop());
  async function native() { await boss.start(); await configureJobQueues(boss, registry); return boss; }
  function worker() {
    const instance = createJobWorker({ connectionString, registry, workerId: `test-${crypto.randomUUID()}`, ...log });
    stop.unshift(() => instance.stop());
    return instance;
  }
  return { job, registry, jobs, native, worker };
}

describe("pg-boss PostgreSQL execution and operations", () => {
  beforeAll(() => { database = openTestDatabase(); });
  afterAll(async () => { await database.sql.end(); });
  afterEach(async () => {
    for (const close of stop.splice(0)) await close();
    expect(log.error).not.toHaveBeenCalled();
    if (keys.size) {
      await database.sql`delete from pgboss.schedule where name in ${database.sql([...keys])}`;
      await database.sql`delete from pgboss.job where name in ${database.sql([...keys])} or source_name in ${database.sql([...keys])}`;
      await database.sql`delete from pgboss.queue where name in ${database.sql([...keys])}`;
    }
    keys.clear();
  });

  it("runs handlers once across native replicas and stores bounded result summaries", async () => {
    const { job, jobs, worker } = setup();
    const queued = await jobs.enqueue({ jobKey: job.key, triggerType: "manual" });
    const first = worker(), second = worker();
    await Promise.all([first.start(), second.start()]);
    // Native workers poll once a second; allow multiple cycles on shared CI runners.
    await expect.poll(async () => (await jobs.get(queued.id))?.status, { timeout: 10_000 }).toBe("completed");
    expect(job.handler).toHaveBeenCalledOnce();
    expect(await jobs.get(queued.id)).toMatchObject({ executionBackend: "pg-boss", attempt: 1, resultSummary: { completed: true, count: 2 } });
    expect((await jobs.stats()).workers.some((entry) => entry.live)).toBe(true);
  });

  it("uses native retry/backoff, dead-letter copying and transactional redrive without erasing failure evidence", async () => {
    const { job, jobs, native } = setup({ maxAttempts: 2 });
    const boss = await native();
    const queued = await jobs.enqueue({ jobKey: job.key, triggerType: "manual", payload: { recordId: "record" } });
    const [first] = await boss.fetch(job.key);
    await boss.fail(job.key, first.id, { message: "Provider unavailable" });
    const retry = await jobs.get(queued.id);
    expect(retry).toMatchObject({ status: "retry", lastError: "Provider unavailable" });
    expect(new Date(retry!.scheduledFor).getTime()).toBeGreaterThan(Date.now());
    // Bring a native retry due without replacing pg-boss's retry/attempt transitions.
    await database.sql`update pgboss.job set start_after = now() where id = ${queued.id}`;
    const [last] = await boss.fetch(job.key);
    await boss.fail(job.key, last.id, { message: "Provider unavailable" });
    expect(await jobs.get(queued.id)).toMatchObject({ status: "failed", attempt: 2 });
    const letters = await jobs.list({ jobKey: DEAD_LETTER_QUEUE, limit: 100, offset: 0 });
    const letter = letters.runs.find((entry) => entry.sourceRunId === queued.id)!;
    expect(letter).toMatchObject({ isDeadLetter: true, sourceJobKey: job.key, sourceRetryCount: 1, lastError: "Provider unavailable" });
    expect((await jobs.stats()).queues.find((queue) => queue.key === job.key)).toMatchObject({ counts: { failed: 1 }, deadLettered: 1 });
    expect(await jobs.redrive(queued.id, "operator")).toEqual({ affected: 1, jobId: null });
    expect(await jobs.redrive(letter.id, "operator")).toBeNull();
    expect(await jobs.get(queued.id)).toMatchObject({ status: "failed" });
    const redriven = (await jobs.list({ jobKey: job.key, limit: 10, offset: 0 })).runs.find((entry) => entry.id !== queued.id)!;
    expect(redriven).toMatchObject({ status: "created", createdByUserId: "operator", payload: { recordId: "record" } });
  });

  it("atomically deduplicates concurrent outbox dispatch and rolls back incomplete fan-out", async () => {
    const { job, registry, jobs } = setup({ triggers: [{ type: "event", eventName: "test/event" }] });
    const second = { ...job, key: `test-job-${crypto.randomUUID()}` };
    keys.add(second.key);
    registry.set(second.key, second);
    const event = { id: crypto.randomUUID(), name: "test/event", data: { recordId: "record" } };
    const result = await Promise.all([jobs.dispatchEvent(event), jobs.dispatchEvent(event)]);
    expect(result[0]).toEqual(result[1]);
    expect((await jobs.list({ jobKey: job.key, limit: 10, offset: 0 })).total).toBe(1);
    const missing = { ...job, key: `test-job-${crypto.randomUUID()}` };
    keys.add(missing.key);
    // Simulate a queue missing after producer initialization.
    registry.set(missing.key, missing);
    await expect(jobs.dispatchEvent({ ...event, id: crypto.randomUUID() })).rejects.toThrow();
    expect((await jobs.list({ jobKey: job.key, limit: 10, offset: 0 })).total).toBe(1);
  });

  it("fences native stale attempts and recovers expired work through native supervision", async () => {
    const { job, jobs, native } = setup({ expireInSeconds: 10, heartbeatSeconds: 10 });
    const boss = await native();
    const queued = await jobs.enqueue({ jobKey: job.key, triggerType: "manual" });
    const [first] = await boss.fetch(job.key, { includeMetadata: true });
    await database.sql`update pgboss.job set started_on = now() - interval '1 hour', heartbeat_on = now() - interval '1 hour' where id = ${queued.id}`;
    await boss.supervise(job.key);
    expect((await jobs.get(queued.id))?.status).toBe("retry");
    await database.sql`update pgboss.job set start_after = now() where id = ${queued.id}`;
    const [second] = await boss.fetch(job.key, { includeMetadata: true });
    expect(second.retryCount).toBe(1);
    await boss.complete(job.key, { id: first.id, retryCount: first.retryCount });
    expect((await jobs.get(queued.id))?.status).toBe("active");
    await boss.complete(job.key, { id: second.id, retryCount: second.retryCount });
    expect((await jobs.get(queued.id))?.status).toBe("completed");
  });

  it("stores one native cron schedule across replicas", async () => {
    const { job, worker } = setup({ triggers: [{ type: "cron", expression: "13 * * * *", timezone: "UTC" }] });
    await Promise.all([worker().start(), worker().start()]);
    const schedules = await database.sql`select name, cron, timezone from pgboss.schedule where name = ${job.key}`;
    expect(schedules).toHaveLength(1);
    expect(schedules[0]).toMatchObject({ cron: "13 * * * *", timezone: "UTC" });
  });

  it("distinguishes ready work from future jobs and delayed retries without counting dead letters twice", async () => {
    const { job, jobs, native } = setup();
    const boss = await native();
    await jobs.enqueue({ jobKey: job.key, triggerType: "manual" });
    const [retry] = await boss.fetch(job.key);
    await boss.fail(job.key, retry.id, { message: "Retry later" });
    await jobs.enqueue({ jobKey: job.key, triggerType: "manual", scheduledFor: new Date(Date.now() + 3_600_000) });
    const ready = await jobs.enqueue({ jobKey: job.key, triggerType: "manual" });
    const stats = await jobs.stats();
    expect(stats.ready + stats.delayed).toBe(stats.counts.created + stats.counts.retry);
    expect(stats.queues.find((queue) => queue.key === job.key)).toMatchObject({
      ready: 1, delayed: 2, deadLettered: 0, oldestPendingAt: ready.scheduledFor, counts: { created: 2, retry: 1 },
    });
  });

  it("executes durable email work through pg-boss without duplicating the provider side effect on rerun", async () => {
    const provider = { send: vi.fn(async () => ({ success: true as const, data: { id: "native-test-message" } })) };
    const delivery = createEmailDeliveryService({ db: database.db, provider, publishOutbox: async () => ({ published: true }) });
    const accepted = await delivery.enqueue({ to: `${crypto.randomUUID()}@example.test`, subject: "Native queue", html: "<p>Test</p>" });
    const { job, jobs, worker } = setup({ handler: async (payload) => delivery.deliver(String(payload.deliveryId)) });
    const instance = worker();
    try {
      await instance.start();
      const queued = await jobs.enqueue({ jobKey: job.key, triggerType: "event", payload: { deliveryId: accepted.id } });
      await expect.poll(async () => (await jobs.get(queued.id))?.status, { timeout: 10_000 }).toBe("completed");
      const rerun = await jobs.redrive(queued.id, "operator");
      expect(rerun?.jobId).toBeTruthy();
      await expect.poll(async () => (await jobs.get(rerun!.jobId!))?.status, { timeout: 10_000 }).toBe("completed");
      expect(provider.send).toHaveBeenCalledOnce();
      expect(provider.send).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey: accepted.id }));
    } finally {
      await instance.stop();
      await database.db.delete(backgroundEvents).where(eq(backgroundEvents.id, accepted.outboxId));
      await database.db.delete(emailDeliveries).where(eq(emailDeliveries.id, accepted.id));
    }
  });

  it("exposes native admin listings, queue state, protected actions and error responses", async () => {
    const { job, registry, jobs, native } = setup();
    const boss = await native();
    const audit = vi.fn();
    const app = new Hono<AppEnv>();
    app.use("*", async (c, next) => { c.set("authUser", { id: "operator" } as never); await next(); });
    registerAdminOperationsRoutes(app, {
      jobRunService: jobs, jobRegistry: registry,
      adminService: { verifyAdminSecret: async (secret: string) => ({ success: secret === "approved-secret" }) },
      auditService: { recordAuditEntry: audit },
    } as never);
    const request = (path: string, secret = "approved-secret") => app.request(path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ secret }),
    });
    const queuedResponse = await request(`/operations/jobs/${job.key}/run`);
    expect(queuedResponse.status).toBe(202);
    const queued = adminJobRunResponseSchema.parse(await queuedResponse.json()).data;
    expect(queued).toMatchObject({ status: "created", createdByUserId: "operator" });
    const listing = await app.request(`/operations/job-runs?jobKey=${job.key}&status=created&limit=1`);
    expect(adminJobRunsListResponseSchema.parse(await listing.json()).data.total).toBe(1);
    const definitions = adminJobsListResponseSchema.parse(await (await app.request("/operations/jobs")).json());
    expect(definitions.data.jobs[0].lastRun?.id).toBe(queued.id);
    const stats = adminJobQueueStatsResponseSchema.parse(await (await app.request("/operations/job-queue-stats")).json());
    expect(stats.data.counts.created).toBeGreaterThanOrEqual(1);
    expect(adminJobRunResponseSchema.parse(await (await app.request(`/operations/job-runs/${queued.id}`)).json()).data.id).toBe(queued.id);
    expect((await app.request("/operations/job-runs/not-a-uuid")).status).toBe(400);
    expect((await app.request("/operations/job-runs?status=invalid")).status).toBe(400);
    expect((await app.request(`/operations/job-runs/${crypto.randomUUID()}`)).status).toBe(404);
    expect((await request(`/operations/job-runs/${queued.id}/cancel`, "wrong-secret")).status).toBe(403);
    expect((await request(`/operations/job-runs/${queued.id}/redrive`)).status).toBe(409);
    expect((await request(`/operations/job-runs/${queued.id}/cancel`)).status).toBe(200);
    const rerun = await request(`/operations/job-runs/${queued.id}/redrive`);
    expect(rerun.status).toBe(202);
    const action = adminJobActionResponseSchema.parse(await rerun.json()).data;
    expect(action.jobId).not.toBe(queued.id);
    const [active] = await boss.fetch(job.key);
    expect(await jobs.cancel(active.id)).toBeNull();
    await boss.complete(job.key, active.id);
    expect(audit).toHaveBeenCalledTimes(3);
  });

  it("identifies individual email/export work in batches across listing, detail, history and dead letters", async () => {
    const { job, registry, jobs, native } = setup({ key: "platform-deliver-email", name: "Email delivery", maxAttempts: 1 });
    const exportKey = "platform-generate-privacy-export";
    registry.set(exportKey, { ...job, key: exportKey, name: "Privacy export" });
    keys.add(exportKey);
    const owner = await createFixtureUser(database.db, "work-items");
    const emailIds = [crypto.randomUUID(), crypto.randomUUID()];
    try {
      await database.db.insert(emailDeliveries).values(emailIds.map((id, index) => ({
        id, to: `recipient-${index}@example.test`, subject: `Individual email ${index}`, html: "private-email-body",
      })));
      const [request] = await database.db.insert(userDataExportRequests).values({
        userId: owner.id, storageKey: "private-storage-key", downloadTokenHash: "private-download-token-hash",
      }).returning({ id: userDataExportRequests.id });
      const first = await jobs.enqueue({ jobKey: job.key, triggerType: "event", payload: { deliveryId: emailIds[0].toUpperCase() } });
      const second = await jobs.enqueue({ jobKey: job.key, triggerType: "event", payload: { deliveryId: emailIds[1] } });
      const exported = await jobs.enqueue({ jobKey: exportKey, triggerType: "event", payload: { exportId: request.id, userId: owner.id } });
      expect(first.workItem).toEqual({
        label: "Email delivery", referenceId: emailIds[0].toUpperCase(), summary: "Individual email 0 - recipient-0@example.test", sourceStatus: "pending",
      });
      expect(second.workItem.summary).toBe("Individual email 1 - recipient-1@example.test");
      expect(exported.workItem).toEqual({
        label: "Privacy export", referenceId: request.id, summary: `User ${owner.id}`, sourceStatus: "pending",
      });
      const selects = vi.spyOn(database.db, "select");
      const listed = await jobs.list({ limit: 100, offset: 0 });
      expect(selects).toHaveBeenCalledTimes(2);
      selects.mockRestore();
      expect(listed.runs.find((run) => run.id === first.id)?.workItem).toEqual(first.workItem);
      expect(listed.runs.find((run) => run.id === exported.id)?.workItem).toEqual(exported.workItem);
      expect((await jobs.list({ jobKey: job.key, status: "created", limit: 100, offset: 0 })).total).toBe(2);
      expect((await jobs.definitions()).find((definition) => definition.key === exportKey)?.lastRun?.workItem).toEqual(exported.workItem);
      const serialized = JSON.stringify(listed);
      for (const secret of ["private-email-body", "private-storage-key", "private-download-token-hash"]) expect(serialized).not.toContain(secret);
      await database.db.update(emailDeliveries).set({ status: "sent" }).where(eq(emailDeliveries.id, emailIds[0]));
      expect(await jobs.get(first.id)).toMatchObject({ status: "created", workItem: { sourceStatus: "sent" } });
      const boss = await native();
      const [failed] = await boss.fetch(job.key);
      await boss.fail(job.key, failed.id, { message: "Delivery interrupted" });
      const letter = (await jobs.list({ jobKey: DEAD_LETTER_QUEUE, limit: 100, offset: 0 })).runs.find((run) => run.sourceRunId === failed.id);
      expect(letter?.workItem).toEqual((await jobs.get(failed.id))?.workItem);
      const missing = await jobs.enqueue({ jobKey: job.key, triggerType: "manual", payload: { deliveryId: crypto.randomUUID() } });
      const invalid = await jobs.enqueue({ jobKey: job.key, triggerType: "manual", payload: { deliveryId: "not-a-uuid" } });
      expect(missing.workItem.summary).toContain("record unavailable");
      expect(invalid.workItem).toMatchObject({ referenceId: "not-a-uuid", summary: expect.stringContaining("record unavailable") });
      await database.db.delete(user).where(eq(user.id, owner.id));
      expect(await jobs.get(exported.id)).toMatchObject({
        status: "created", workItem: { referenceId: request.id, sourceStatus: null, summary: expect.stringContaining("record unavailable") },
      });
    } finally {
      await database.db.delete(emailDeliveries).where(inArray(emailDeliveries.id, emailIds));
      await database.db.delete(user).where(eq(user.id, owner.id));
    }
  });
});

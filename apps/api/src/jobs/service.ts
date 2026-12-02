import { createHash } from "node:crypto";
import { inArray, sql } from "drizzle-orm";
import { fromDrizzle, PgBoss, type JobWithMetadata } from "pg-boss";
import { z } from "zod";
import type { AdminJobQueueStats, AdminJobRun, AdminJobRunStatus } from "@platform/contracts";
import { emailDeliveries, userDataExportRequests, type PlatformDb } from "@platform/platform-db";

import { redactString } from "../observability/redaction";
import { jobQueuePoolMax } from "../config/connection-pools";
import { createJobRegistry, nextScheduledAt, type JobDefinition, type JobRegistry } from "./registry";

export const JOB_QUEUE_SCHEMA = "pgboss";
export const DEAD_LETTER_QUEUE = "platform-dead-letter";
const retentionSeconds = 90 * 86_400;
export const jobDataSchema = z.object({
  triggerType: z.enum(["cron", "event", "manual"]),
  payload: z.record(z.string(), z.unknown()),
  correlationId: z.string().nullable().default(null),
  sourceEventId: z.string().uuid().nullable().default(null),
  createdByUserId: z.string().nullable().default(null),
});
export type JobData = z.infer<typeof jobDataSchema>;
export type JobRun = AdminJobRun;
export type JobRunFilters = { limit: number; offset: number; jobKey?: string; status?: AdminJobRunStatus };
export type JobLog = (metadata: Record<string, unknown>, message: string) => void;

const nativeJobSchema = z.object({
  id: z.string().uuid(), name: z.string(),
  state: z.enum(["created", "retry", "active", "completed", "cancelled", "failed"]),
  data: jobDataSchema, retry_count: z.number(), retry_limit: z.number(),
  start_after: z.coerce.date(), started_on: z.coerce.date().nullable(), completed_on: z.coerce.date().nullable(),
  created_on: z.coerce.date(), heartbeat_on: z.coerce.date().nullable(),
  output: z.record(z.string(), z.unknown()).nullable(),
  source_name: z.string().nullable(), source_id: z.string().uuid().nullable(),
  source_retry_count: z.number().nullable(),
  source_root_id: z.string().uuid().nullable(),
  source_output: z.record(z.string(), z.unknown()).nullable(),
});

export function createPgBoss(connectionString: string, log: { error: JobLog; warn: JobLog }, workerId?: string) {
  const boss = new PgBoss({
    connectionString, schema: JOB_QUEUE_SCHEMA, max: jobQueuePoolMax({ worker: workerId !== undefined }),
    migrate: false, createSchema: false, reindex: false,
    supervise: workerId !== undefined, schedule: workerId !== undefined,
    registerInstance: workerId !== undefined, instanceName: workerId,
  });
  boss.on("error", (error) => log.error({ error }, "pgboss.error"));
  boss.on("warning", (warning) => log.warn({ warning }, "pgboss.warning"));
  return boss;
}

export async function startPgBoss(boss: { start: () => Promise<unknown> }) {
  try {
    await boss.start();
  } catch (error) {
    if (error instanceof Error && ["pg-boss is not installed", "pg-boss database requires migrations"].includes(error.message)) {
      throw new Error(
        "The pg-boss database schema is missing or out of date. From the repository root, run `bun run db:migrate` with MIGRATION_DATABASE_URL set to the migration-role connection string for the same database as DATABASE_URL, then restart the API and worker. Runtime processes do not create or migrate queue tables.",
        { cause: error },
      );
    }
    throw error;
  }
}

export async function configureJobQueues(boss: PgBoss, registry: JobRegistry) {
  await boss.createQueue(DEAD_LETTER_QUEUE, { retryLimit: 0, retentionSeconds, deleteAfterSeconds: retentionSeconds });
  for (const job of registry.values()) {
    const options = {
      retryLimit: job.maxAttempts - 1, retryDelay: 15, retryBackoff: true, retryDelayMax: 3_600,
      expireInSeconds: job.expireInSeconds, heartbeatSeconds: job.heartbeatSeconds,
      retentionSeconds, deleteAfterSeconds: 30 * 86_400, deadLetter: DEAD_LETTER_QUEUE,
    };
    await boss.createQueue(job.key, options);
    await boss.updateQueue(job.key, options);
  }
}

export function jobResultSummary(result: unknown) {
  return {
    completed: true,
    ...(typeof result === "object" && result !== null ? Object.fromEntries(
      Object.entries(result).filter(([, value]) => typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))),
    ) : {}),
  };
}

function publicRun(value: unknown): Omit<JobRun, "workItem"> {
  const job = nativeJobSchema.parse(value);
  const failed = job.state === "failed" || job.state === "retry";
  const error = job.name === DEAD_LETTER_QUEUE ? job.source_output : failed ? job.output : null;
  return {
    id: job.id, jobKey: job.name, triggerType: job.data.triggerType, executionBackend: "pg-boss",
    status: job.state, attempt: job.started_on ? job.retry_count + 1 : 0, maxAttempts: job.retry_limit + 1,
    scheduledFor: job.start_after.toISOString(), startedAt: job.started_on?.toISOString() ?? null,
    finishedAt: job.completed_on?.toISOString() ?? null, heartbeatAt: job.heartbeat_on?.toISOString() ?? null,
    lastError: error ? redactString(String(error.message ?? "Job failed")).slice(0, 4_000) : null,
    payload: job.data.payload, resultSummary: job.state === "completed" ? job.output : null,
    correlationId: job.data.correlationId, sourceEventId: job.data.sourceEventId, createdByUserId: job.data.createdByUserId,
    sourceJobKey: job.source_name, sourceRunId: job.source_id, sourceRetryCount: job.source_retry_count, rootRunId: job.source_root_id,
    isDeadLetter: job.name === DEAD_LETTER_QUEUE, createdAt: job.created_on.toISOString(),
  };
}

export function eventJobId(jobKey: string, eventId: string) {
  const hash = createHash("sha256").update(`${jobKey}:${eventId}`).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export function createJobRunService(deps: { db: PlatformDb; registry: JobRegistry; connectionString: string; error: JobLog; warn: JobLog }) {
  const { db, registry } = deps;
  const boss = createPgBoss(deps.connectionString, deps);
  async function workItems(rows: unknown[]): Promise<JobRun[]> {
    const runs = rows.map(publicRun);
    const reference = (run: (typeof runs)[number]) => {
      const key = run.sourceJobKey ?? run.jobKey;
      const value = key === "platform-deliver-email" ? run.payload.deliveryId
        : key === "platform-generate-privacy-export" ? run.payload.exportId : null;
      return typeof value === "string" ? value : null;
    };
    const references = (key: string) => [...new Set(runs
      .filter((run) => (run.sourceJobKey ?? run.jobKey) === key)
      .map(reference).filter((id): id is string => id !== null && z.string().uuid().safeParse(id).success)
      .map((id) => id.toLowerCase()))];
    const emailIds = references("platform-deliver-email");
    const exportIds = references("platform-generate-privacy-export");
    const [emails, exports] = await Promise.all([
      emailIds.length ? db.select({ id: emailDeliveries.id, to: emailDeliveries.to, subject: emailDeliveries.subject, status: emailDeliveries.status })
        .from(emailDeliveries).where(inArray(emailDeliveries.id, emailIds)) : [],
      exportIds.length ? db.select({ id: userDataExportRequests.id, userId: userDataExportRequests.userId, status: userDataExportRequests.status, fileName: userDataExportRequests.fileName })
        .from(userDataExportRequests).where(inArray(userDataExportRequests.id, exportIds)) : [],
    ]);
    const deliveries = new Map(emails.map((email) => [email.id, email]));
    const requests = new Map(exports.map((request) => [request.id, request]));
    return runs.map((run) => {
      const key = run.sourceJobKey ?? run.jobKey;
      const definition = registry.get(key);
      const referenceId = reference(run);
      let summary = definition?.description ?? "The original job definition is no longer installed.";
      let sourceStatus: string | null = null;
      if (key === "platform-deliver-email") {
        const email = referenceId ? deliveries.get(referenceId.toLowerCase()) : undefined;
        summary = email ? `${email.subject} - ${email.to}` : "Email delivery record unavailable; inspect the payload and error.";
        sourceStatus = email?.status ?? null;
      } else if (key === "platform-generate-privacy-export") {
        const request = referenceId ? requests.get(referenceId.toLowerCase()) : undefined;
        summary = request ? `User ${request.userId}${request.fileName ? ` - ${request.fileName}` : ""}` : "Privacy export record unavailable; inspect the payload and error.";
        sourceStatus = request?.status ?? null;
      }
      return { ...run, workItem: { label: definition?.name ?? key, referenceId, summary, sourceStatus } };
    });
  }
  let initialized: Promise<void> | undefined;
  async function start() {
    if (!initialized) {
      initialized = (async () => {
        await startPgBoss(boss);
        await configureJobQueues(boss, registry);
      })().catch(async (error: unknown) => {
        try {
          await boss.stop();
        } catch (stopError) {
          deps.error({ error: stopError }, "pgboss.producer.start_cleanup_failed");
        }
        initialized = undefined;
        throw error;
      });
    }
    await initialized;
  }
  async function read(text: string, values: unknown[] = []) {
    await start();
    return (await boss.getDb().executeSql(text, values)).rows;
  }
  async function get(id: string) {
    const rows = await read(`select * from pgboss.job where id = $1 and left(name, 10) <> '__pgboss__'`, [id]);
    return (await workItems(rows))[0];
  }
  async function enqueue(input: {
    jobKey: string; triggerType: JobData["triggerType"]; payload?: Record<string, unknown>;
    scheduledFor?: Date; sourceEventId?: string; correlationId?: string; createdByUserId?: string;
  }) {
    if (!registry.has(input.jobKey)) throw new Error(`Unknown job: ${input.jobKey}`);
    await start();
    const id = await boss.send(input.jobKey, jobDataSchema.parse({
      ...input, payload: input.payload ?? {},
    }), { startAfter: input.scheduledFor });
    if (!id) throw new Error(`Job was not queued: ${input.jobKey}`);
    const run = await get(id);
    if (!run) throw new Error(`Queued job was not found: ${id}`);
    return run;
  }
  async function dispatchEvent(event: { id: string; name: string; data: Record<string, unknown> }) {
    const targets = [...registry.values()].filter((job) => job.triggers.some((trigger) => trigger.type === "event" && trigger.eventName === event.name));
    if (!targets.length) throw new Error(`No job handles event: ${event.name}`);
    await start();
    return db.transaction(async (tx) => {
      const adapter = fromDrizzle(tx, sql);
      const ids: string[] = [];
      for (const target of targets) {
        const id = eventJobId(target.key, event.id);
        const inserted = await boss.send(target.key, jobDataSchema.parse({
          triggerType: "event", payload: event.data, sourceEventId: event.id, correlationId: event.id,
        }), { id, db: adapter });
        if (!inserted && !(await boss.findJobs(target.key, { id, db: adapter })).length) throw new Error(`Event job was not materialized: ${event.id}`);
        ids.push(id);
      }
      return { ids };
    });
  }
  async function list(filters: JobRunFilters) {
    const values: unknown[] = [];
    const conditions = ["left(name, 10) <> '__pgboss__'"];
    if (filters.jobKey) { values.push(filters.jobKey); conditions.push(`name = $${values.length}`); }
    if (filters.status) { values.push(filters.status); conditions.push(`state = $${values.length}::pgboss.job_state`); }
    const where = conditions.join(" and ");
    const [totals, rows] = await Promise.all([
      read(`select count(*)::int as total from pgboss.job where ${where}`, values),
      read(`select * from pgboss.job where ${where} order by created_on desc, id desc limit $${values.length + 1} offset $${values.length + 2}`, [...values, filters.limit, filters.offset]),
    ]);
    return { runs: await workItems(rows), total: z.object({ total: z.number() }).parse(totals[0]).total };
  }
  async function definitions() {
    const rows = await read(`select distinct on (name) * from pgboss.job where left(name, 10) <> '__pgboss__' order by name, created_on desc, id desc`);
    const latest = new Map((await workItems(rows)).map((run) => [run.jobKey, run]));
    return [...registry.values()].map((job) => ({
      key: job.key, name: job.name, description: job.description, triggers: job.triggers,
      maxAttempts: job.maxAttempts, executionBackend: "pg-boss" as const,
      nextDueAt: nextScheduledAt(job, new Date())?.toISOString() ?? null, lastRun: latest.get(job.key) ?? null,
    }));
  }
  async function redrive(id: string, createdByUserId: string) {
    const previous = await get(id);
    if (!previous) return null;
    if (!previous.isDeadLetter && ["completed", "cancelled"].includes(previous.status)) {
      const run = await enqueue({
        jobKey: previous.jobKey, triggerType: "manual", payload: previous.payload,
        correlationId: previous.correlationId ?? previous.id, sourceEventId: previous.sourceEventId ?? undefined, createdByUserId,
      });
      return { affected: 1, jobId: run.id };
    }
    if (previous.isDeadLetter ? previous.status !== "created" : previous.status !== "failed") return null;
    const target = previous.isDeadLetter ? previous.sourceJobKey : previous.jobKey;
    if (!target || !registry.has(target)) return null;
    return db.transaction(async (tx) => {
      const rows = await tx.execute(sql`select id from pgboss.job where name = ${DEAD_LETTER_QUEUE}
        and state = 'created' and ${previous.isDeadLetter ? sql`id = ${id}::uuid` : sql`source_id = ${id}::uuid`} for update`);
      const candidate = z.object({ id: z.string().uuid() }).optional().parse(rows[0]);
      if (!candidate) return null;
      const adapter = fromDrizzle(tx, sql);
      await boss.update(DEAD_LETTER_QUEUE, jobDataSchema.parse({
        triggerType: "manual", payload: previous.payload, sourceEventId: previous.sourceEventId,
        correlationId: previous.correlationId ?? previous.id, createdByUserId,
      }), { id: candidate.id, db: adapter });
      const affected = await boss.redrive(DEAD_LETTER_QUEUE, { ids: [candidate.id], db: adapter });
      return affected ? { affected, jobId: null } : null;
    });
  }
  async function cancel(id: string) {
    await start();
    return db.transaction(async (tx) => {
      const rows = await tx.execute(sql`select name from pgboss.job where id = ${id}::uuid and state in ('created', 'retry')
        and left(name, 10) <> '__pgboss__' for update`);
      const row = z.object({ name: z.string() }).optional().parse(rows[0]);
      if (!row) return null;
      await boss.cancel(row.name, id, { db: fromDrizzle(tx, sql) });
      return { affected: 1, jobId: id };
    });
  }
  async function stats() {
    const [groups, deadLetters, instances] = await Promise.all([
      read(`select name, state, count(*)::int as count,
        count(*) filter (where state in ('created','retry') and start_after <= now())::int as ready,
        count(*) filter (where state in ('created','retry') and start_after > now())::int as delayed,
        min(start_after) filter (where state in ('created','retry')) as due
        from pgboss.job where left(name, 10) <> '__pgboss__' and name <> $1 group by name, state`, [DEAD_LETTER_QUEUE]),
      read(`select source_name, count(*)::int as count from pgboss.job where name = $1 and state = 'created' group by source_name`, [DEAD_LETTER_QUEUE]),
      start().then(() => boss.getInstances()),
    ]);
    const emptyCounts = (): Record<AdminJobRunStatus, number> => ({ created: 0, retry: 0, active: 0, completed: 0, failed: 0, cancelled: 0 });
    const emptyQueue = (key: string): AdminJobQueueStats["queues"][number] => ({
      key, counts: emptyCounts(), deadLettered: 0, ready: 0, delayed: 0, oldestPendingAt: null,
    });
    const counts = emptyCounts();
    const queues = new Map([...registry.keys()].map((key) => [key, emptyQueue(key)]));
    let ready = 0, delayed = 0;
    let oldestPendingAt: string | null = null;
    for (const raw of groups) {
      const group = z.object({
        name: z.string(), state: nativeJobSchema.shape.state, count: z.number(),
        ready: z.number(), delayed: z.number(), due: z.coerce.date().nullable(),
      }).parse(raw);
      counts[group.state] += group.count;
      ready += group.ready;
      delayed += group.delayed;
      const queue = queues.get(group.name) ?? emptyQueue(group.name);
      queue.counts[group.state] = group.count;
      queue.ready += group.ready;
      queue.delayed += group.delayed;
      const due = group.due?.toISOString();
      if (due) {
        if (!queue.oldestPendingAt || due < queue.oldestPendingAt) queue.oldestPendingAt = due;
        if (!oldestPendingAt || due < oldestPendingAt) oldestPendingAt = due;
      }
      queues.set(group.name, queue);
    }
    let deadLettered = 0;
    for (const raw of deadLetters) {
      const group = z.object({ source_name: z.string().nullable(), count: z.number() }).parse(raw);
      deadLettered += group.count;
      if (group.source_name) {
        const queue = queues.get(group.source_name) ?? emptyQueue(group.source_name);
        queue.deadLettered = group.count;
        queues.set(group.source_name, queue);
      }
    }
    return {
      counts, deadLettered, queues: [...queues.values()], ready, delayed, oldestPendingAt,
      workers: instances.map((instance) => ({
        id: instance.id, name: instance.name, host: instance.host, live: instance.live,
        heartbeatAt: instance.heartbeatOn.toISOString(), activeJobs: instance.workers.reduce((total, worker) => total + worker.active, 0),
        queues: [...new Set(instance.workers.map((worker) => worker.queue).filter((queue) => !queue.startsWith("__pgboss__")))],
      })),
    };
  }
  return {
    start, stop: () => boss.stop(), enqueue, dispatchEvent, get, list, definitions, redrive, cancel, stats,
    registerDefinitions(definitions: readonly JobDefinition[]) {
      if (initialized) throw new Error("Job definitions must be registered before starting pg-boss");
      const combined = createJobRegistry([...registry.values(), ...definitions]);
      registry.clear();
      for (const [key, job] of combined) registry.set(key, job);
    },
  };
}

export type JobRunService = ReturnType<typeof createJobRunService>;
export type ExecutingJob = JobWithMetadata<unknown>;

import type { JobRegistry } from "./registry";
import { configureJobQueues, createPgBoss, jobDataSchema, jobResultSummary, startPgBoss, type ExecutingJob } from "./service";
import { redactString } from "../observability/redaction";

type WorkerLog = (metadata: Record<string, unknown>, message: string) => void;

export function createJobWorker(deps: {
  connectionString: string;
  registry: JobRegistry;
  workerId: string;
  error: WorkerLog;
  warn: WorkerLog;
  record?: (run: ExecutingJob, outcome: "success" | "failure", error?: unknown) => Promise<void>;
}) {
  const boss = createPgBoss(deps.connectionString, deps, deps.workerId);
  async function record(run: ExecutingJob, outcome: "success" | "failure", error?: unknown) {
    if (!deps.record) return;
    try {
      await deps.record(run, outcome, error);
    } catch (recordError) {
      deps.error({ runId: run.id, error: recordError }, "pgboss.worker.operational_record_failed");
    }
  }
  async function start(concurrency = 1) {
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32) throw new Error("Invalid worker concurrency");
    await startPgBoss(boss);
    await configureJobQueues(boss, deps.registry);
    const wanted = new Set<string>();
    for (const job of deps.registry.values()) {
      let index = 0;
      for (const trigger of job.triggers) {
        if (trigger.type !== "cron") continue;
        const key = String(index++);
        wanted.add(`${job.key}:${key}`);
        await boss.schedule(job.key, trigger.expression, jobDataSchema.parse({ triggerType: "cron", payload: {} }), {
          key, tz: trigger.timezone, missed: "once",
        });
      }
      await boss.work(job.key, { localConcurrency: concurrency, batchSize: 1, includeMetadata: true, pollingIntervalSeconds: 1 }, async ([run]) => {
        try {
          const data = jobDataSchema.parse(run.data);
          const result = await job.handler(data.payload, { runId: run.id, signal: run.signal });
          await record(run, "success");
          return jobResultSummary(result);
        } catch (error) {
          deps.error({ runId: run.id, jobKey: run.name, error }, "pgboss.worker.handler_failed");
          await record(run, "failure", error);
          throw new Error(redactString(error instanceof Error ? error.message : String(error)).slice(0, 4_000));
        }
      });
    }
    for (const schedule of await boss.getSchedules()) {
      if (!wanted.has(`${schedule.name}:${schedule.key}`)) await boss.unschedule(schedule.name, schedule.key);
    }
  }
  return { start, stop: () => boss.stop({ graceful: true, timeout: 25_000 }), boss };
}

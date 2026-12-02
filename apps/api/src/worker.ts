import "dotenv/config";
import { hostname } from "node:os";
import { createServer } from "node:http";

import { env } from "./env";
import { services } from "./app";
import { createJobWorker } from "./jobs/worker";
import { logger } from "./observability/logger";

const workerId = `${hostname()}:${process.pid}:${crypto.randomUUID()}`;
const controller = new AbortController();
const worker = createJobWorker({
  connectionString: env.DATABASE_URL, registry: services.jobRegistry, workerId,
  error: (metadata, message) => logger.error(metadata, message),
  warn: (metadata, message) => logger.warn(metadata, message),
  record: async (run, outcome, error) => {
    await services.operationalEventsService.record({
      category: "integration", action: `job.${outcome}`, outcome,
      source: "worker", targetType: "job_run", targetId: run.id,
      durationMs: run.startedOn ? Date.now() - run.startedOn.getTime() : null,
      errorMessage: error instanceof Error ? error.message : error == null ? null : String(error),
      metadata: { jobKey: run.name, attempt: run.retryCount + 1, workerId },
    });
  },
});
const health = createServer(async (request, response) => {
  if (request.url !== "/health" && request.url !== "/ready") { response.writeHead(404).end(); return; }
  try {
    if (controller.signal.aborted) throw new Error("Worker is shutting down");
    await services.db.$client`select 1`;
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ status: "ready", workerId }));
  } catch {
    response.writeHead(503).end("Worker unavailable");
  }
});

let stopping: Promise<void> | undefined;
function shutdown(signal: string) {
  if (stopping) return;
  logger.info({ signal, workerId }, "jobs.worker.shutdown");
  controller.abort();
  health.close();
  stopping = worker.stop();
  setTimeout(() => process.exit(1), 30_000).unref();
}

process.once("SIGTERM", () => shutdown("SIGTERM"));
process.once("SIGINT", () => shutdown("SIGINT"));

try {
  await services.db.$client`select 1`;
  await worker.start(env.WORKER_CONCURRENCY);
  await new Promise<void>((resolve, reject) => {
    health.once("error", reject);
    health.listen(env.WORKER_HEALTH_PORT, "0.0.0.0", resolve);
  });
  logger.info({
    workerId, jobs: services.jobRegistry.size, concurrency: env.WORKER_CONCURRENCY,
  }, "jobs.worker.started");
  if (!controller.signal.aborted) await new Promise<void>((resolve) => controller.signal.addEventListener("abort", () => resolve(), { once: true }));
  await stopping;
} finally {
  health.close();
  await worker.stop();
  await services.jobRunService.stop();
  await services.db.$client.end();
}

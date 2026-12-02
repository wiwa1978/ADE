/**
 * Connection pool sizes. Production defaults are deliberately small: a revision opens one database
 * pool plus a pg-boss pool per job queue client, every container app revision overlaps with the
 * previous one during a rollout, and the managed PostgreSQL server (a small shared SKU) has few
 * connection slots. Raise DATABASE_POOL_MAX / JOB_QUEUE_POOL_MAX only together with the server limit.
 */
function positiveInteger(name: string, fallback: number) {
  const parsed = Number.parseInt(process.env[name]?.trim() ?? "", 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function isProduction() {
  return process.env.NODE_ENV === "production";
}

export function databasePoolMax() {
  return positiveInteger("DATABASE_POOL_MAX", isProduction() ? 2 : 10);
}

/** The worker's queue client fetches and runs jobs; the API's only enqueues and reads. */
export function jobQueuePoolMax(options: { worker?: boolean } = {}) {
  return positiveInteger("JOB_QUEUE_POOL_MAX", isProduction() ? (options.worker ? 2 : 1) : 5);
}

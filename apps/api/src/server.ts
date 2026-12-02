import "dotenv/config";
import type { Server as HttpServer } from "node:http";

import { serve } from "@hono/node-server";

import { app, services } from "./app";
import { env } from "./env";
import { logger } from "./observability/logger";

const server = serve(
  {
    fetch: app.fetch,
    port: env.PORT,
  },
  (info) => {
    logger.info({ port: info.port }, `API server listening on http://localhost:${info.port}`);
  },
) as HttpServer;

let shuttingDown = false;

function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "api.server.shutdown");

  const forceCloseTimer = setTimeout(() => server.closeAllConnections(), 1_000);
  forceCloseTimer.unref();
  server.closeIdleConnections();
  server.close(async () => {
    clearTimeout(forceCloseTimer);
    try {
      await services.jobRunService.stop();
      await services.db.$client.end();
    } catch (error) {
      logger.error({ error }, "api.server.shutdown_failed");
      process.exit(1);
    }
    logger.info("api.server.closed");
    process.exit(0);
  });

  setTimeout(() => process.exit(1), 4_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

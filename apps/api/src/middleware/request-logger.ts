import type { MiddlewareHandler } from "hono";

import type { AppEnv } from "../context";
import { logger } from "../observability/logger";
import { errorCodeForStatus, resolveErrorCode } from "@platform/contracts/wire";

export const requestLogger: MiddlewareHandler<AppEnv> = async (c, next) => {
  const start = Date.now();

  await next();

  const requestId = c.get("requestId");
  if (requestId) {
    c.header("x-request-id", requestId);
  }
  let errorCode: string | undefined;
  if (c.res.status >= 400) {
    errorCode = errorCodeForStatus(c.res.status);
    if (c.res.headers.get("content-type")?.includes("application/json")) {
      let body: unknown;
      try {
        body = await c.res.clone().json();
      } catch (error) {
        logger.warn({ requestId, errorType: error instanceof Error ? error.name : "unknown" }, "request.error-envelope.unreadable");
      }
      if (body && typeof body === "object") {
        const nested = "error" in body ? body.error : undefined;
        const code = nested && typeof nested === "object" && "code" in nested ? nested.code
          : "code" in body ? body.code : undefined;
        errorCode = resolveErrorCode(code, errorCodeForStatus(c.res.status));
      }
    }
    if (!c.res.headers.has("x-error-code")) c.header("x-error-code", errorCode);
  }

  logger.info(
    {
      requestId,
      moduleId: c.get("moduleId"),
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      ...(errorCode ? { errorCode } : {}),
      durationMs: Date.now() - start,
    },
    "request.completed",
  );
};

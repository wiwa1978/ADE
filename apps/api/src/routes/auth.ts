import { Hono } from "hono";

import type { AppEnv } from "../context";
import type { PlatformServices } from "../bootstrap";
import { createJsonResponseFromAuthResponse, resolveAdminAuthApi } from "../lib/auth-admin";
import { serverError } from "../lib/http";
import { isRecord } from "../lib/utils";
import { getAuditRequestContext } from "../modules/audit/service";

function isSuccessfulMutationResult(result: unknown) {
  return !isRecord(result) || result.success !== false;
}

export function createAuthRouter(services: PlatformServices, authModule: PlatformServices["adminAuthModule"]) {
  const router = new Hono<AppEnv>();
  router.use("/admin/stop-impersonating", authModule.requireAuth);

  router.post("/admin/stop-impersonating", async (c) => {
    const adminAuthApi = resolveAdminAuthApi(authModule);
    if (!adminAuthApi) {
      return serverError(c, "Better Auth admin API is unavailable");
    }

    const response = (await adminAuthApi.stopImpersonating({
      headers: c.req.raw.headers,
      asResponse: true,
    })) as Response;

    const jsonResponse = await createJsonResponseFromAuthResponse(response, "Failed to stop impersonation");
    const payload = await jsonResponse.clone().json().catch(() => null);
    if (jsonResponse.ok && isSuccessfulMutationResult(payload)) {
      await services.auditService.recordAuditEntry({
        ...getAuditRequestContext(c),
        action: "admin.impersonation.stop",
        outcome: "success",
        targetType: "session",
        metadata: { stopped: true },
      }).catch(() => undefined);
    }

    return jsonResponse;
  });

  return router;
}

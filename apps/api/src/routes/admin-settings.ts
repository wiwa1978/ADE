import { eq } from "drizzle-orm";
import type { Hono } from "hono";

import {
  resetApplicationSettingSchema,
  updateApplicationSettingSchema,
  verifyAdminSecretSchema,
} from "@platform/contracts";
import { user } from "@platform/platform-db";

import type { PlatformServices } from "../bootstrap";
import type { AppEnv } from "../context";
import { env } from "../env";
import { badRequest, notFound, parseJsonBody, validationError } from "../lib/http";
import { getAuditRequestContext } from "../modules/audit/service";
import { getAuthUser, type AdminRouteHelpers } from "./admin-helpers";

const adminAllowlist = new Set(
  (env.ADMIN_ALLOWLIST ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean),
);

function canEnrollTotp(authUser: ReturnType<typeof getAuthUser>) {
  const email = authUser.email?.trim().toLowerCase() ?? "";
  return authUser.role === "admin" && email.length > 0 && adminAllowlist.has(email);
}

export function registerAdminSettingsRoutes(
  router: Hono<AppEnv>,
  services: PlatformServices,
  helpers: AdminRouteHelpers,
) {
  router.get("/session", async (c) => {
    const authUser = getAuthUser(c);
    const [preferences] = await services.db.select({
      dateFormat: user.dateFormat, timeFormat: user.timeFormat,
    }).from(user).where(eq(user.id, authUser.id)).limit(1);
    if (!preferences) return notFound(c, "User not found");
    return c.json({
      success: true,
      data: { ...authUser, ...preferences },
    });
  });

  router.get("/status", async (c) => {
    const authUser = getAuthUser(c);
    const allowTotpEnrollment = canEnrollTotp(authUser);
    const currentSession = await services.adminAuthModule.auth.api.getSession({ headers: c.req.raw.headers }) as
      | { user?: { twoFactorEnabled?: boolean | null } }
      | null;
    const twoFactorEnabled = Boolean(currentSession?.user?.twoFactorEnabled);

    return c.json({
      success: true,
      data: {
        message: "Admin access granted.",
        totpRequired: env.ADMIN_PORTAL_TOTP_REQUIRED,
        twoFactorEnabled,
        canEnrollTotp: allowTotpEnrollment,
      },
    });
  });

  router.post("/verify-admin-secret", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsedBody = parseJsonBody(verifyAdminSecretSchema, body);

    if (!parsedBody.success) {
      return validationError(c, "Invalid secret payload");
    }

    const result = await services.adminService.verifyAdminSecret(parsedBody.data.secret);
    if (!result.success) {
      return badRequest(c, result.error ?? "Invalid admin secret");
    }

    return c.json(result);
  });

  router.get("/dashboard/stats", async (c) => {
    const stats = await services.adminService.getDashboardStats();
    return c.json({ success: true, data: stats });
  });

  router.get("/application-settings", async (c) => {
    const settings = await services.applicationSettingsService.getRuntimeSettingsPayload();
    return c.json({ success: true, data: settings });
  });

  router.put("/application-settings/setting", async (c) => {
    const parsedBody = parseJsonBody(updateApplicationSettingSchema, await c.req.json().catch(() => null));
    if (!parsedBody.success) {
      return validationError(c, "Invalid application setting payload");
    }

    const secretFailure = await helpers.requireAdminActionSecret(c, parsedBody.data.secret);
    if (secretFailure) return secretFailure;

    const authUser = getAuthUser(c);
    const result = await services.applicationSettingsService.updateRuntimeSetting({
      key: parsedBody.data.key,
      value: parsedBody.data.value,
      updatedByUserId: authUser.id,
    });

    if (!result.success) {
      return badRequest(c, result.error);
    }

    const auditContext = getAuditRequestContext(c);
    await services.auditService.recordAuditEntry({
      ...auditContext,
      action: "application_setting.update",
      outcome: "success",
      targetType: "application_setting",
      targetId: parsedBody.data.key,
      after: { value: parsedBody.data.value },
    });

    return c.json({ success: true });
  });

  router.delete("/application-settings/setting", async (c) => {
    const parsedBody = parseJsonBody(resetApplicationSettingSchema, await c.req.json().catch(() => null));
    if (!parsedBody.success) {
      return validationError(c, "Invalid application setting payload");
    }

    const secretFailure = await helpers.requireAdminActionSecret(c, parsedBody.data.secret);
    if (secretFailure) return secretFailure;

    await services.applicationSettingsService.resetRuntimeSetting(parsedBody.data.key);

    const auditContext = getAuditRequestContext(c);
    await services.auditService.recordAuditEntry({
      ...auditContext,
      action: "application_setting.reset",
      outcome: "success",
      targetType: "application_setting",
      targetId: parsedBody.data.key,
    });

    return c.json({ success: true });
  });
}

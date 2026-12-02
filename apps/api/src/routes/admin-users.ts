import type { Hono } from "hono";
import { z } from "zod";

import {
  banUserSchema,
  paginationQuerySchema,
  setFullProductAccessSchema,
  setRoleSchema,
  setUserPasswordSchema,
  userOnlySchema,
} from "@platform/contracts";

import type { PlatformServices } from "../bootstrap";
import type { AppEnv } from "../context";
import { createJsonResponseFromAuthResponse } from "../lib/auth-admin";
import { fail, forbidden, notFound, parseQuery, validationError } from "../lib/http";
import { buildRoleChangeAuditMetadata, checkSetRoleGovernance } from "../modules/admin/governance";
import { getAuditRequestContext } from "../modules/audit/service";
import { logger } from "../observability/logger";
import {
  getAuthUser,
  omitAdminSecret,
  resultSuccess,
  type AdminAuthAuditDetails,
  type AdminContext,
  type AdminRouteHelpers,
} from "./admin-helpers";

const adminUsersQuerySchema = paginationQuerySchema.extend({
  search: z.string().optional(),
  role: z.enum(["user", "admin"]).optional(),
});

type AdminUserGovernanceRecord = {
  role?: string | null;
  banned?: boolean | null;
} | null;

function isActiveAdmin(userRecord: { role?: string | null; banned?: boolean | null }) {
  return userRecord.role === "admin" && userRecord.banned !== true;
}

export function registerAdminUserRoutes(
  router: Hono<AppEnv>,
  services: PlatformServices,
  helpers: AdminRouteHelpers,
) {
  function blockIfSelfRoleChange(c: AdminContext, targetUserId: string, targetUser: AdminUserGovernanceRecord, nextRole: string) {
    const actor = getAuthUser(c);
    if (actor.id !== targetUserId) {
      return null;
    }

    if (!targetUser || targetUser.role === nextRole) {
      return null;
    }

    return forbidden(c, "You cannot change your own role.");
  }

  async function blockIfLastActiveAdminBan(c: AdminContext, targetUser: AdminUserGovernanceRecord) {
    if (!targetUser || !isActiveAdmin(targetUser)) {
      return null;
    }

    const activeAdminCount = await services.adminService.countActiveAdmins();
    if (activeAdminCount <= 1) {
      return forbidden(c, "Cannot ban the last active admin.");
    }

    return null;
  }

  function registerAdminAuthSecretJsonAction<T extends { secret: string }>(
    path: string,
    schema: z.ZodSchema<T>,
    errorMessage: string,
    action: (body: Omit<T, "secret">, headers: Headers) => Promise<unknown>,
    auditDetails?: AdminAuthAuditDetails<Omit<T, "secret">>,
  ) {
    router.post(path, (c) => {
      return helpers.withJsonBody(c, schema, errorMessage, async (body) => {
        const secretFailure = await helpers.requireAdminActionSecret(c, body.secret);
        if (secretFailure) return secretFailure;

        const actionBody = omitAdminSecret(body);
        const result = await action(actionBody, c.req.raw.headers);
        if (auditDetails && resultSuccess(result)) {
          const auditFailure = await helpers.recordAdminAuthAudit(c, actionBody, auditDetails);
          if (auditFailure) return auditFailure;
        }
        return c.json(result);
      });
    });
  }

  router.get("/users", async (c) => {
    const parsedQuery = parseQuery(adminUsersQuerySchema, {
      limit: c.req.query("limit"),
      offset: c.req.query("offset"),
      search: c.req.query("search"),
      role: c.req.query("role"),
    });

    if (!parsedQuery.success) {
      return validationError(c, "Invalid users query");
    }

    const trimmedSearch = parsedQuery.data.search?.trim();
    const users = await services.adminService.getUsers(
      parsedQuery.data.limit,
      parsedQuery.data.offset,
      trimmedSearch || undefined,
      parsedQuery.data.role,
    );
    return c.json({ success: true, data: users });
  });

  router.post("/users/set-role", (c) => {
    return helpers.withJsonBody(c, setRoleSchema, "Invalid role payload", async (body) => {
      const secretFailure = await helpers.requireAdminActionSecret(c, body.secret);
      if (secretFailure) return secretFailure;

      return services.adminService.withGovernanceLock(async () => {
        const roleChangeBody = omitAdminSecret(body);
        const targetUser = await services.adminService.getUserById(body.userId);
        const selfRoleChangeBlock = blockIfSelfRoleChange(c, roleChangeBody.userId, targetUser, roleChangeBody.role);
        if (selfRoleChangeBlock) return selfRoleChangeBlock;

        const activeAdminCount = targetUser && isActiveAdmin(targetUser) && roleChangeBody.role !== "admin"
          ? await services.adminService.countActiveAdmins()
          : undefined;
        const governance = checkSetRoleGovernance({
          previousRole: targetUser?.role,
          nextRole: roleChangeBody.role,
          reason: roleChangeBody.reason,
          confirmed: roleChangeBody.confirmed,
          activeAdminCount,
        });
        if (!governance.allowed) return forbidden(c, governance.error);

        const adminAuthApi = helpers.requireAdminAuthApi();
        const roleBody = { userId: roleChangeBody.userId, role: roleChangeBody.role };
        const result = await adminAuthApi.setRole({ body: roleBody, headers: c.req.raw.headers });
        if (resultSuccess(result)) {
          const roleChanged = !targetUser || targetUser.role !== roleChangeBody.role;
          if (roleChanged && typeof adminAuthApi.revokeUserSessions === "function") {
            await adminAuthApi.revokeUserSessions({ body: { userId: roleChangeBody.userId }, headers: c.req.raw.headers }).catch((error: unknown) => {
              logger.warn("Failed to revoke user sessions after admin role change", { userId: roleChangeBody.userId, error });
            });
          }
          const auditFailure = await helpers.recordAdminAuthAudit(c, roleChangeBody, {
            action: "admin.user.set_role",
            targetType: "user",
            targetId: (input) => input.userId,
            after: (input) => ({ role: input.role }),
            metadata: (input) => buildRoleChangeAuditMetadata({
              previousRole: targetUser?.role,
              nextRole: input.role,
              reason: input.reason,
            }),
          });
          if (auditFailure) return auditFailure;
        }
        return c.json(result);
      });
    });
  });

  registerAdminAuthSecretJsonAction("/users/unban", userOnlySchema, "Invalid unban payload", (body, headers) => {
    return services.adminService.withGovernanceLock(() => helpers.requireAdminAuthApi().unbanUser({ body, headers }));
  }, {
    action: "admin.user.unban",
    targetType: "user",
    targetId: (body) => body.userId,
    after: () => ({ banned: false }),
  });

  router.post("/users/ban", (c) => {
    return helpers.withJsonBody(c, banUserSchema, "Invalid ban payload", async (body) => {
      const secretFailure = await helpers.requireAdminActionSecret(c, body.secret);
      if (secretFailure) return secretFailure;

      return services.adminService.withGovernanceLock(async () => {
        const targetUser = await services.adminService.getUserById(body.userId);
        const lastAdminBlock = await blockIfLastActiveAdminBan(c, targetUser);
        if (lastAdminBlock) return lastAdminBlock;

        const { secret: _secret, ...banBody } = body;
        const result = await helpers.requireAdminAuthApi().banUser({ body: banBody, headers: c.req.raw.headers });
        if (resultSuccess(result)) {
          const auditFailure = await helpers.recordAdminAuthAudit(c, banBody, {
            action: "admin.user.ban",
            targetType: "user",
            targetId: (input) => input.userId,
            after: (input) => ({ banned: true, ...input }),
          });
          if (auditFailure) return auditFailure;
        }
        return c.json(result);
      });
    });
  });

  router.post("/users/impersonate", (c) => {
    return helpers.withJsonBody(c, userOnlySchema, "Invalid impersonation payload", async (body) => {
      const secretFailure = await helpers.requireAdminActionSecret(c, body.secret);
      if (secretFailure) return secretFailure;

      const impersonationBody = omitAdminSecret(body);
      const actor = getAuthUser(c);
      const targetUser = await services.adminService.getUserById(impersonationBody.userId);

      if (!targetUser) {
        return notFound(c, "User not found");
      }

      if (actor.id === impersonationBody.userId) {
        return forbidden(c, "You cannot impersonate yourself.");
      }

      if (targetUser.banned) {
        return forbidden(c, "Cannot impersonate a banned user.");
      }

      if (targetUser.role === "admin") {
        return forbidden(c, "Administrator accounts cannot be impersonated.");
      }

      const response = (await helpers.requireAdminAuthApi().impersonateUser({
        body: impersonationBody,
        headers: c.req.raw.headers,
        asResponse: true,
      })) as Response;
      const jsonResponse = await createJsonResponseFromAuthResponse(response, "Impersonation failed");
      const payload = await jsonResponse.clone().json().catch(() => null);

      if (jsonResponse.ok && resultSuccess(payload)) {
        const auditFailure = await helpers.recordAdminAuthAudit(c, impersonationBody, {
          action: "admin.impersonation.start",
          targetType: "user",
          targetId: (input) => input.userId,
        });
        if (auditFailure) return auditFailure;
      }

      return jsonResponse;
    });
  });

  registerAdminAuthSecretJsonAction("/users/revoke-sessions", userOnlySchema, "Invalid session revoke payload", (body, headers) => {
    return helpers.requireAdminAuthApi().revokeUserSessions({ body, headers });
  }, {
    action: "admin.user.revoke_sessions",
    targetType: "user",
    targetId: (body) => body.userId,
    after: () => ({ sessionsRevoked: true }),
  });

  registerAdminAuthSecretJsonAction("/users/set-password", setUserPasswordSchema, "Invalid password payload", (body, headers) => {
    return helpers.requireAdminAuthApi().setUserPassword({ body, headers });
  }, {
    action: "admin.user.set_password",
    targetType: "user",
    targetId: (body) => body.userId,
    after: () => ({ passwordUpdated: true }),
  });

  router.get("/users/stats", async (c) => {
    const stats = await services.adminService.getUserStats();
    return c.json({ success: true, data: stats });
  });

  router.get("/users/:userId", async (c) => {
    return helpers.withUserIdParam(c, async (userId) => {
      const userRecord = await services.adminService.getUserById(userId);
      if (!userRecord) {
        return notFound(c, "User not found");
      }

      return c.json({ success: true, data: userRecord });
    });
  });

  router.put("/users/:userId/product-access", (c) => helpers.withUserIdParam(c, (userId) =>
    helpers.withJsonBody(c, setFullProductAccessSchema, "Invalid product access payload", async (body) => {
      const secretFailure = await helpers.requireAdminActionSecret(c, body.secret);
      if (secretFailure) return secretFailure;
      try {
        const result = await services.adminService.setFullProductAccess(userId, body.fullProductAccess, getAuditRequestContext(c));
        if (result.status === "not_found") return notFound(c, "User not found");
        if (result.status === "account_closing") return fail(c, "Account closure is in progress", 409);
        return c.json({ success: true, data: { fullProductAccess: result.fullProductAccess } });
      } catch (error) {
        logger.error({ error, userId }, "Failed to update product access");
        return fail(c, "Unable to save product access", 503);
      }
    }),
  ));
}

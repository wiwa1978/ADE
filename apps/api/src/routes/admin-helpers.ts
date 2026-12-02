import type { Context } from "hono";
import type { z } from "zod";

import { userIdParamSchema } from "@platform/contracts";

import type { PlatformServices } from "../bootstrap";
import type { AppEnv } from "../context";
import { resolveAdminAuthApi } from "../lib/auth-admin";
import { getBillingModeDisabledErrorMessage } from "../lib/feature-guards";
import { badRequest, fail, forbidden, parseJsonBody, parseParams, parseQuery, validationError } from "../lib/http";
import { isRecord } from "../lib/utils";
import { getAuditRequestContext } from "../modules/audit/service";

export type AdminContext = Context<AppEnv>;

export type AdminAuthAuditDetails<T> = {
  action: string;
  targetType: string;
  targetId: (body: T) => string | null;
  after?: (body: T) => unknown;
  metadata?: (body: T) => unknown;
};

export const adminActionSecretShape = {
  secret: (z: typeof import("zod")["z"]) => z.string().trim().min(1).max(255),
};

export function getAuthUser(c: AdminContext) {
  const authUser = c.get("authUser");
  if (!authUser) {
    throw new Error("Authenticated route missing auth user");
  }

  return authUser;
}

export function billingModeErrorResponse(c: AdminContext, error: unknown) {
  const billingModeError = getBillingModeDisabledErrorMessage(error);
  if (billingModeError) {
    return badRequest(c, billingModeError);
  }

  throw error;
}

export function mergeAuditMetadata(base: unknown, extra: unknown) {
  if (base === undefined) return extra;
  if (extra === undefined) return base;
  if (isRecord(base) && isRecord(extra)) {
    return { ...base, ...extra };
  }
  return { requestMetadata: base, routeMetadata: extra };
}

export function stringValue(value: unknown, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

export function numberValue(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function resultField(result: unknown, field: string) {
  return isRecord(result) ? result[field] : undefined;
}

export function resultError(result: unknown, fallback: string) {
  const error = resultField(result, "error");
  if (typeof error === "string") return error;
  if (isRecord(error) && typeof error.message === "string") return error.message;
  return fallback;
}

export function safeErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function publicMutationResult(result: unknown, internalFields: string[]) {
  if (!isRecord(result)) return result;

  const publicResult = { ...result };
  for (const field of internalFields) {
    delete publicResult[field];
  }
  return publicResult;
}

export function resultSuccess(result: unknown) {
  return !isRecord(result) || result.success !== false;
}

export function omitAdminSecret<T extends { secret: string }>(body: T) {
  const { secret: _secret, ...rest } = body;
  return rest;
}

export function createAdminRouteHelpers(services: PlatformServices) {
  function requireAdminAuthApi() {
    const adminAuthApi = resolveAdminAuthApi(services.adminAuthModule);
    if (!adminAuthApi) {
      throw new Error("Better Auth admin API is unavailable");
    }

    return adminAuthApi;
  }

  async function withJsonBody<T>(
    c: AdminContext,
    schema: z.ZodSchema<T>,
    errorMessage: string,
    handler: (data: T) => Response | Promise<Response>,
    emptyBodyFallback: unknown = null,
  ) {
    const body = await c.req.json().catch(() => emptyBodyFallback);
    const parsedBody = parseJsonBody(schema, body);

    if (!parsedBody.success) {
      return validationError(c, errorMessage);
    }

    return handler(parsedBody.data);
  }

  function withQuery<T>(
    c: AdminContext,
    schema: z.ZodSchema<T>,
    query: Record<string, string | undefined>,
    errorMessage: string,
    handler: (data: T) => Response | Promise<Response>,
  ) {
    const parsedQuery = parseQuery(schema, query);

    if (!parsedQuery.success) {
      return validationError(c, errorMessage);
    }

    return handler(parsedQuery.data);
  }

  function withParams<T>(
    c: AdminContext,
    schema: z.ZodSchema<T>,
    params: Record<string, string>,
    errorMessage: string,
    handler: (data: T) => Response | Promise<Response>,
  ) {
    const parsedParams = parseParams(schema, params);

    if (!parsedParams.success) {
      return validationError(c, errorMessage);
    }

    return handler(parsedParams.data);
  }

  function withUserIdParam(c: AdminContext, handler: (userId: string) => Response | Promise<Response>) {
    return withParams(c, userIdParamSchema, { userId: c.req.param("userId") ?? "" }, "Invalid user id", ({ userId }) => handler(userId));
  }

  async function requireAdminActionSecret(c: AdminContext, secret: string) {
    const result = await services.adminService.verifyAdminSecret(secret);
    if (!result.success) {
      return forbidden(c, result.error ?? "Invalid admin secret");
    }

    return null;
  }

  async function recordAdminAuthAudit<T>(c: AdminContext, body: T, details: AdminAuthAuditDetails<T>) {
    const requestContext = getAuditRequestContext(c);
    const result = await services.auditService.recordAuditEntry({
      ...requestContext,
      action: details.action,
      outcome: "success",
      targetType: details.targetType,
      targetId: details.targetId(body),
      after: details.after?.(body),
      metadata: mergeAuditMetadata(requestContext.metadata, details.metadata?.(body)),
    }).catch(() => ({ success: false as const }));

    if (!result.success) {
      return fail(c, "Audit logging unavailable", 503);
    }

    return null;
  }

  async function recordMutationAudit(
    c: AdminContext,
    input: {
      action: string;
      outcome: "success" | "failure";
      targetType: string;
      targetId: string | null;
      before?: unknown;
      after?: unknown;
      metadata?: unknown;
    },
  ) {
    const requestContext = getAuditRequestContext(c);
    const result = await services.auditService.recordAuditEntry({
      ...requestContext,
      ...input,
      metadata: mergeAuditMetadata(requestContext.metadata, input.metadata),
    }).catch(() => ({ success: false as const }));

    if (!result.success) {
      return fail(c, "Audit logging unavailable", 503);
    }

    return null;
  }

  return {
    requireAdminAuthApi,
    withJsonBody,
    withQuery,
    withParams,
    withUserIdParam,
    requireAdminActionSecret,
    recordAdminAuthAudit,
    recordMutationAudit,
  };
}

export type AdminRouteHelpers = ReturnType<typeof createAdminRouteHelpers>;

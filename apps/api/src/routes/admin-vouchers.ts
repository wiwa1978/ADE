import type { Hono } from "hono";
import { z } from "zod";

import {
  createVoucherSchema,
  searchUsersQuerySchema,
  updateVoucherSchema,
  voucherIdParamSchema,
  voucherListQuerySchema,
} from "@platform/contracts";

import type { PlatformServices } from "../bootstrap";
import type { AppEnv } from "../context";
import { badRequest, notFound, parseJsonBody, parseQuery, validationError } from "../lib/http";
import { isRecord } from "../lib/utils";
import {
  omitAdminSecret,
  publicMutationResult,
  resultError,
  resultField,
  resultSuccess,
  safeErrorMessage,
  type AdminContext,
  type AdminRouteHelpers,
} from "./admin-helpers";

const adminActionSecretShape = {
  secret: z.string().trim().min(1).max(255),
};

const createVoucherWithSecretSchema = createVoucherSchema.and(z.object(adminActionSecretShape));
const updateVoucherWithSecretSchema = updateVoucherSchema.and(z.object(adminActionSecretShape));

function safeVoucherSummary(value: unknown) {
  if (!isRecord(value)) return null;

  return {
    id: typeof value.id === "string" ? value.id : null,
    code: typeof value.code === "string" ? value.code : null,
    creditAmount: typeof value.creditAmount === "number" ? value.creditAmount : null,
    status: typeof value.status === "string" ? value.status : null,
    maxRedemptions: typeof value.maxRedemptions === "number" || value.maxRedemptions === null ? value.maxRedemptions : null,
    currentRedemptions: typeof value.currentRedemptions === "number" ? value.currentRedemptions : null,
    appliesToAllUsers: typeof value.appliesToAllUsers === "boolean" ? value.appliesToAllUsers : null,
  };
}

export function registerAdminVoucherRoutes(
  router: Hono<AppEnv>,
  services: PlatformServices,
  helpers: AdminRouteHelpers,
) {
  function withVoucherIdParam(c: AdminContext, handler: (voucherId: string) => Response | Promise<Response>) {
    return helpers.withParams(c, voucherIdParamSchema, { voucherId: c.req.param("voucherId") ?? "" }, "Invalid voucher id", ({ voucherId }) => handler(voucherId));
  }

  router.get("/vouchers", async (c) => {
    const parsedQuery = parseQuery(voucherListQuerySchema, {
      limit: c.req.query("limit"),
      offset: c.req.query("offset"),
      search: c.req.query("search"),
      status: c.req.query("status"),
    });

    if (!parsedQuery.success) {
      return validationError(c, "Invalid voucher query");
    }

    const result = await services.vouchersService.getVouchers(
      parsedQuery.data.limit,
      parsedQuery.data.offset,
      parsedQuery.data.search,
      parsedQuery.data.status,
    );
    return c.json({ success: true, data: result });
  });

  router.get("/vouchers/search-users", async (c) => {
    const parsedQuery = parseQuery(searchUsersQuerySchema, {
      query: c.req.query("query"),
      limit: c.req.query("limit"),
    });

    if (!parsedQuery.success) {
      return validationError(c, "Invalid voucher search query");
    }

    const users = await services.vouchersService.searchUsers(parsedQuery.data.query, parsedQuery.data.limit);
    return c.json({ success: true, data: users });
  });

  router.get("/vouchers/:voucherId", async (c) => {
    return withVoucherIdParam(c, async (voucherId) => {
      const result = await services.vouchersService.getVoucherById(voucherId);
      if (!result.success) {
        return notFound(c, resultError(result, "Voucher not found"));
      }

      return c.json(result);
    });
  });

  router.post("/vouchers", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsedBody = parseJsonBody(createVoucherWithSecretSchema, body);

    if (!parsedBody.success) {
      return validationError(c, "Invalid voucher payload");
    }

    const secretFailure = await helpers.requireAdminActionSecret(c, parsedBody.data.secret);
    if (secretFailure) return secretFailure;

    const voucherBody = omitAdminSecret(parsedBody.data);

    let result: Awaited<ReturnType<typeof services.vouchersService.createVoucher>>;
    try {
      result = await services.vouchersService.createVoucher(voucherBody);
    } catch (error) {
      await helpers.recordMutationAudit(c, {
        action: "voucher.create",
        outcome: "failure",
        targetType: "voucher",
        targetId: null,
        after: null,
        metadata: { error: safeErrorMessage(error, "Voucher create failed") },
      });
      throw error;
    }
    const voucher = resultField(result, "voucher");
    const voucherSummary = safeVoucherSummary(voucher);

    const auditFailure = await helpers.recordMutationAudit(c, {
      action: "voucher.create",
      outcome: resultSuccess(result) ? "success" : "failure",
      targetType: "voucher",
      targetId: isRecord(voucher) && typeof voucher.id === "string" ? voucher.id : null,
      after: resultSuccess(result) ? voucherSummary : null,
      metadata: resultSuccess(result)
        ? { code: voucherSummary?.code ?? null }
        : { error: resultError(result, "Voucher create failed") },
    });
    if (auditFailure) return auditFailure;

    if (!resultSuccess(result)) {
      return badRequest(c, resultError(result, "Voucher create failed"));
    }

    return c.json(result);
  });

  router.patch("/vouchers/:voucherId", async (c) => {
    return withVoucherIdParam(c, async (voucherId) => {
      return helpers.withJsonBody(c, updateVoucherWithSecretSchema, "Invalid voucher update payload", async (bodyData) => {
        const secretFailure = await helpers.requireAdminActionSecret(c, bodyData.secret);
        if (secretFailure) return secretFailure;

        const updateBody = omitAdminSecret(bodyData);
        let result: Awaited<ReturnType<typeof services.vouchersService.updateVoucher>>;
        try {
          result = await services.vouchersService.updateVoucher({
            id: voucherId,
            ...updateBody,
          });
        } catch (error) {
          await helpers.recordMutationAudit(c, {
            action: "voucher.update",
            outcome: "failure",
            targetType: "voucher",
            targetId: voucherId,
            before: null,
            after: null,
            metadata: { error: safeErrorMessage(error, "Voucher update failed") },
          });
          throw error;
        }
        const voucher = resultField(result, "voucher");
        const previousVoucher = resultField(result, "previousVoucher");
        const voucherSummary = safeVoucherSummary(voucher);
        const previousVoucherSummary = safeVoucherSummary(previousVoucher);

        const auditFailure = await helpers.recordMutationAudit(c, {
          action: "voucher.update",
          outcome: resultSuccess(result) ? "success" : "failure",
          targetType: "voucher",
          targetId: voucherId,
          before: resultSuccess(result) ? previousVoucherSummary : null,
          after: resultSuccess(result) ? voucherSummary : null,
          metadata: resultSuccess(result)
            ? { code: voucherSummary?.code ?? null }
            : { error: resultError(result, "Voucher update failed") },
        });
        if (auditFailure) return auditFailure;

        if (!resultSuccess(result)) {
          return badRequest(c, resultError(result, "Voucher update failed"));
        }

        return c.json(publicMutationResult(result, ["previousVoucher"]));
      });
    });
  });
}

import type { Hono } from "hono";
import { z } from "zod";

import {
  adminSecretOnlySchema,
  createDiscountSchema,
  discountIdParamSchema,
  discountListQuerySchema,
  generateDiscountCodeSchema,
  updateDiscountSchema,
  validateDiscountCodeSchema,
} from "@platform/contracts";

import type { PlatformServices } from "../bootstrap";
import type { AppEnv } from "../context";
import { badRequest, notFound, parseJsonBody, parseQuery, validationError } from "../lib/http";
import { isRecord } from "../lib/utils";
import { logger } from "../observability/logger";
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

const createDiscountWithSecretSchema = createDiscountSchema.safeExtend(adminActionSecretShape);
const updateDiscountWithSecretSchema = updateDiscountSchema.safeExtend(adminActionSecretShape);

function safeDiscountSummary(value: unknown) {
  if (!isRecord(value)) return null;

  return {
    id: typeof value.id === "string" ? value.id : null,
    code: typeof value.code === "string" ? value.code : null,
    type: typeof value.type === "string" ? value.type : null,
    value: typeof value.value === "number" || typeof value.value === "string" ? value.value : null,
    status: typeof value.status === "string" ? value.status : null,
    maxUses: typeof value.maxUses === "number" || value.maxUses === null ? value.maxUses : null,
    currentUses: typeof value.currentUses === "number" ? value.currentUses : null,
  };
}

export function registerAdminDiscountRoutes(
  router: Hono<AppEnv>,
  services: PlatformServices,
  helpers: AdminRouteHelpers,
) {
  function withDiscountIdParam(c: AdminContext, handler: (discountId: string) => Response | Promise<Response>) {
    return helpers.withParams(c, discountIdParamSchema, { discountId: c.req.param("discountId") ?? "" }, "Invalid discount id", ({ discountId }) => handler(discountId));
  }

  router.get("/discounts", async (c) => {
    const parsedQuery = parseQuery(discountListQuerySchema, {
      limit: c.req.query("limit"),
      offset: c.req.query("offset"),
      search: c.req.query("search"),
      status: c.req.query("status"),
    });

    if (!parsedQuery.success) {
      return validationError(c, "Invalid discount query");
    }

    const result = await services.discountsService.getDiscounts(
      parsedQuery.data.limit,
      parsedQuery.data.offset,
      parsedQuery.data.search,
      parsedQuery.data.status,
    );
    return c.json({ success: true, data: result });
  });

  router.get("/discounts/:discountId", async (c) => {
    return withDiscountIdParam(c, async (discountId) => {
      const result = await services.discountsService.getDiscountById(discountId);
      if (!result.success) {
        return notFound(c, resultError(result, "Discount not found"));
      }

      return c.json(result);
    });
  });

  router.post("/discounts/generate-code", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsedBody = parseJsonBody(generateDiscountCodeSchema, body);

    if (!parsedBody.success) {
      return validationError(c, "Invalid discount code payload");
    }

    try {
      const code = await services.discountsService.generateDiscountCode(parsedBody.data.overridePrefix);
      return c.json({ success: true, data: { code } });
    } catch (error) {
      logger.error({
        requestId: c.get("requestId"),
        error,
      }, "discount_code.generate.failed");
      return badRequest(c, "Failed to generate discount code");
    }
  });

  router.post("/discounts/validate-code", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsedBody = parseJsonBody(validateDiscountCodeSchema, body);

    if (!parsedBody.success) {
      return validationError(c, "Invalid discount validation payload");
    }

    const result = await services.discountsService.validateDiscountCode(parsedBody.data.code, parsedBody.data.excludeId);
    return c.json({ success: true, data: result });
  });

  router.post("/discounts", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsedBody = parseJsonBody(createDiscountWithSecretSchema, body);

    if (!parsedBody.success) {
      return validationError(c, "Invalid discount payload");
    }

    const secretFailure = await helpers.requireAdminActionSecret(c, parsedBody.data.secret);
    if (secretFailure) return secretFailure;

    const bodyData = omitAdminSecret(parsedBody.data);
    let result: Awaited<ReturnType<typeof services.discountsService.createDiscount>>;
    try {
      result = await services.discountsService.createDiscount({
        code: bodyData.code,
        type: bodyData.type,
        value: bodyData.value,
        startDate: bodyData.startDate,
        endDate: bodyData.endDate,
        maxUses: bodyData.maxUses,
      });
    } catch (error) {
      await helpers.recordMutationAudit(c, {
        action: "discount.create",
        outcome: "failure",
        targetType: "discount",
        targetId: null,
        after: null,
        metadata: { error: safeErrorMessage(error, "Discount create failed") },
      });
      throw error;
    }
    const discount = resultField(result, "discount");
    const discountSummary = safeDiscountSummary(discount);

    const auditFailure = await helpers.recordMutationAudit(c, {
      action: "discount.create",
      outcome: resultSuccess(result) ? "success" : "failure",
      targetType: "discount",
      targetId: isRecord(discount) && typeof discount.id === "string" ? discount.id : null,
      after: resultSuccess(result) ? discountSummary : null,
      metadata: resultSuccess(result)
        ? { code: discountSummary?.code ?? null }
        : { error: resultError(result, "Discount create failed") },
    });
    if (auditFailure) return auditFailure;

    if (!resultSuccess(result)) {
      return badRequest(c, resultError(result, "Discount create failed"));
    }

    return c.json(result);
  });

  router.patch("/discounts/:discountId", async (c) => {
    return withDiscountIdParam(c, async (discountId) => {
      return helpers.withJsonBody(c, updateDiscountWithSecretSchema, "Invalid discount update payload", async (bodyData) => {
        const secretFailure = await helpers.requireAdminActionSecret(c, bodyData.secret);
        if (secretFailure) return secretFailure;

        const updateBody = omitAdminSecret(bodyData);
        let result: Awaited<ReturnType<typeof services.discountsService.updateDiscount>>;
        try {
          result = await services.discountsService.updateDiscount({
            id: discountId,
            code: updateBody.code,
            type: updateBody.type,
            value: updateBody.value,
            startDate: updateBody.startDate,
            endDate: updateBody.endDate,
            maxUses: updateBody.maxUses,
            status: updateBody.status,
          });
        } catch (error) {
          await helpers.recordMutationAudit(c, {
            action: "discount.update",
            outcome: "failure",
            targetType: "discount",
            targetId: discountId,
            before: null,
            after: null,
            metadata: { error: safeErrorMessage(error, "Discount update failed") },
          });
          throw error;
        }
        const discount = resultField(result, "discount");
        const previousDiscount = resultField(result, "previousDiscount");
        const discountSummary = safeDiscountSummary(discount);
        const previousDiscountSummary = safeDiscountSummary(previousDiscount);

        const auditFailure = await helpers.recordMutationAudit(c, {
          action: "discount.update",
          outcome: resultSuccess(result) ? "success" : "failure",
          targetType: "discount",
          targetId: discountId,
          before: resultSuccess(result) ? previousDiscountSummary : null,
          after: resultSuccess(result) ? discountSummary : null,
          metadata: resultSuccess(result)
            ? { code: discountSummary?.code ?? null }
            : { error: resultError(result, "Discount update failed") },
        });
        if (auditFailure) return auditFailure;

        if (!resultSuccess(result)) {
          return badRequest(c, resultError(result, "Discount update failed"));
        }

        return c.json(publicMutationResult(result, ["previousDiscount"]));
      });
    });
  });

  router.delete("/discounts/:discountId", async (c) => {
    return withDiscountIdParam(c, async (discountId) => {
      const parsedBody = parseJsonBody(adminSecretOnlySchema, await c.req.json().catch(() => null));
      if (!parsedBody.success) {
        return validationError(c, "Invalid discount delete payload");
      }

      const secretFailure = await helpers.requireAdminActionSecret(c, parsedBody.data.secret);
      if (secretFailure) return secretFailure;

      let result: Awaited<ReturnType<typeof services.discountsService.deleteDiscount>>;
      try {
        result = await services.discountsService.deleteDiscount(discountId);
      } catch (error) {
        await helpers.recordMutationAudit(c, {
          action: "discount.delete",
          outcome: "failure",
          targetType: "discount",
          targetId: discountId,
          before: null,
          metadata: { error: safeErrorMessage(error, "Discount delete failed") },
        });
        throw error;
      }
      const previousDiscount = resultField(result, "previousDiscount");
      const previousDiscountSummary = safeDiscountSummary(previousDiscount);

      const auditFailure = await helpers.recordMutationAudit(c, {
        action: "discount.delete",
        outcome: resultSuccess(result) ? "success" : "failure",
        targetType: "discount",
        targetId: discountId,
        before: resultSuccess(result) ? previousDiscountSummary : null,
        metadata: resultSuccess(result)
          ? { code: previousDiscountSummary?.code ?? null }
          : { error: resultError(result, "Discount delete failed") },
      });
      if (auditFailure) return auditFailure;

      if (!resultSuccess(result)) {
        return badRequest(c, resultError(result, "Discount delete failed"));
      }

      return c.json(publicMutationResult(result, ["previousDiscount"]));
    });
  });
}

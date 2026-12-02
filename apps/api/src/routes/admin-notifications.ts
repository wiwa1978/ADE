import type { Hono } from "hono";
import { z } from "zod";

import {
  notificationsListQuerySchema,
  searchUsersQuerySchema,
  sendNotificationBaseSchema,
  sendNotificationToUsersSchema,
} from "@platform/contracts";

import type { PlatformServices } from "../bootstrap";
import type { AppEnv } from "../context";
import { parseJsonBody, parseQuery, validationError } from "../lib/http";
import { isRecord } from "../lib/utils";
import { getAuditRequestContext } from "../modules/audit/service";
import { numberValue, omitAdminSecret, stringValue, type AdminRouteHelpers } from "./admin-helpers";

type NotificationSendResultWithBatch = {
  sentCount: number;
  skippedCount: number;
  invalidRecipientCount: number;
  invalidRecipientIds: string[];
  batchId?: string | null;
};

const adminActionSecretShape = {
  secret: z.string().trim().min(1).max(255),
};

const sendNotificationBaseWithSecretSchema = sendNotificationBaseSchema.extend(adminActionSecretShape);
const sendNotificationToUsersWithSecretSchema = sendNotificationToUsersSchema.extend(adminActionSecretShape);

function publicNotificationSendResult(result: NotificationSendResultWithBatch) {
  return {
    sentCount: result.sentCount,
    skippedCount: result.skippedCount,
    invalidRecipientCount: result.invalidRecipientCount,
    invalidRecipientIds: result.invalidRecipientIds,
  };
}

function notificationSendHistoryItem(entry: Record<string, unknown>) {
  const after = isRecord(entry.after) ? entry.after : {};
  const metadata = isRecord(entry.metadata) ? entry.metadata : {};
  const scope = after.scope === "selected" ? "selected" : "all";
  const invalidRecipientIds = Array.isArray(metadata.invalidRecipientIds)
    ? metadata.invalidRecipientIds.filter((id): id is string => typeof id === "string")
    : [];

  return {
    id: stringValue(entry.id),
    scope,
    title: stringValue(after.title),
    message: stringValue(after.message),
    sentCount: numberValue(metadata.sentCount),
    skippedCount: numberValue(metadata.skippedCount),
    invalidRecipientCount: numberValue(metadata.invalidRecipientCount),
    invalidRecipientIds,
    createdAt: entry.createdAt instanceof Date ? entry.createdAt.toISOString() : stringValue(entry.createdAt),
  };
}

export function registerAdminNotificationRoutes(
  router: Hono<AppEnv>,
  services: PlatformServices,
  helpers: AdminRouteHelpers,
) {
  router.get("/notifications", async (c) => {
    const parsedQuery = parseQuery(notificationsListQuerySchema, { limit: c.req.query("limit") });

    if (!parsedQuery.success) {
      return validationError(c, "Invalid notifications query");
    }

    const data = await services.notificationsService.getAllNotifications(parsedQuery.data.limit);
    return c.json({ success: true, data });
  });

  router.get("/notifications/sends", async (c) => {
    const parsedQuery = parseQuery(notificationsListQuerySchema, { limit: c.req.query("limit") });

    if (!parsedQuery.success) {
      return validationError(c, "Invalid notification sends query");
    }

    const entries = await services.auditService.listAuditEntries({ actionPrefix: "notification.", limit: parsedQuery.data.limit });
    return c.json({ success: true, data: entries.map((entry: Record<string, unknown>) => notificationSendHistoryItem(entry)) });
  });

  router.get("/notifications/search-users", async (c) => {
    const parsedQuery = parseQuery(searchUsersQuerySchema, {
      query: c.req.query("query"),
      limit: c.req.query("limit"),
    });

    if (!parsedQuery.success) {
      return validationError(c, "Invalid notification search query");
    }

    const users = await services.adminService.searchUsers(parsedQuery.data.query, parsedQuery.data.limit);
    return c.json({ success: true, data: users });
  });

  router.post("/notifications/send-all", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsedBody = parseJsonBody(sendNotificationBaseWithSecretSchema, body);

    if (!parsedBody.success) {
      return validationError(c, "Invalid notification payload");
    }

    const secretFailure = await helpers.requireAdminActionSecret(c, parsedBody.data.secret);
    if (secretFailure) return secretFailure;

    const notificationBody = omitAdminSecret(parsedBody.data);

    const result = await services.notificationsService.sendNotificationToAllUsers({
      ...notificationBody,
    }) as NotificationSendResultWithBatch;
    const publicResult = publicNotificationSendResult(result);

    await services.auditService.recordAuditEntry({
      ...getAuditRequestContext(c),
      action: "notification.send_all",
      outcome: "success",
      targetType: "notification_batch",
      targetId: result.batchId ?? null,
      after: {
        scope: "all",
        title: notificationBody.title,
        message: notificationBody.message,
        type: notificationBody.type ?? "info",
        category: notificationBody.category ?? "system",
        showAsBanner: notificationBody.showAsBanner ?? false,
      },
      metadata: publicResult,
    });

    return c.json({ success: true, data: publicResult });
  });

  router.post("/notifications/send-users", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsedBody = parseJsonBody(sendNotificationToUsersWithSecretSchema, body);

    if (!parsedBody.success) {
      return validationError(c, "Invalid notification payload");
    }

    const secretFailure = await helpers.requireAdminActionSecret(c, parsedBody.data.secret);
    if (secretFailure) return secretFailure;

    const notificationBody = omitAdminSecret(parsedBody.data);

    const result = await services.notificationsService.sendNotificationToUsers({
      ...notificationBody,
    }) as NotificationSendResultWithBatch;
    const publicResult = publicNotificationSendResult(result);

    await services.auditService.recordAuditEntry({
      ...getAuditRequestContext(c),
      action: "notification.send_users",
      outcome: "success",
      targetType: "notification_batch",
      targetId: result.batchId ?? null,
      after: {
        scope: "selected",
        title: notificationBody.title,
        message: notificationBody.message,
        type: notificationBody.type ?? "info",
        category: notificationBody.category ?? "system",
        showAsBanner: notificationBody.showAsBanner ?? false,
      },
      metadata: {
        ...publicResult,
        requestedRecipientCount: notificationBody.userIds.length,
      },
    });

    return c.json({ success: true, data: publicResult });
  });
}

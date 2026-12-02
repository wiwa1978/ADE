import { and, count, desc, eq, ilike, or, type SQL } from "drizzle-orm";
import type { Context, Hono } from "hono";

import {
  adminBackgroundEventsQuerySchema,
  adminEmailDeliveriesQuerySchema,
  adminOperationalEventsQuerySchema,
  adminJobRunsQuerySchema,
  jobRunIdParamSchema,
  jobKeyParamSchema,
  adminRunJobSchema,
  adminSecretOnlySchema,
  backgroundEventIdParamSchema,
} from "@platform/contracts";
import { backgroundEvents, emailDeliveries } from "@platform/platform-db";

import type { PlatformServices } from "../bootstrap";
import type { AppEnv } from "../context";
import { badGateway, conflict, forbidden, notFound, parseJsonBody, parseParams, parseQuery, validationError } from "../lib/http";
import { escapeLikePattern, isoDate } from "../lib/utils";
import { getAuditRequestContext } from "../modules/audit/service";

type BackgroundEventRow = typeof backgroundEvents.$inferSelect;
type EmailDeliveryRow = typeof emailDeliveries.$inferSelect;

function publicBackgroundEvent(event: BackgroundEventRow) {
  return {
    id: event.id,
    eventName: event.eventName,
    status: event.status,
    attempts: event.attempts,
    nextAttemptAt: isoDate(event.nextAttemptAt) ?? new Date(0).toISOString(),
    publishedAt: isoDate(event.publishedAt),
    dispatchId: event.dispatchId,
    lastError: event.lastError,
    payload: event.payload,
    createdAt: isoDate(event.createdAt) ?? new Date(0).toISOString(),
    updatedAt: isoDate(event.updatedAt) ?? new Date(0).toISOString(),
  };
}

function publicEmailDelivery(email: EmailDeliveryRow) {
  return {
    id: email.id,
    to: email.to,
    subject: email.subject,
    status: email.status,
    attempts: email.attempts,
    lastAttemptAt: isoDate(email.lastAttemptAt),
    sentAt: isoDate(email.sentAt),
    failedAt: isoDate(email.failedAt),
    lastError: email.lastError,
    providerMessageId: email.providerMessageId,
    metadata: email.metadata ?? null,
    createdAt: isoDate(email.createdAt) ?? new Date(0).toISOString(),
    updatedAt: isoDate(email.updatedAt) ?? new Date(0).toISOString(),
  };
}

function buildBackgroundEventsWhere(filters: { eventName?: string; status?: BackgroundEventRow["status"] }) {
  const conditions: SQL[] = [];
  if (filters.eventName) conditions.push(ilike(backgroundEvents.eventName, `%${escapeLikePattern(filters.eventName)}%`));
  if (filters.status) conditions.push(eq(backgroundEvents.status, filters.status));
  return conditions.length > 0 ? and(...conditions) : undefined;
}

function buildEmailDeliveriesWhere(filters: { text?: string; status?: EmailDeliveryRow["status"] }) {
  const conditions: SQL[] = [];
  if (filters.status) conditions.push(eq(emailDeliveries.status, filters.status));
  if (filters.text) {
    const pattern = `%${escapeLikePattern(filters.text)}%`;
    conditions.push(or(ilike(emailDeliveries.to, pattern), ilike(emailDeliveries.subject, pattern))!);
  }
  return conditions.length > 0 ? and(...conditions) : undefined;
}

export function registerAdminOperationsRoutes(router: Hono<AppEnv>, services: PlatformServices) {
  router.get("/operations/job-queue-stats", async (c) => {
    return c.json({ success: true, data: await services.jobRunService.stats() });
  });

  router.post("/operations/jobs/:jobKey/run", async (c) => {
    const params = parseParams(jobKeyParamSchema, { jobKey: c.req.param("jobKey") });
    const body = parseJsonBody(adminRunJobSchema, await c.req.json().catch(() => null));
    if (!params.success || !body.success) return validationError(c, "Invalid run job request");
    const verified = await services.adminService.verifyAdminSecret(body.data.secret);
    if (!verified.success) return forbidden(c, verified.error ?? "Invalid admin secret");
    if (!services.jobRegistry.has(params.data.jobKey)) return notFound(c, "Job definition not found");
    const run = await services.jobRunService.enqueue({
      jobKey: params.data.jobKey, triggerType: "manual", payload: body.data.payload, createdByUserId: c.get("authUser")!.id,
    });
    await services.auditService.recordAuditEntry({
      ...getAuditRequestContext(c), action: "job.run", outcome: "success", targetType: "job_run", targetId: run.id,
    });
    return c.json({ success: true, data: run }, 202);
  });

  function jobAction(action: "redrive" | "cancel") {
    return async (c: Context<AppEnv>) => {
      const params = parseParams(jobRunIdParamSchema, { runId: c.req.param("runId") ?? "" });
      const body = parseJsonBody(adminSecretOnlySchema, await c.req.json().catch(() => null));
      if (!params.success || !body.success) return validationError(c, "Invalid job action request");
      const verified = await services.adminService.verifyAdminSecret(body.data.secret);
      if (!verified.success) return forbidden(c, verified.error ?? "Invalid admin secret");
      const existing = await services.jobRunService.get(params.data.runId);
      if (!existing) return notFound(c, "Job run not found");
      if (action === "redrive" && !services.jobRegistry.has(existing.sourceJobKey ?? existing.jobKey)) return conflict(c, "The original job definition is no longer installed");
      const run = action === "redrive"
        ? await services.jobRunService.redrive(existing.id, c.get("authUser")!.id)
        : await services.jobRunService.cancel(existing.id);
      if (!run) return conflict(c, "Job state does not allow this action");
      await services.auditService.recordAuditEntry({
        ...getAuditRequestContext(c), action: `job.${action}`, outcome: "success", targetType: "job_run",
        targetId: existing.id, metadata: { resultRunId: run.jobId, affected: run.affected },
      });
      return c.json({ success: true, data: run }, action === "redrive" ? 202 : 200);
    };
  }
  router.post("/operations/job-runs/:runId/redrive", jobAction("redrive"));
  router.post("/operations/job-runs/:runId/cancel", jobAction("cancel"));

  router.get("/operations/jobs", async (c) => {
    const jobs = await services.jobRunService.definitions();
    return c.json({ success: true, data: { jobs } });
  });

  router.get("/operations/job-runs", async (c) => {
    const parsed = parseQuery(adminJobRunsQuerySchema, {
      limit: c.req.query("limit"), offset: c.req.query("offset"),
      jobKey: c.req.query("jobKey"), status: c.req.query("status"),
    });
    if (!parsed.success) return validationError(c, "Invalid job runs query");
    const result = await services.jobRunService.list(parsed.data);
    return c.json({ success: true, data: result });
  });

  router.get("/operations/job-runs/:runId", async (c) => {
    const parsed = parseParams(jobRunIdParamSchema, { runId: c.req.param("runId") });
    if (!parsed.success) return validationError(c, "Invalid job run id");
    const run = await services.jobRunService.get(parsed.data.runId);
    if (!run) return notFound(c, "Job run not found");
    return c.json({ success: true, data: run });
  });

  router.get("/operations/stats", async (c) => {
    const [eventRows, emailRows] = await Promise.all([
      services.db.select({ status: backgroundEvents.status, count: count() }).from(backgroundEvents).groupBy(backgroundEvents.status),
      services.db.select({ status: emailDeliveries.status, count: count() }).from(emailDeliveries).groupBy(emailDeliveries.status),
    ]);
    const data = {
      events: { total: 0, pending: 0, publishing: 0, published: 0, failed: 0 },
      emails: { total: 0, pending: 0, sending: 0, sent: 0, failed: 0 },
    };
    for (const row of eventRows) {
      const value = Number(row.count ?? 0);
      data.events[row.status] = value;
      data.events.total += value;
    }
    for (const row of emailRows) {
      const value = Number(row.count ?? 0);
      data.emails[row.status] = value;
      data.emails.total += value;
    }
    return c.json({ success: true, data });
  });
  router.get("/operations/activity-stats", async (c) => {
    return c.json({ success: true, data: await services.operationalEventsService.stats() });
  });

  router.get("/operations/activity-events", async (c) => {
    const parsed = parseQuery(adminOperationalEventsQuerySchema, {
      limit: c.req.query("limit"),
      offset: c.req.query("offset"),
      category: c.req.query("category"),
      outcome: c.req.query("outcome"),
      search: c.req.query("search"),
    });
    if (!parsed.success) return validationError(c, "Invalid operational activity query");
    const data = await services.operationalEventsService.list(parsed.data);
    return c.json({
      success: true,
      data: {
        total: data.total,
        events: data.events.map((event) => ({
          ...event,
          createdAt: isoDate(event.createdAt) ?? new Date(0).toISOString(),
          metadata: event.metadata ?? null,
        })),
      },
    });
  });

  router.get("/operations/background-events", async (c) => {
    const parsed = parseQuery(adminBackgroundEventsQuerySchema, {
      limit: c.req.query("limit"),
      offset: c.req.query("offset"),
      eventName: c.req.query("eventName"),
      status: c.req.query("status"),
    });
    if (!parsed.success) return validationError(c, "Invalid background events query");
    const where = buildBackgroundEventsWhere(parsed.data);
    const [rows, totals] = await Promise.all([
      services.db.select().from(backgroundEvents).where(where).orderBy(desc(backgroundEvents.createdAt)).limit(parsed.data.limit).offset(parsed.data.offset),
      services.db.select({ count: count() }).from(backgroundEvents).where(where),
    ]);
    return c.json({ success: true, data: { events: rows.map(publicBackgroundEvent), total: Number(totals[0]?.count ?? 0) } });
  });

  router.post("/operations/background-events/:eventId/redrive", async (c) => {
    const parsedParams = parseParams(backgroundEventIdParamSchema, { eventId: c.req.param("eventId") });
    if (!parsedParams.success) return validationError(c, "Invalid background event id");
    const parsedBody = parseJsonBody(adminSecretOnlySchema, await c.req.json().catch(() => null));
    if (!parsedBody.success) return validationError(c, "Invalid redrive payload");
    const verified = await services.adminService.verifyAdminSecret(parsedBody.data.secret);
    if (!verified.success) return forbidden(c, verified.error ?? "Invalid admin secret");

    try {
      const result = await services.outboxPublisher.redrive(parsedParams.data.eventId);
      await services.auditService.recordAuditEntry({
        ...getAuditRequestContext(c),
        action: "background_event.redrive",
        outcome: "success",
        targetType: "background_event",
        targetId: parsedParams.data.eventId,
      });
      return c.json({ success: true, data: result });
    } catch {
      return badGateway(c, "Failed to redrive background event");
    }
  });

  router.get("/operations/email-deliveries", async (c) => {
    const parsed = parseQuery(adminEmailDeliveriesQuerySchema, {
      limit: c.req.query("limit"),
      offset: c.req.query("offset"),
      status: c.req.query("status"),
      text: c.req.query("text"),
    });
    if (!parsed.success) return validationError(c, "Invalid email deliveries query");
    const where = buildEmailDeliveriesWhere(parsed.data);
    const [rows, totals] = await Promise.all([
      services.db.select().from(emailDeliveries).where(where).orderBy(desc(emailDeliveries.createdAt)).limit(parsed.data.limit).offset(parsed.data.offset),
      services.db.select({ count: count() }).from(emailDeliveries).where(where),
    ]);
    return c.json({ success: true, data: { emails: rows.map(publicEmailDelivery), total: Number(totals[0]?.count ?? 0) } });
  });
}

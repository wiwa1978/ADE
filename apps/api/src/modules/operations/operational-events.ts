import { and, count, desc, eq, gte, ilike, lte, or, sql, type SQL } from "drizzle-orm";

import type {
  AdminOperationalEventsQuery,
  OperationalEventCategory,
  OperationalEventOutcome,
} from "@platform/contracts";
import { operationalEvents, user, type PlatformDb } from "@platform/platform-db";

import { escapeLikePattern } from "../../lib/utils";
import { redactLogValue, redactString } from "../../observability/redaction";
const HOUR_MS = 60 * 60 * 1000;
const DEFAULT_RETENTION_DAYS = 90;
const MAX_TEXT_LENGTH = 1_000;

export type OperationalEventInput = {
  category: OperationalEventCategory;
  action: string;
  outcome: OperationalEventOutcome;
  userId?: string | null;
  source: string;
  targetType?: string | null;
  targetId?: string | null;
  requestId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  durationMs?: number | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  metadata?: Record<string, unknown> | null;
};

export type OperationalMetricDefinition = {
  key: string;
  label: string;
  description: string;
  action: string;
  outcome: OperationalEventOutcome;
  metadataField?: string;
};

function safeText(value: string | null | undefined, maxLength = MAX_TEXT_LENGTH) {
  if (!value) return null;
  return redactString(value).slice(0, maxLength);
}

function safeMetadata(value: Record<string, unknown> | null | undefined) {
  if (!value) return null;
  const redacted = redactLogValue(value);
  return typeof redacted === "object" && redacted !== null && !Array.isArray(redacted)
    ? redacted as Record<string, unknown>
    : null;
}

function listWhere(filters: AdminOperationalEventsQuery) {
  const conditions: SQL[] = [];
  if (filters.category) conditions.push(eq(operationalEvents.category, filters.category));
  if (filters.outcome) conditions.push(eq(operationalEvents.outcome, filters.outcome));
  if (filters.search) {
    const pattern = `%${escapeLikePattern(filters.search)}%`;
    conditions.push(or(
      ilike(operationalEvents.action, pattern),
      ilike(operationalEvents.targetId, pattern),
      ilike(operationalEvents.errorCode, pattern),
      ilike(operationalEvents.errorMessage, pattern),
      ilike(user.name, pattern),
      ilike(user.email, pattern),
    )!);
  }
  return conditions.length > 0 ? and(...conditions) : undefined;
}

export function createOperationalEventsService(deps: { db: PlatformDb; metrics?: readonly OperationalMetricDefinition[]; now?: () => Date; warn?: (metadata: unknown, message: string) => void }) {
  const currentTime = deps.now ?? (() => new Date());

  async function record(input: OperationalEventInput) {
    try {
      const [event] = await deps.db.insert(operationalEvents).values({
        category: input.category,
        action: safeText(input.action, 200) ?? "unknown",
        outcome: input.outcome,
        userId: input.userId ?? null,
        source: safeText(input.source, 100) ?? "unknown",
        targetType: safeText(input.targetType, 100),
        targetId: safeText(input.targetId, 255),
        requestId: safeText(input.requestId, 255),
        ip: safeText(input.ip, 255),
        userAgent: safeText(input.userAgent, 500),
        durationMs: input.durationMs == null ? null : Math.max(0, Math.trunc(input.durationMs)),
        errorCode: safeText(input.errorCode, 100),
        errorMessage: safeText(input.errorMessage),
        metadata: safeMetadata(input.metadata),
      }).returning();
      return { success: true as const, event };
    } catch (error) {
      deps.warn?.({ error, action: input.action }, "operational_event.persist_failed");
      return { success: false as const, error: "Failed to record operational event" };
    }
  }

  async function list(filters: AdminOperationalEventsQuery) {
    const where = listWhere(filters);
    const [rows, totals] = await Promise.all([
      deps.db.select({
        id: operationalEvents.id,
        category: operationalEvents.category,
        action: operationalEvents.action,
        outcome: operationalEvents.outcome,
        userId: operationalEvents.userId,
        userName: user.name,
        userEmail: user.email,
        source: operationalEvents.source,
        targetType: operationalEvents.targetType,
        targetId: operationalEvents.targetId,
        requestId: operationalEvents.requestId,
        ip: operationalEvents.ip,
        userAgent: operationalEvents.userAgent,
        durationMs: operationalEvents.durationMs,
        errorCode: operationalEvents.errorCode,
        errorMessage: operationalEvents.errorMessage,
        metadata: operationalEvents.metadata,
        createdAt: operationalEvents.createdAt,
      })
        .from(operationalEvents)
        .leftJoin(user, eq(user.id, operationalEvents.userId))
        .where(where)
        .orderBy(desc(operationalEvents.createdAt))
        .limit(filters.limit)
        .offset(filters.offset),
      deps.db.select({ total: count() })
        .from(operationalEvents)
        .leftJoin(user, eq(user.id, operationalEvents.userId))
        .where(where),
    ]);
    return { events: rows, total: Number(totals[0]?.total ?? 0) };
  }

  async function stats(windowHours = 24) {
    const normalizedWindow = Math.min(Math.max(Math.trunc(windowHours), 1), 24 * 31);
    const since = new Date(currentTime().getTime() - normalizedWindow * HOUR_MS);
    const [row] = await deps.db.select({
      events: sql<number>`count(*)::int`,
      successfulLogins: sql<number>`count(*) filter (where ${operationalEvents.action} = 'authentication.login' and ${operationalEvents.outcome} = 'success')::int`,
      failures: sql<number>`count(*) filter (where ${operationalEvents.outcome} = 'failure')::int`,
    }).from(operationalEvents).where(gte(operationalEvents.createdAt, since));
    const definitions = deps.metrics ?? [];
    const selections = Object.fromEntries(definitions.map((metric) => [metric.key, metric.metadataField
      ? sql<number>`coalesce(sum(case when ${operationalEvents.action} = ${metric.action} and ${operationalEvents.outcome} = ${metric.outcome} then coalesce((${operationalEvents.metadata}->>${metric.metadataField})::numeric, 0) else 0 end), 0)`
      : sql<number>`count(*) filter (where ${operationalEvents.action} = ${metric.action} and ${operationalEvents.outcome} = ${metric.outcome})::int`,
    ]));
    const [contributions] = definitions.length ? await deps.db.select(selections).from(operationalEvents).where(gte(operationalEvents.createdAt, since)) : [];
    return {
      windowHours: normalizedWindow,
      events: Number(row?.events ?? 0),
      successfulLogins: Number(row?.successfulLogins ?? 0),
      metrics: definitions.map((metric) => ({ key: metric.key, label: metric.label, description: metric.description, value: Number(contributions?.[metric.key] ?? 0) })),
      failures: Number(row?.failures ?? 0),
    };
  }

  async function cleanup(retentionDays = DEFAULT_RETENTION_DAYS) {
    const normalizedRetention = Math.max(Math.trunc(retentionDays), 1);
    const cutoff = new Date(currentTime().getTime() - normalizedRetention * 24 * HOUR_MS);
    const deleted = await deps.db.delete(operationalEvents)
      .where(lte(operationalEvents.createdAt, cutoff))
      .returning({ id: operationalEvents.id });
    return { deleted: deleted.length };
  }

  return { record, list, stats, cleanup };
}

export type OperationalEventsService = ReturnType<typeof createOperationalEventsService>;

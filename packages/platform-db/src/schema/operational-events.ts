import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";

import { user } from "./auth";
import { createdAt, id } from "./helpers";

export type OperationalEventCategory = "authentication" | "integration" | "synchronization";
export type OperationalEventOutcome = "started" | "success" | "failure";

export const operationalEvents = pgTable(
  "operational_events",
  {
    id,
    category: text("category").$type<OperationalEventCategory>().notNull(),
    action: text("action").notNull(),
    outcome: text("outcome").$type<OperationalEventOutcome>().notNull(),
    userId: uuid("user_id").references(() => user.id, { onDelete: "set null" }),
    source: text("source").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    requestId: text("request_id"),
    ip: text("ip"),
    userAgent: text("user_agent"),
    durationMs: integer("duration_ms"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    createdAt,
  },
  (table) => [
    index("operational_events_created_at_idx").on(table.createdAt),
    index("operational_events_category_outcome_created_idx").on(table.category, table.outcome, table.createdAt),
    index("operational_events_user_created_idx").on(table.userId, table.createdAt),
    check("operational_events_category_check", sql`${table.category} in ('authentication', 'integration', 'synchronization')`),
    check("operational_events_outcome_check", sql`${table.outcome} in ('started', 'success', 'failure')`),
    check("operational_events_duration_nonnegative", sql`${table.durationMs} is null or ${table.durationMs} >= 0`),
  ],
);

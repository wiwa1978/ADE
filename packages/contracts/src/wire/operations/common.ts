import { z } from "zod";

import { paginationQuerySchema } from "../common/pagination";
import { successResultSchema } from "../common/result";

export const operationalEventCategorySchema = z.enum([
  "authentication",
  "integration",
  "synchronization",
]);

export const operationalEventOutcomeSchema = z.enum([
  "started",
  "success",
  "failure",
]);

export const adminOperationalEventsQuerySchema = paginationQuerySchema.extend({
  category: operationalEventCategorySchema.optional(),
  outcome: operationalEventOutcomeSchema.optional(),
  search: z.string().trim().min(1).max(200).optional(),
});

export const adminOperationalEventSchema = z.object({
  id: z.string().uuid(),
  category: operationalEventCategorySchema,
  action: z.string(),
  outcome: operationalEventOutcomeSchema,
  userId: z.string().uuid().nullable(),
  userName: z.string().nullable(),
  userEmail: z.string().email().nullable(),
  source: z.string(),
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  requestId: z.string().nullable(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()).nullable(),
  createdAt: z.string().datetime(),
});

export const adminOperationalEventsListSchema = z.object({
  events: z.array(adminOperationalEventSchema),
  total: z.number().int().nonnegative(),
});

export const adminOperationalActivityStatsSchema = z.object({
  windowHours: z.number().int().positive(),
  events: z.number().int().nonnegative(),
  successfulLogins: z.number().int().nonnegative(),
  metrics: z.array(z.object({ key: z.string(), label: z.string(), description: z.string(), value: z.number().finite() })).default([]),
  failures: z.number().int().nonnegative(),
});

export const adminOperationalEventsListResponseSchema = successResultSchema(adminOperationalEventsListSchema);
export const adminOperationalActivityStatsResponseSchema = successResultSchema(adminOperationalActivityStatsSchema);

export type OperationalEventCategory = z.infer<typeof operationalEventCategorySchema>;
export type OperationalEventOutcome = z.infer<typeof operationalEventOutcomeSchema>;
export type AdminOperationalEventsQuery = z.infer<typeof adminOperationalEventsQuerySchema>;
export type AdminOperationalEvent = z.infer<typeof adminOperationalEventSchema>;
export type AdminOperationalEventsList = z.infer<typeof adminOperationalEventsListSchema>;
export type AdminOperationalActivityStats = z.infer<typeof adminOperationalActivityStatsSchema>;

import { z } from "zod";

import { successResultSchema } from "../common/result";
import { creditBalanceSchema, creditPurchaseSchema, creditTransactionSchema } from "../billing/responses";
import { adminJobRunStatusSchema, billingReconciliationIssueStatusSchema } from "./requests";

export const adminJobRunSchema = z.object({
  id: z.string().uuid(),
  jobKey: z.string(),
  triggerType: z.enum(["cron", "event", "manual"]),
  executionBackend: z.literal("pg-boss"),
  status: adminJobRunStatusSchema,
  attempt: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  scheduledFor: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  heartbeatAt: z.string().nullable(),
  lastError: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()),
  resultSummary: z.record(z.string(), z.unknown()).nullable(),
  correlationId: z.string().nullable(),
  sourceEventId: z.string().uuid().nullable(),
  createdByUserId: z.string().nullable(),
  createdAt: z.string(),
  sourceJobKey: z.string().nullable(),
  sourceRunId: z.string().uuid().nullable(),
  sourceRetryCount: z.number().int().nonnegative().nullable(),
  rootRunId: z.string().uuid().nullable(),
  isDeadLetter: z.boolean(),
  workItem: z.object({
    label: z.string(),
    referenceId: z.string().nullable(),
    summary: z.string(),
    sourceStatus: z.string().nullable(),
  }),
});
export const adminJobDefinitionSchema = z.object({
  key: z.string(),
  name: z.string(),
  description: z.string(),
  triggers: z.array(z.discriminatedUnion("type", [
    z.object({ type: z.literal("cron"), expression: z.string(), timezone: z.string() }),
    z.object({ type: z.literal("event"), eventName: z.string() }),
    z.object({ type: z.literal("manual") }),
  ])),
  maxAttempts: z.number().int().positive(),
  executionBackend: z.literal("pg-boss"),
  nextDueAt: z.string().nullable(),
  lastRun: adminJobRunSchema.nullable(),
});
export const adminJobsListSchema = z.object({ jobs: z.array(adminJobDefinitionSchema) });
export const adminJobRunsListSchema = z.object({ runs: z.array(adminJobRunSchema), total: z.number().int().nonnegative() });
export const adminJobsListResponseSchema = successResultSchema(adminJobsListSchema);
export const adminJobRunsListResponseSchema = successResultSchema(adminJobRunsListSchema);
export const adminJobRunResponseSchema = successResultSchema(adminJobRunSchema);
export const adminJobActionResponseSchema = successResultSchema(z.object({ affected: z.number().int().nonnegative(), jobId: z.string().uuid().nullable() }));
const adminJobStateCountsSchema = z.object({
  created: z.number().int().nonnegative(), active: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(), failed: z.number().int().nonnegative(),
  retry: z.number().int().nonnegative(),
  cancelled: z.number().int().nonnegative(),
});
export const adminJobQueueStatsSchema = z.object({
  counts: adminJobStateCountsSchema,
  oldestPendingAt: z.string().nullable(),
  deadLettered: z.number().int().nonnegative(),
  ready: z.number().int().nonnegative(),
  delayed: z.number().int().nonnegative(),
  queues: z.array(z.object({
    key: z.string(), counts: adminJobStateCountsSchema, deadLettered: z.number().int().nonnegative(),
    ready: z.number().int().nonnegative(), delayed: z.number().int().nonnegative(), oldestPendingAt: z.string().nullable(),
  })),
  workers: z.array(z.object({
    id: z.string().uuid(), name: z.string().nullable(), host: z.string(), live: z.boolean(),
    heartbeatAt: z.string(), activeJobs: z.number().int().nonnegative(),
    queues: z.array(z.string()),
  })),
});
export const adminJobQueueStatsResponseSchema = successResultSchema(adminJobQueueStatsSchema);
export type AdminJobQueueStats = z.infer<typeof adminJobQueueStatsSchema>;
export type AdminJobRun = z.infer<typeof adminJobRunSchema>;
export type AdminJobRunStatus = AdminJobRun["status"];
export type AdminJobDefinition = z.infer<typeof adminJobDefinitionSchema>;
export type AdminJobsList = z.infer<typeof adminJobsListSchema>;
export type AdminJobRunsList = z.infer<typeof adminJobRunsListSchema>;

export const adminDashboardStatsSchema = z.object({
  totalUsers: z.number().int().nonnegative(),
  thisMonthUsers: z.number().int().nonnegative(),
  lastMonthUsers: z.number().int().nonnegative(),
  totalBannedUsers: z.number().int().nonnegative(),
  totalCompletedPurchases: z.number().int().nonnegative(),
  lastMonthCompletedPurchases: z.number().int().nonnegative(),
  totalPendingPurchases: z.number().int().nonnegative(),
  totalFailedPurchases: z.number().int().nonnegative(),
  totalRefundedPurchases: z.number().int().nonnegative(),
  totalUsageTransactions: z.number().int().nonnegative(),
  lastMonthUsageTransactions: z.number().int().nonnegative(),
  totalBonusTransactions: z.number().int().nonnegative(),
  totalPurchaseTransactions: z.number().int().nonnegative(),
  lastMonthPurchaseTransactions: z.number().int().nonnegative(),
  totalRefundTransactions: z.number().int().nonnegative(),
});

export const adminUserStatsSchema = z.object({
  totalUsers: z.number().int().nonnegative(),
  totalAdmins: z.number().int().nonnegative(),
  totalBanned: z.number().int().nonnegative(),
});

export const adminUserListItemSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  email: z.string(),
  image: z.string().nullable(),
  role: z.string().nullable(),
  banned: z.boolean().nullable(),
  emailVerified: z.boolean(),
  fullProductAccess: z.boolean().default(false),
  createdAt: z.string(),
});

export const adminUsersListSchema = z.object({
  users: z.array(adminUserListItemSchema),
  total: z.number().int().nonnegative(),
});

export const adminUserDetailSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  email: z.string(),
  emailVerified: z.boolean(),
  fullProductAccess: z.boolean().default(false),
  image: z.string().nullable(),
  role: z.string().nullable(),
  banned: z.boolean().nullable(),
  banReason: z.string().nullable(),
  banExpires: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const adminSearchUserSchema = z.object({
  id: z.string().uuid(),
  name: z.string().nullable(),
  email: z.string(),
});

export const adminWebhookEventStatusSchema = z.enum(["processing", "processed", "failed"]);

export const adminWebhookEventSchema = z.object({
  id: z.string().uuid(),
  provider: z.string(),
  providerEventId: z.string(),
  eventType: z.string(),
  paymentId: z.string().nullable(),
  signatureTimestamp: z.string().nullable(),
  sanitizedPayload: z.unknown().nullable(),
  requestId: z.string().nullable(),
  correlationId: z.string().nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  processingStatus: adminWebhookEventStatusSchema,
  errorDetails: z.unknown().nullable(),
  processedAt: z.string().nullable(),
  failedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const adminWebhookEventsListSchema = z.object({
  events: z.array(adminWebhookEventSchema),
  total: z.number().int().nonnegative(),
});

export const adminWebhookStatsSchema = z.object({
  total: z.number().int().nonnegative(),
  processing: z.number().int().nonnegative(),
  processed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
});

export const adminBackgroundEventStatusSchema = z.enum(["pending", "publishing", "published", "failed"]);
export const adminEmailDeliveryStatusSchema = z.enum(["pending", "sending", "sent", "failed"]);

export const adminBackgroundEventSchema = z.object({
  id: z.string().uuid(),
  eventName: z.string(),
  status: adminBackgroundEventStatusSchema,
  attempts: z.number().int().nonnegative(),
  nextAttemptAt: z.string(),
  publishedAt: z.string().nullable(),
  dispatchId: z.string().nullable(),
  lastError: z.string().nullable(),
  payload: z.unknown(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const adminEmailDeliverySchema = z.object({
  id: z.string().uuid(),
  to: z.string(),
  subject: z.string(),
  status: adminEmailDeliveryStatusSchema,
  attempts: z.number().int().nonnegative(),
  lastAttemptAt: z.string().nullable(),
  sentAt: z.string().nullable(),
  failedAt: z.string().nullable(),
  lastError: z.string().nullable(),
  providerMessageId: z.string().nullable(),
  metadata: z.unknown().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const adminBackgroundEventsListSchema = z.object({
  events: z.array(adminBackgroundEventSchema),
  total: z.number().int().nonnegative(),
});

export const adminEmailDeliveriesListSchema = z.object({
  emails: z.array(adminEmailDeliverySchema),
  total: z.number().int().nonnegative(),
});

export const adminOperationsStatsSchema = z.object({
  events: z.object({
    total: z.number().int().nonnegative(),
    pending: z.number().int().nonnegative(),
    publishing: z.number().int().nonnegative(),
    published: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
  }),
  emails: z.object({
    total: z.number().int().nonnegative(),
    pending: z.number().int().nonnegative(),
    sending: z.number().int().nonnegative(),
    sent: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
  }),
});

export const adminBillingReconciliationRunSchema = z.object({
  id: z.string().uuid(),
  provider: z.string(),
  checkedAt: z.string(),
  windowStart: z.string(),
  issueCount: z.number().int().nonnegative(),
  /** Issues the run could not close itself. This is the number that decides whether a run pages. */
  unresolvedCount: z.number().int().nonnegative(),
  repairsAttempted: z.number().int().nonnegative(),
  repairsSucceeded: z.number().int().nonnegative(),
  repairsFailed: z.number().int().nonnegative(),
  repairsUnrepairable: z.number().int().nonnegative(),
  counts: z.record(z.string(), z.number()),
});

export const adminBillingReconciliationIssueSchema = z.object({
  id: z.string().uuid(),
  provider: z.string(),
  type: z.string(),
  resourceId: z.string(),
  localResourceType: z.string().nullable(),
  message: z.string(),
  status: billingReconciliationIssueStatusSchema,
  /** True when no automatic repair exists: a retry will never clear it, only an operator will. */
  unrepairable: z.boolean(),
  firstSeenAt: z.string(),
  lastSeenAt: z.string(),
  acknowledgedAt: z.string().nullable(),
  acknowledgedBy: z.string().nullable(),
  acknowledgementNote: z.string().nullable(),
});

export const adminBillingReconciliationSchema = z.object({
  latestRun: adminBillingReconciliationRunSchema.nullable(),
  recentRuns: z.array(adminBillingReconciliationRunSchema),
  issues: z.array(adminBillingReconciliationIssueSchema),
  total: z.number().int().nonnegative(),
});

export const adminDashboardStatsResponseSchema = successResultSchema(adminDashboardStatsSchema);
export const adminUsersListResponseSchema = successResultSchema(adminUsersListSchema);
export const adminUserStatsResponseSchema = successResultSchema(adminUserStatsSchema);
export const adminUserDetailResponseSchema = successResultSchema(adminUserDetailSchema);
export const adminUserCreditBalanceResponseSchema = successResultSchema(creditBalanceSchema);
export const adminUserCreditHistoryResponseSchema = successResultSchema(z.array(creditTransactionSchema));
export const adminUserCreditPurchasesResponseSchema = successResultSchema(z.array(creditPurchaseSchema));
export const adminSearchUsersResponseSchema = successResultSchema(z.array(adminSearchUserSchema));
export const adminWebhookEventsListResponseSchema = successResultSchema(adminWebhookEventsListSchema);
export const adminWebhookStatsResponseSchema = successResultSchema(adminWebhookStatsSchema);
export const adminWebhookEventDetailResponseSchema = successResultSchema(adminWebhookEventSchema);
export const adminBackgroundEventsListResponseSchema = successResultSchema(adminBackgroundEventsListSchema);
export const adminEmailDeliveriesListResponseSchema = successResultSchema(adminEmailDeliveriesListSchema);
export const adminOperationsStatsResponseSchema = successResultSchema(adminOperationsStatsSchema);
export const adminBillingReconciliationResponseSchema = successResultSchema(adminBillingReconciliationSchema);
export const adminBillingReconciliationIssueResponseSchema = successResultSchema(adminBillingReconciliationIssueSchema);

export type AdminDashboardStats = z.infer<typeof adminDashboardStatsSchema>;
export type AdminUsersList = z.infer<typeof adminUsersListSchema>;
export type AdminUserStats = z.infer<typeof adminUserStatsSchema>;
export type AdminUserDetail = z.infer<typeof adminUserDetailSchema>;
export type AdminUserListItem = z.infer<typeof adminUserListItemSchema>;
export type AdminSearchUser = z.infer<typeof adminSearchUserSchema>;
export type AdminWebhookEventStatus = z.infer<typeof adminWebhookEventStatusSchema>;
export type AdminWebhookEvent = z.infer<typeof adminWebhookEventSchema>;
export type AdminWebhookEventsList = z.infer<typeof adminWebhookEventsListSchema>;
export type AdminWebhookStats = z.infer<typeof adminWebhookStatsSchema>;
export type AdminBackgroundEventStatus = z.infer<typeof adminBackgroundEventStatusSchema>;
export type AdminEmailDeliveryStatus = z.infer<typeof adminEmailDeliveryStatusSchema>;
export type AdminBackgroundEvent = z.infer<typeof adminBackgroundEventSchema>;
export type AdminEmailDelivery = z.infer<typeof adminEmailDeliverySchema>;
export type AdminBackgroundEventsList = z.infer<typeof adminBackgroundEventsListSchema>;
export type AdminEmailDeliveriesList = z.infer<typeof adminEmailDeliveriesListSchema>;
export type AdminOperationsStats = z.infer<typeof adminOperationsStatsSchema>;
export type AdminBillingReconciliationRun = z.infer<typeof adminBillingReconciliationRunSchema>;
export type AdminBillingReconciliationIssue = z.infer<typeof adminBillingReconciliationIssueSchema>;
export type AdminBillingReconciliation = z.infer<typeof adminBillingReconciliationSchema>;

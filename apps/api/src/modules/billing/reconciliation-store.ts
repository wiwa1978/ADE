import { and, desc, eq, inArray, lt, ne, sql } from "drizzle-orm";

import { billingReconciliationIssues, billingReconciliationRuns } from "@platform/platform-db";
import type { PlatformDb } from "@platform/platform-db";
import type { BillingReconciliationIssueStatus } from "@platform/platform-db";
import type { BillingReconciliationResult } from "./reconciliation";

export type BillingReconciliationRunRecord = {
  id: string;
  provider: string;
  checkedAt: Date;
  windowStart: Date;
  issueCount: number;
  unresolvedCount: number;
  repairsAttempted: number;
  repairsSucceeded: number;
  repairsFailed: number;
  repairsUnrepairable: number;
  counts: Record<string, number>;
};

export type BillingReconciliationIssueRecord = {
  id: string;
  provider: string;
  type: string;
  resourceId: string;
  localResourceType: string | null;
  message: string;
  status: BillingReconciliationIssueStatus;
  unrepairable: boolean;
  firstSeenAt: Date;
  lastSeenAt: Date;
  acknowledgedAt: Date | null;
  acknowledgedBy: string | null;
  acknowledgementNote: string | null;
};

export type BillingReconciliationStore = {
  recordRun: (result: BillingReconciliationResult, provider: string) => Promise<void>;
  latestRun: (provider?: string) => Promise<BillingReconciliationRunRecord | null>;
  listRuns: (input: { limit: number }) => Promise<BillingReconciliationRunRecord[]>;
  listIssues: (input: {
    limit: number;
    offset: number;
    status?: BillingReconciliationIssueStatus;
  }) => Promise<{ issues: BillingReconciliationIssueRecord[]; total: number }>;
  acknowledgeIssue: (input: {
    id: string;
    userId: string;
    note?: string | null;
  }) => Promise<BillingReconciliationIssueRecord | null>;
  reopenIssue: (input: { id: string }) => Promise<BillingReconciliationIssueRecord | null>;
};

type BillingReconciliationStoreDeps = {
  db: PlatformDb;
};

const issueColumns = {
  id: billingReconciliationIssues.id,
  provider: billingReconciliationIssues.provider,
  type: billingReconciliationIssues.type,
  resourceId: billingReconciliationIssues.resourceId,
  localResourceType: billingReconciliationIssues.localResourceType,
  message: billingReconciliationIssues.message,
  status: billingReconciliationIssues.status,
  unrepairable: billingReconciliationIssues.unrepairable,
  firstSeenAt: billingReconciliationIssues.firstSeenAt,
  lastSeenAt: billingReconciliationIssues.lastSeenAt,
  acknowledgedAt: billingReconciliationIssues.acknowledgedAt,
  acknowledgedBy: billingReconciliationIssues.acknowledgedBy,
  acknowledgementNote: billingReconciliationIssues.acknowledgementNote,
};

const runColumns = {
  id: billingReconciliationRuns.id,
  provider: billingReconciliationRuns.provider,
  checkedAt: billingReconciliationRuns.checkedAt,
  windowStart: billingReconciliationRuns.windowStart,
  issueCount: billingReconciliationRuns.issueCount,
  unresolvedCount: billingReconciliationRuns.unresolvedCount,
  repairsAttempted: billingReconciliationRuns.repairsAttempted,
  repairsSucceeded: billingReconciliationRuns.repairsSucceeded,
  repairsFailed: billingReconciliationRuns.repairsFailed,
  repairsUnrepairable: billingReconciliationRuns.repairsUnrepairable,
  counts: billingReconciliationRuns.counts,
};

export function createBillingReconciliationStore(
  deps: BillingReconciliationStoreDeps,
): BillingReconciliationStore {
  /**
   * A run is the source of truth for what is currently wrong inside its window, so persisting one
   * is a sync rather than an append: upsert everything the run still considers unresolved, then
   * close whatever it stopped reporting. One transaction, so the queue is never briefly empty.
   */
  async function recordRun(result: BillingReconciliationResult, provider: string) {
    // `result.unresolved` is deliberately used instead of `issues` minus `repairs.details`: the
    // details list is capped for logging, so deriving the queue from it would silently reopen
    // repaired drift on any run that exceeds the cap.

    await deps.db.transaction(async (tx) => {
      await tx.insert(billingReconciliationRuns).values({
        provider,
        checkedAt: result.checkedAt,
        windowStart: result.windowStart,
        issueCount: result.issues.length,
        unresolvedCount: result.unresolved.length,
        repairsAttempted: result.repairs.attempted,
        repairsSucceeded: result.repairs.succeeded,
        repairsFailed: result.repairs.failed,
        repairsUnrepairable: result.repairs.unrepairable,
        counts: result.counts,
      });

      for (const issue of result.unresolved) {
        await tx
          .insert(billingReconciliationIssues)
          .values({
            provider,
            type: issue.type,
            resourceId: issue.resourceId,
            localResourceType: issue.localResourceType ?? null,
            message: issue.message,
            status: "open",
            unrepairable: issue.unrepairable,
            firstSeenAt: result.checkedAt,
            lastSeenAt: result.checkedAt,
          })
          .onConflictDoUpdate({
            target: [
              billingReconciliationIssues.provider,
              billingReconciliationIssues.type,
              billingReconciliationIssues.resourceId,
            ],
            set: {
              message: issue.message,
              localResourceType: issue.localResourceType ?? null,
              unrepairable: issue.unrepairable,
              lastSeenAt: result.checkedAt,
              updatedAt: result.checkedAt,
              // A resolved issue that drifts back is a new incident and must page again. An
              // acknowledged one stays acknowledged: someone is already on it.
              status: sql`case when ${billingReconciliationIssues.status} = 'acknowledged'
                then 'acknowledged' else 'open' end`,
              resolvedAt: sql`case when ${billingReconciliationIssues.status} = 'acknowledged'
                then ${billingReconciliationIssues.resolvedAt} else null end`,
            },
          });
      }

      // Anything this provider's run stopped reporting is closed. Every row the loop above touched
      // carries this run's `checkedAt`, so an older `last_seen_at` is exactly "not seen this run".
      // The run re-derives every issue inside its window from scratch, so silence means the drift
      // is gone - or that the resource aged out of the window, which is the deliberate limit of
      // automatic closure.
      await tx
        .update(billingReconciliationIssues)
        .set({ status: "resolved", resolvedAt: result.checkedAt, updatedAt: result.checkedAt })
        .where(and(
          eq(billingReconciliationIssues.provider, provider),
          ne(billingReconciliationIssues.status, "resolved"),
          lt(billingReconciliationIssues.lastSeenAt, result.checkedAt),
        ));
    });
  }

  async function latestRun(provider?: string) {
    const [row] = await deps.db
      .select(runColumns)
      .from(billingReconciliationRuns)
      .where(provider ? eq(billingReconciliationRuns.provider, provider) : undefined)
      .orderBy(desc(billingReconciliationRuns.checkedAt))
      .limit(1);

    return row ?? null;
  }

  async function listRuns(input: { limit: number }) {
    return deps.db
      .select(runColumns)
      .from(billingReconciliationRuns)
      .orderBy(desc(billingReconciliationRuns.checkedAt))
      .limit(input.limit);
  }

  async function listIssues(input: {
    limit: number;
    offset: number;
    status?: BillingReconciliationIssueStatus;
  }) {
    const filter = input.status ? eq(billingReconciliationIssues.status, input.status) : undefined;

    const [issues, [totals]] = await Promise.all([
      deps.db
        .select(issueColumns)
        .from(billingReconciliationIssues)
        .where(filter)
        .orderBy(desc(billingReconciliationIssues.lastSeenAt))
        .limit(input.limit)
        .offset(input.offset),
      deps.db
        .select({ total: sql<number>`count(*)::int` })
        .from(billingReconciliationIssues)
        .where(filter),
    ]);

    return { issues, total: totals?.total ?? 0 };
  }

  async function acknowledgeIssue(input: { id: string; userId: string; note?: string | null }) {
    const now = new Date();
    const [row] = await deps.db
      .update(billingReconciliationIssues)
      .set({
        status: "acknowledged",
        acknowledgedAt: now,
        acknowledgedBy: input.userId,
        acknowledgementNote: input.note ?? null,
        updatedAt: now,
      })
      .where(
        and(
          eq(billingReconciliationIssues.id, input.id),
          inArray(billingReconciliationIssues.status, ["open", "acknowledged"]),
        ),
      )
      .returning(issueColumns);

    return row ?? null;
  }

  async function reopenIssue(input: { id: string }) {
    const [row] = await deps.db
      .update(billingReconciliationIssues)
      .set({
        status: "open",
        acknowledgedAt: null,
        acknowledgedBy: null,
        acknowledgementNote: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(billingReconciliationIssues.id, input.id),
          eq(billingReconciliationIssues.status, "acknowledged"),
        ),
      )
      .returning(issueColumns);

    return row ?? null;
  }

  return { recordRun, latestRun, listRuns, listIssues, acknowledgeIssue, reopenIssue };
}

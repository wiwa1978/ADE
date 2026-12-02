import { loadArchivedSubscriptionReceipts } from "./invoice-reversals";
import { and, eq, gte, inArray, lt, or } from "drizzle-orm";

import {
  checkoutIntents,
  creditPurchases,
  creditTransactions,
  subscriptionPayments,
  transactionOrders,
  userSubscriptions,
  type PlatformDb,
  type SubscriptionStatus,
  type TransactionOrderStatus,
} from "@platform/platform-db";

import { subscriptionPlanForProductId } from "../../config/billing";
import { logger } from "../../observability/logger";
import type { OperationalEventInput } from "../operations/operational-events";
import type {
  PaymentProvider,
  ProviderListParams,
  ProviderListResult,
  ProviderPaymentListItem,
  ProviderPaymentStatus,
  ProviderSubscriptionListItem,
  ProviderSubscriptionStatus,
} from "../payments/provider";
import type { UpsertUserSubscriptionInput } from "./subscription-service";

/**
 * The repair matrix. Repairs run through the same service functions the webhook path uses, so the
 * ordering guard, the status transitions and the audit trail keep living in one place.
 *
 * Repaired, because each is pure state synchronisation:
 * - `subscription_status_mismatch` -> `upsertUserSubscription`
 * - `payment_status_mismatch` (provider refunded, local completed, `subscription_payment` only)
 *   -> `recordSubscriptionPaymentReversal`, which stops at the payment row and leaves access alone
 * - `stale_checkout_intent` -> `expireCheckoutIntent`
 *
 * Deliberately NOT repaired, and this gap is the design, not an oversight:
 * - `payment_status_mismatch` for `credit_purchase` and `transaction_order`. The only local
 *   reversal paths that exist are `processCreditRefund` (claws credits back, possibly to a
 *   negative balance) and `processTransactionRefund` (revokes entitlements). Both are entitlement
 *   movement, which stays operator-driven. Adding a status-only UPDATE here instead would be
 *   strictly worse than reporting: it turns a loud, correct drift signal into a silent
 *   inconsistency where the customer keeps credits or entitlements they were refunded for, and
 *   nothing flags it again. Report it; let a human do the clawback.
 * - `missing_local_payment`, `missing_local_subscription`, `missing_credit_grant`: repairing means
 *   minting a local purchase, entitlement or credit grant from a payload the list APIs do not
 *   carry (no userId, no packageKey/planKey, no amounts).
 * - `missing_provider_payment`, `missing_provider_subscription`: only the provider can resolve
 *   these, and acting locally would revoke paid access on the strength of an inventory gap.
 *
 * Unrepaired-by-design issues are counted separately from failed repairs in the result, so a run
 * reporting zero failures is never mistaken for a run with nothing left to do.
 */
type BillingReconciliationRepairDeps = {
  upsertUserSubscription: (input: UpsertUserSubscriptionInput) => Promise<unknown>;
  recordSubscriptionPaymentReversal: (input: { paymentId: string; kind: "refund" | "dispute"; referenceId?: string | null }) => Promise<unknown>;
  recordRefundState?: (input: { paymentId: string; refundId: string; status: string; amount?: number; currency?: string; attemptId?: string }) => Promise<unknown>;
  expireCheckoutIntent: (input: { id: string }) => Promise<unknown>;
};

type BillingReconciliationDeps = {
  db: PlatformDb;
  paymentProvider: PaymentProvider;
  repair: BillingReconciliationRepairDeps;
  recordOperationalEvent?: (input: OperationalEventInput) => Promise<unknown>;
  /** Persists the run and its outstanding issues so drift has an operator queue, not just a log. */
  recordRun?: (result: BillingReconciliationResult, provider: string) => Promise<unknown>;
  now?: () => Date;
};

type LocalPaymentStatus = "completed" | "pending" | "failed" | "refunded";
type LocalPaymentKind = "credit_purchase" | "subscription_payment" | "transaction_order";

/** The columns a `subscription_status_mismatch` repair needs to rebuild the row without losing state. */
type LocalSubscriptionRow = {
  userId: string;
  planKey: string;
  providerCustomerId: string | null;
  providerSubscriptionId: string;
  dodoSubscriptionId: string;
  status: SubscriptionStatus;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  gracePeriodEnd?: Date | null;
  cancelAtPeriodEnd: boolean;
};

export type BillingReconciliationIssue = {
  type:
    | "missing_local_payment"
    | "missing_provider_payment"
    | "payment_status_mismatch"
    | "missing_local_subscription"
    | "missing_provider_subscription"
    | "subscription_status_mismatch"
    | "missing_credit_grant"
    | "stale_checkout_intent";
  provider: PaymentProvider["name"];
  resourceId: string;
  localResourceType?: LocalPaymentKind | "subscription" | "checkout_intent";
  message: string;
};

export type BillingReconciliationRepairDetail = {
  type: BillingReconciliationIssue["type"];
  resourceId: string;
  outcome: "repaired" | "failed";
  error: string | null;
};

/**
 * An issue the run did not close, tagged with whether an automatic repair even existed for it.
 * `unrepairable` needs an operator; the rest are retryable failures the next run tries again.
 * Unlike `repairs.details` this set is never truncated - it is what the operator queue is built
 * from, so dropping entries would silently close drift that is still live.
 */
export type UnresolvedBillingReconciliationIssue = BillingReconciliationIssue & {
  unrepairable: boolean;
};

export type BillingReconciliationResult = {
  checkedAt: Date;
  windowStart: Date;
  issues: BillingReconciliationIssue[];
  unresolved: UnresolvedBillingReconciliationIssue[];
  repairs: {
    attempted: number;
    succeeded: number;
    /** Repairs that were tried and threw. Retryable: the next run attempts them again. */
    failed: number;
    /** Issues with no automatic repair path by design. These need an operator, never a retry. */
    unrepairable: number;
    unrepairableTypes: Record<string, number>;
    details: BillingReconciliationRepairDetail[];
    truncatedDetails: number;
  };
  counts: {
    providerPayments: number;
    providerSubscriptions: number;
    localPayments: number;
    localSubscriptions: number;
    grantedCreditPurchases: number;
    staleCheckoutIntents: number;
  };
};

type PlannedRepair = {
  type: BillingReconciliationIssue["type"];
  resourceId: string;
  apply: () => Promise<unknown>;
};

const PAGE_SIZE = 100;
const QUERY_CHUNK_SIZE = 500;
const HOUR_MS = 60 * 60 * 1000;

export const RECONCILIATION_WINDOW_MS = 90 * 24 * HOUR_MS;
const PROVIDER_VISIBILITY_GRACE_MS = HOUR_MS;
const STALE_CHECKOUT_INTENT_MS = 6 * HOUR_MS;
const MAX_REPORTED_ISSUE_DETAILS = 50;

/** Issue identity: what the drift is about, independent of which run observed it. */
function issueKey(issue: { type: BillingReconciliationIssue["type"]; resourceId: string }) {
  return `${issue.type}:${issue.resourceId}`;
}

function normalizeProviderPaymentStatus(status: ProviderPaymentStatus | null | undefined): LocalPaymentStatus | null {
  if (!status) return null;
  if (status === "succeeded" || status === "complete") return "completed";
  if (status === "processing") return "pending";
  if (status === "cancelled") return "failed";
  return ["completed", "pending", "failed", "refunded"].includes(status) ? (status as LocalPaymentStatus) : null;
}

function normalizeTransactionOrderStatus(status: TransactionOrderStatus): LocalPaymentStatus {
  if (status === "paid") return "completed";
  if (status === "refunded" || status === "partially_refunded") return "refunded";
  if (status === "pending_payment") return "pending";
  return "failed";
}

function normalizeProviderSubscriptionStatus(status: ProviderSubscriptionStatus | null | undefined): SubscriptionStatus | null {
  if (!status) return null;
  if (status === "cancelled") return "canceled";
  if (status === "failed") return "past_due";
  if (status === "on_hold") return "paused";
  if (status === "pending") return "paused";
  return ["active", "trialing", "past_due", "canceled", "expired", "paused"].includes(status) ? (status as SubscriptionStatus) : null;
}

function parseProviderDate(value: string | null | undefined) {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

async function loadAllProviderPages<T>(
  loader: (params?: ProviderListParams) => Promise<ProviderListResult<T>>,
  params: ProviderListParams,
) {
  const rows: T[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await loader({ ...params, pageSize: PAGE_SIZE, cursor });
    rows.push(...page.items);
    if (rows.length > 100_000 || seenCursors.size >= 1_000) throw new Error("Provider inventory limit exceeded; reconciliation incomplete, no repairs applied");
    const nextCursor = page.nextCursor ?? undefined;
    if (!nextCursor) break;
    if (seenCursors.has(nextCursor)) throw new Error("Payment provider returned a repeated pagination cursor");
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  } while (cursor);
  return rows;
}

async function loadInChunks<T>(ids: string[], loader: (chunk: string[]) => Promise<T[]>) {
  const rows: T[] = [];
  for (let offset = 0; offset < ids.length; offset += QUERY_CHUNK_SIZE) {
    rows.push(...await loader(ids.slice(offset, offset + QUERY_CHUNK_SIZE)));
  }
  return rows;
}

function serializeResult(result: BillingReconciliationResult) {
  return { ...result, checkedAt: result.checkedAt.toISOString(), windowStart: result.windowStart.toISOString() };
}

export function createBillingReconciliationService(deps: BillingReconciliationDeps) {
  const currentTime = deps.now ?? (() => new Date());

  async function recordRepairEvent(repair: PlannedRepair, checkedAt: Date) {
    await deps.recordOperationalEvent?.({
      category: "integration",
      action: "billing.reconciliation.repaired",
      outcome: "success",
      source: "billing-reconciliation",
      targetType: "payment_provider",
      targetId: deps.paymentProvider.name,
      errorCode: null,
      errorMessage: null,
      metadata: {
        provider: deps.paymentProvider.name,
        issueType: repair.type,
        resourceId: repair.resourceId,
        repairedAt: checkedAt.toISOString(),
      },
    });
  }

  async function applyRepairs(planned: PlannedRepair[], issues: BillingReconciliationIssue[], checkedAt: Date) {
    const details: BillingReconciliationRepairDetail[] = [];
    const repairedKeys = new Set<string>();
    let succeeded = 0;
    let failed = 0;

    for (const repair of planned) {
      try {
        await repair.apply();
        // The audit row is part of the repair, not a postscript: a write nobody can reconstruct
        // during a dispute counts as failed so the run still pages, even though the row moved.
        await recordRepairEvent(repair, checkedAt);
        succeeded += 1;
        repairedKeys.add(issueKey(repair));
        if (details.length < MAX_REPORTED_ISSUE_DETAILS) {
          details.push({ type: repair.type, resourceId: repair.resourceId, outcome: "repaired", error: null });
        }
      } catch (error) {
        failed += 1;
        const message = error instanceof Error ? error.message : String(error);
        logger.error(
          { provider: deps.paymentProvider.name, issueType: repair.type, resourceId: repair.resourceId, error },
          "billing.reconciliation.repair_failed",
        );
        if (details.length < MAX_REPORTED_ISSUE_DETAILS) {
          details.push({ type: repair.type, resourceId: repair.resourceId, outcome: "failed", error: message });
        }
      }
    }

    const plannedKeys = new Set(planned.map(issueKey));
    const unrepairableTypes: Record<string, number> = {};
    const unresolved: UnresolvedBillingReconciliationIssue[] = [];
    let unrepairable = 0;
    for (const issue of issues) {
      const key = issueKey(issue);
      // Repaired is the only closing outcome. A planned repair that threw stays unresolved and
      // retryable; one that was never planned needs a human.
      if (!repairedKeys.has(key)) {
        unresolved.push({ ...issue, unrepairable: !plannedKeys.has(key) });
      }
      if (plannedKeys.has(key)) continue;
      unrepairable += 1;
      unrepairableTypes[issue.type] = (unrepairableTypes[issue.type] ?? 0) + 1;
    }

    return {
      unresolved,
      repairs: {
        attempted: planned.length,
        succeeded,
        failed,
        unrepairable,
        unrepairableTypes,
        details,
        truncatedDetails: Math.max(0, planned.length - details.length),
      },
    };
  }

  async function publishResult(result: BillingReconciliationResult) {
    const provider = deps.paymentProvider.name;
    const issueCount = result.issues.length;
    const issueTypes: Record<string, number> = {};
    for (const issue of result.issues) issueTypes[issue.type] = (issueTypes[issue.type] ?? 0) + 1;
    // Drift the run already closed is history, not an open incident: only what a human still has
    // to touch decides whether this reconciliation pages.
    const unresolvedCount = result.unresolved.length;
    const report = {
      provider,
      issueCount,
      unresolvedCount,
      issueTypes,
      counts: result.counts,
      repairs: result.repairs,
      checkedAt: result.checkedAt.toISOString(),
      windowStart: result.windowStart.toISOString(),
      issues: result.issues.slice(0, MAX_REPORTED_ISSUE_DETAILS),
      truncatedIssues: Math.max(0, issueCount - MAX_REPORTED_ISSUE_DETAILS),
    };

    if (unresolvedCount > 0) {
      logger.error(report, "billing.reconciliation.drift");
      logger.audit(report, "billing.reconciliation.drift");
    } else if (issueCount) {
      logger.warn(report, "billing.reconciliation.drift_repaired");
      logger.audit(report, "billing.reconciliation.drift_repaired");
    } else {
      logger.info({ provider, counts: result.counts }, "billing.reconciliation.clean");
    }

    const action = unresolvedCount > 0
      ? "billing.reconciliation.drift"
      : issueCount
        ? "billing.reconciliation.drift_repaired"
        : "billing.reconciliation.clean";

    await deps.recordOperationalEvent?.({
      category: "integration",
      action,
      outcome: unresolvedCount > 0 ? "failure" : "success",
      source: "billing-reconciliation",
      targetType: "payment_provider",
      targetId: provider,
      errorCode: unresolvedCount > 0 ? "billing_reconciliation_drift" : null,
      errorMessage: unresolvedCount > 0
        ? `${unresolvedCount} of ${issueCount} billing reconciliation issue(s) still need an operator.`
        : null,
      metadata: report,
    });

    // Persisted last: the log and the operational event are the existing alarm and must fire even
    // if the queue write is what breaks. A throw here fails the run so the worker retries it - the
    // pass re-derives every issue from scratch, so a retry cannot lose drift.
    await deps.recordRun?.(result, provider);
  }

  async function reconcileProviderBillingState(): Promise<BillingReconciliationResult> {
    const finance = deps.paymentProvider.finance;
    if (!finance?.listPayments || !finance.listSubscriptions) {
      throw new Error("Payment provider finance support is not configured");
    }

    const checkedAt = currentTime();
    const windowStart = new Date(checkedAt.getTime() - RECONCILIATION_WINDOW_MS);
    const providerVisibilityCutoff = new Date(checkedAt.getTime() - PROVIDER_VISIBILITY_GRACE_MS);
    const staleIntentCutoff = new Date(checkedAt.getTime() - STALE_CHECKOUT_INTENT_MS);
    const listParams: ProviderListParams = { createdAtGte: windowStart.toISOString() };

    const [providerPayments, providerSubscriptions, allCreditPurchases, allSubscriptionPayments, allTransactionOrders, allLocalSubscriptions, stalePendingIntents] = await Promise.all([
      loadAllProviderPages<ProviderPaymentListItem>(finance.listPayments, listParams),
      loadAllProviderPages<ProviderSubscriptionListItem>(finance.listSubscriptions, {}),
      deps.db.select({ paymentId: creditPurchases.paymentId, status: creditPurchases.paymentStatus, createdAt: creditPurchases.createdAt, creditsGrantedAt: creditPurchases.creditsGrantedAt }).from(creditPurchases).where(and(gte(creditPurchases.createdAt, windowStart), eq(creditPurchases.paymentProvider, deps.paymentProvider.name))),
      deps.db.select({ paymentId: subscriptionPayments.paymentId, status: subscriptionPayments.paymentStatus, createdAt: subscriptionPayments.createdAt }).from(subscriptionPayments).where(and(gte(subscriptionPayments.createdAt, windowStart), eq(subscriptionPayments.paymentProvider, deps.paymentProvider.name))),
      deps.db.select({ paymentId: transactionOrders.paymentId, status: transactionOrders.status, createdAt: transactionOrders.createdAt }).from(transactionOrders).where(and(gte(transactionOrders.createdAt, windowStart), eq(transactionOrders.paymentProvider, deps.paymentProvider.name))),
      deps.db.select({ providerSubscriptionId: userSubscriptions.providerSubscriptionId, dodoSubscriptionId: userSubscriptions.dodoSubscriptionId, status: userSubscriptions.status }).from(userSubscriptions),
      deps.db.select({ id: checkoutIntents.id, referenceId: checkoutIntents.referenceId, billingMode: checkoutIntents.billingMode, createdAt: checkoutIntents.createdAt, metadata: checkoutIntents.metadata, checkoutUrl: checkoutIntents.checkoutUrl }).from(checkoutIntents).where(and(eq(checkoutIntents.status, "pending"), lt(checkoutIntents.createdAt, staleIntentCutoff), gte(checkoutIntents.createdAt, windowStart))),
    ]);

    // Refund creation has its own clock: a refund today may reverse a years-old invoice.
    const [providerRefunds, providerDisputes] = await Promise.all([
      finance.listRefunds ? loadAllProviderPages(finance.listRefunds, listParams) : [],
      finance.listDisputes ? loadAllProviderPages(finance.listDisputes, listParams) : [],
    ]);
    const issues: BillingReconciliationIssue[] = [];
    const plannedRepairs: PlannedRepair[] = [];
    const providerPaymentIds = Array.from(new Set(providerPayments.map((payment) => payment.paymentId)));
    const providerSubscriptionIds = Array.from(new Set(providerSubscriptions.map((subscription) => subscription.subscriptionId)));
    const grantedCreditPurchases = allCreditPurchases.filter((row) => row.creditsGrantedAt !== null);
    const grantedPaymentIds = Array.from(new Set(grantedCreditPurchases.map((row) => row.paymentId)));
    const [matchingCreditPurchases, matchingSubscriptionPayments, matchingTransactionOrders, matchingSubscriptions, grantLedgerRows] = await Promise.all([
      loadInChunks(providerPaymentIds, (ids) => deps.db.select({ paymentId: creditPurchases.paymentId, status: creditPurchases.paymentStatus }).from(creditPurchases).where(and(inArray(creditPurchases.paymentId, ids), eq(creditPurchases.paymentProvider, deps.paymentProvider.name)))),
      loadInChunks(providerPaymentIds, (ids) => deps.db.select({ paymentId: subscriptionPayments.paymentId, status: subscriptionPayments.paymentStatus }).from(subscriptionPayments).where(and(inArray(subscriptionPayments.paymentId, ids), eq(subscriptionPayments.paymentProvider, deps.paymentProvider.name)))),
      loadInChunks(providerPaymentIds, (ids) => deps.db.select({ paymentId: transactionOrders.paymentId, status: transactionOrders.status }).from(transactionOrders).where(and(inArray(transactionOrders.paymentId, ids), eq(transactionOrders.paymentProvider, deps.paymentProvider.name)))),
      loadInChunks(providerSubscriptionIds, (ids) => deps.db.select({ userId: userSubscriptions.userId, planKey: userSubscriptions.planKey, providerCustomerId: userSubscriptions.providerCustomerId, providerSubscriptionId: userSubscriptions.providerSubscriptionId, dodoSubscriptionId: userSubscriptions.dodoSubscriptionId, status: userSubscriptions.status, currentPeriodStart: userSubscriptions.currentPeriodStart, currentPeriodEnd: userSubscriptions.currentPeriodEnd, gracePeriodEnd: userSubscriptions.gracePeriodEnd, cancelAtPeriodEnd: userSubscriptions.cancelAtPeriodEnd }).from(userSubscriptions).where(or(inArray(userSubscriptions.providerSubscriptionId, ids), inArray(userSubscriptions.dodoSubscriptionId, ids)))),
      loadInChunks(grantedPaymentIds, (ids) => deps.db.select({ referenceId: creditTransactions.referenceId }).from(creditTransactions).where(and(eq(creditTransactions.type, "purchase"), eq(creditTransactions.referenceType, "payment"), inArray(creditTransactions.referenceId, ids)))),
    ]);

    const archived = await loadArchivedSubscriptionReceipts(deps.db, deps.paymentProvider.name,
      [...new Set([...providerPaymentIds, ...providerRefunds.map(refund => refund.paymentId), ...providerDisputes.flatMap(dispute => dispute.paymentId ? [dispute.paymentId] : [])])]);
    const localPayments = new Map<string, { status: LocalPaymentStatus; kind: LocalPaymentKind }>();
    for (const receipt of archived.values()) localPayments.set(receipt.paymentId, { status: receipt.status as LocalPaymentStatus, kind: "subscription_payment" });
    for (const row of matchingCreditPurchases) localPayments.set(row.paymentId, { status: row.status, kind: "credit_purchase" });
    for (const row of matchingSubscriptionPayments) localPayments.set(row.paymentId, { status: row.status as LocalPaymentStatus, kind: "subscription_payment" });
    for (const row of matchingTransactionOrders) {
      if (row.paymentId) localPayments.set(row.paymentId, { status: normalizeTransactionOrderStatus(row.status), kind: "transaction_order" });
    }

    for (const payment of providerPayments) {
      const local = localPayments.get(payment.paymentId);
      if (!local) {
        issues.push({ type: "missing_local_payment", provider: deps.paymentProvider.name, resourceId: payment.paymentId, message: "Provider payment is missing from all local billing records." });
        continue;
      }
      const providerStatus = normalizeProviderPaymentStatus(payment.status);
      if (providerStatus && providerStatus !== local.status) {
        issues.push({ type: "payment_status_mismatch", provider: deps.paymentProvider.name, resourceId: payment.paymentId, localResourceType: local.kind, message: `Provider payment status is ${providerStatus}, local status is ${local.status}.` });
        // Subscription invoices only. Credit purchases and transaction orders are reported and
        // left alone on purpose - see the repair matrix on `BillingReconciliationRepairDeps`.
        if (providerStatus === "refunded" && local.status === "completed" && local.kind === "subscription_payment") {
          plannedRepairs.push({
            type: "payment_status_mismatch",
            resourceId: payment.paymentId,
            apply: () => deps.repair.recordSubscriptionPaymentReversal({ paymentId: payment.paymentId, kind: "refund", referenceId: null }),
          });
        }
      }
    }

    const refundInvoices = await loadInChunks([...new Set(providerRefunds.map(refund => refund.paymentId))], ids => deps.db.select().from(subscriptionPayments).where(and(inArray(subscriptionPayments.paymentId, ids), eq(subscriptionPayments.paymentProvider, deps.paymentProvider.name))));
    const refundInvoiceById = new Map(refundInvoices.map(row => [row.paymentId, row]));
    for (const refund of providerRefunds) {
      const live = refundInvoiceById.get(refund.paymentId);
      const receipt = archived.get(refund.paymentId);
      const local = live ?? (receipt ? { paymentStatus: receipt.status, refundStatus: receipt.refundStatus, paymentSnapshot: { financialReversals: receipt.financialReversals } } : undefined);
      const reversals = (local?.paymentSnapshot as { financialReversals?: Array<{ kind: string; referenceId: string | null }> } | null)?.financialReversals;
      if (!local || reversals?.some(reversal => reversal.kind === "refund" && reversal.referenceId === refund.refundId)
        || refund.status !== "succeeded" && (local.paymentStatus === "refunded" || local.refundStatus === refund.status)) continue;
      issues.push({ type: "payment_status_mismatch", provider: deps.paymentProvider.name, resourceId: refund.paymentId, localResourceType: "subscription_payment", message: `Provider refund ${refund.refundId} is ${refund.status}; invoice/refund state requires synchronization.` });
      const recordRefundState = deps.repair.recordRefundState;
      if (recordRefundState) plannedRepairs.push({ type: "payment_status_mismatch", resourceId: refund.paymentId, apply: () => recordRefundState({ paymentId: refund.paymentId, refundId: refund.refundId, status: refund.status, amount: refund.amount?.amount, currency: refund.amount?.currency, attemptId: (refund.raw as { metadata?: { refund_attempt_id?: string } } | undefined)?.metadata?.refund_attempt_id }) });
    }

    // Dispute losses also have an independent clock; their original invoice may
    // predate the payment inventory window. Only a final loss reverses revenue.
    const lostDisputes = providerDisputes.filter(dispute => ["lost", "accepted", "dispute_lost", "dispute_accepted"].includes(dispute.status ?? "") && dispute.paymentId);
    const disputeInvoices = await loadInChunks([...new Set(lostDisputes.map(dispute => dispute.paymentId!))], ids => deps.db.select().from(subscriptionPayments).where(and(inArray(subscriptionPayments.paymentId, ids), eq(subscriptionPayments.paymentProvider, deps.paymentProvider.name))));
    const disputeInvoiceById = new Map(disputeInvoices.map(row => [row.paymentId, row]));
    for (const dispute of lostDisputes) {
      const paymentId = dispute.paymentId!;
      const live = disputeInvoiceById.get(paymentId);
      const receipt = archived.get(paymentId);
      const local = live ?? (receipt ? { paymentStatus: receipt.status, paymentSnapshot: { financialReversals: receipt.financialReversals } } : undefined);
      const reversals = (local?.paymentSnapshot as { financialReversals?: Array<{ kind: string; referenceId: string | null }> } | null)?.financialReversals;
      if (!local || reversals?.some(reversal => reversal.kind === "dispute" && reversal.referenceId === dispute.disputeId)) continue;
      issues.push({ type: "payment_status_mismatch", provider: deps.paymentProvider.name, resourceId: paymentId, localResourceType: "subscription_payment", message: `Provider dispute ${dispute.disputeId} was lost; the invoice still records settlement.` });
      plannedRepairs.push({ type: "payment_status_mismatch", resourceId: paymentId, apply: () => deps.repair.recordSubscriptionPaymentReversal({ paymentId, kind: "dispute", referenceId: dispute.disputeId }) });
    }

    const providerPaymentSet = new Set(providerPaymentIds);
    const allLocalPayments = [
      ...allCreditPurchases.map((row) => ({ paymentId: row.paymentId, status: row.status, createdAt: row.createdAt, kind: "credit_purchase" as const })),
      ...allSubscriptionPayments.map((row) => ({ paymentId: row.paymentId, status: row.status as LocalPaymentStatus, createdAt: row.createdAt, kind: "subscription_payment" as const })),
      ...allTransactionOrders.filter((row) => row.paymentId).map((row) => ({ paymentId: row.paymentId!, status: normalizeTransactionOrderStatus(row.status), createdAt: row.createdAt, kind: "transaction_order" as const })),
    ];
    for (const local of allLocalPayments) {
      if (providerPaymentSet.has(local.paymentId)) continue;
      if (local.status !== "completed" && local.status !== "refunded") continue;
      if (local.createdAt.getTime() > providerVisibilityCutoff.getTime()) continue;
      issues.push({ type: "missing_provider_payment", provider: deps.paymentProvider.name, resourceId: local.paymentId, localResourceType: local.kind, message: "Local payment is missing from the provider payment inventory." });
    }

    const grantedLedgerReferences = new Set(grantLedgerRows.map((row) => row.referenceId).filter((referenceId): referenceId is string => referenceId !== null));
    for (const purchase of grantedCreditPurchases) {
      if (grantedLedgerReferences.has(purchase.paymentId)) continue;
      issues.push({ type: "missing_credit_grant", provider: deps.paymentProvider.name, resourceId: purchase.paymentId, localResourceType: "credit_purchase", message: "Credit purchase is marked granted but has no purchase entry in the credit ledger." });
    }

    for (const intent of stalePendingIntents) {
      issues.push({ type: "stale_checkout_intent", provider: deps.paymentProvider.name, resourceId: intent.referenceId, localResourceType: "checkout_intent", message: `Checkout intent for ${intent.billingMode} has been pending since ${intent.createdAt.toISOString()}.` });
      const attempted = intent.checkoutUrl || (intent.metadata as { providerAttempted?: boolean } | null)?.providerAttempted;
      if (attempted) continue; // Age is not evidence that the provider session is unpayable.
      plannedRepairs.push({
        type: "stale_checkout_intent",
        resourceId: intent.referenceId,
        apply: () => deps.repair.expireCheckoutIntent({ id: intent.id }),
      });
    }

    const localSubscriptions = new Map<string, LocalSubscriptionRow>();
    for (const row of matchingSubscriptions) {
      if (row.providerSubscriptionId) localSubscriptions.set(row.providerSubscriptionId, row);
      if (row.dodoSubscriptionId) localSubscriptions.set(row.dodoSubscriptionId, row);
    }
    for (const subscription of providerSubscriptions) {
      const local = localSubscriptions.get(subscription.subscriptionId);
      if (!local) {
        issues.push({ type: "missing_local_subscription", provider: deps.paymentProvider.name, resourceId: subscription.subscriptionId, message: "Provider subscription is missing from local subscriptions." });
        continue;
      }
      const providerStatus = normalizeProviderSubscriptionStatus(subscription.status);
      const plan = subscription.productId ? subscriptionPlanForProductId(subscription.productId) : null;
      const customerMismatch = Boolean(subscription.customer?.id && local.providerCustomerId && subscription.customer.id !== local.providerCustomerId);
      const unknownProduct = Boolean(subscription.productId && !plan);
      const nextStart = parseProviderDate(subscription.previousBillingDate) ?? local.currentPeriodStart;
      const nextEnd = parseProviderDate(subscription.nextBillingDate) ?? local.currentPeriodEnd;
      const nextGrace = providerStatus === "past_due" ? parseProviderDate(subscription.gracePeriodEnd) ?? local.gracePeriodEnd ?? null : null;
      const nextCancel = subscription.cancelAtNextBillingDate ?? local.cancelAtPeriodEnd;
      const nextPlan = plan?.key ?? local.planKey;
      const drift = providerStatus !== local.status || nextPlan !== local.planKey
        || nextGrace?.getTime() !== local.gracePeriodEnd?.getTime()
        || nextStart?.getTime() !== local.currentPeriodStart?.getTime()
        || nextEnd?.getTime() !== local.currentPeriodEnd?.getTime() || nextCancel !== local.cancelAtPeriodEnd;
      if (providerStatus && (drift || customerMismatch || unknownProduct)) {
        const reason = customerMismatch ? "Provider customer does not match the locally bound owner; manual investigation required."
          : unknownProduct ? `Provider product ${subscription.productId} has no configured plan mapping; manual investigation required.`
          : `Provider/local subscription differ: status ${providerStatus}/${local.status}, plan ${nextPlan}/${local.planKey}, period end ${nextEnd?.toISOString() ?? "unknown"}/${local.currentPeriodEnd?.toISOString() ?? "unknown"}, cancel at period end ${nextCancel}/${local.cancelAtPeriodEnd}.`;
        issues.push({ type: "subscription_status_mismatch", provider: deps.paymentProvider.name, resourceId: subscription.subscriptionId, localResourceType: "subscription", message: reason });
        if (customerMismatch || unknownProduct) continue; // Never reassign ownership or guess a paid plan.
        plannedRepairs.push({
          type: "subscription_status_mismatch",
          resourceId: subscription.subscriptionId,
          apply: () => deps.repair.upsertUserSubscription({
            userId: local.userId,
            planKey: nextPlan,
            providerCustomerId: subscription.customer?.id ?? local.providerCustomerId,
            providerSubscriptionId: subscription.subscriptionId,
            dodoSubscriptionId: subscription.subscriptionId,
            status: providerStatus,
            // The upsert rewrites every column, so period data the list snapshot omits is carried
            // forward from the local row rather than nulled out from under the entitlement rules.
            currentPeriodStart: nextStart,
            currentPeriodEnd: nextEnd,
            gracePeriodEnd: nextGrace,
            cancelAtPeriodEnd: nextCancel,
            // The provider list is a live snapshot, so it supersedes every event already applied.
            // Stamping it with `checkedAt` satisfies the ordering guard instead of bypassing it.
            providerEventAt: checkedAt,
          }),
        });
      }
    }

    const providerSubscriptionSet = new Set(providerSubscriptionIds);
    for (const local of allLocalSubscriptions) {
      const providerId = local.providerSubscriptionId ?? local.dodoSubscriptionId;
      if (providerId && !providerSubscriptionSet.has(providerId)) {
        issues.push({ type: "missing_provider_subscription", provider: deps.paymentProvider.name, resourceId: providerId, localResourceType: "subscription", message: "Local subscription is missing from the provider subscription inventory." });
      }
    }

    const { repairs, unresolved } = await applyRepairs(plannedRepairs, issues, checkedAt);
    const result: BillingReconciliationResult = {
      checkedAt,
      windowStart,
      issues,
      unresolved,
      repairs,
      counts: {
        providerPayments: providerPayments.length,
        providerSubscriptions: providerSubscriptions.length,
        localPayments: allLocalPayments.length,
        localSubscriptions: allLocalSubscriptions.length,
        grantedCreditPurchases: grantedCreditPurchases.length,
        staleCheckoutIntents: stalePendingIntents.length,
      },
    };
    await publishResult(result);
    return result;
  }

  async function reconcileProviderBillingStateSafely() {
    try {
      return await reconcileProviderBillingState();
    } catch (error) {
      logger.error({ provider: deps.paymentProvider.name, error }, "billing.reconciliation.failed");
      await deps.recordOperationalEvent?.({
        category: "integration",
        action: "billing.reconciliation.failed",
        outcome: "failure",
        source: "billing-reconciliation",
        targetType: "payment_provider",
        targetId: deps.paymentProvider.name,
        errorCode: "billing_reconciliation_failed",
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  return { reconcileProviderBillingState, reconcileProviderBillingStateSafely, serializeResult };
}

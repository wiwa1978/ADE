import type { Hono } from "hono";

import {
  acknowledgeBillingReconciliationIssueSchema,
  adminBillingReconciliationIssueParamSchema,
  adminBillingReconciliationQuerySchema,
  adminCreditsDashboardQuerySchema,
  adminSecretOnlySchema,
  adminSubscriptionFinanceDashboardQuerySchema,
  adminTransactionFinanceDashboardQuerySchema,
  adminTransactionFinanceDashboardSchema,
  billingListQuerySchema,
  billingRangeQuerySchema,
  createCreditRefundSchema,
  createSubscriptionRefundSchema,
  createTransactionRefundSchema,
  optionalLimitQuerySchema,
} from "@platform/contracts";

import type { PlatformServices } from "../bootstrap";
import type { AppEnv } from "../context";
import {
  ensureCreditBillingEnabled,
  ensureSubscriptionBillingEnabled,
  ensureTransactionBillingEnabled,
} from "../lib/feature-guards";
import { fail, notFound, parseJsonBody, parseParams, parseQuery, validationError } from "../lib/http";
import { getAuditRequestContext } from "../modules/audit/service";
import type {
  BillingReconciliationIssueRecord,
  BillingReconciliationRunRecord,
} from "../modules/billing/reconciliation-store";
import {
  billingModeErrorResponse,
  getAuthUser,
  omitAdminSecret,
  safeErrorMessage,
  type AdminRouteHelpers,
} from "./admin-helpers";

/** How much run history the drift page shows: enough to see whether the hourly job is alive. */
const RECONCILIATION_RUN_HISTORY = 24;

function serializeReconciliationRun(run: BillingReconciliationRunRecord) {
  return { ...run, checkedAt: run.checkedAt.toISOString(), windowStart: run.windowStart.toISOString() };
}

function serializeReconciliationIssue(issue: BillingReconciliationIssueRecord) {
  return {
    ...issue,
    firstSeenAt: issue.firstSeenAt.toISOString(),
    lastSeenAt: issue.lastSeenAt.toISOString(),
    acknowledgedAt: issue.acknowledgedAt?.toISOString() ?? null,
  };
}

export function registerAdminBillingRoutes(
  router: Hono<AppEnv>,
  services: PlatformServices,
  helpers: AdminRouteHelpers,
) {
  router.get("/users/:userId/credits/balance", async (c) => {
    try {
      ensureCreditBillingEnabled();
    } catch (error) {
      return billingModeErrorResponse(c, error);
    }

    return helpers.withUserIdParam(c, async (userId) => {
      const balance = await services.adminService.getUserCreditBalance(userId);
      return c.json({ success: true, data: balance });
    });
  });

  router.get("/users/:userId/credits/history", async (c) => {
    try {
      ensureCreditBillingEnabled();
    } catch (error) {
      return billingModeErrorResponse(c, error);
    }

    return helpers.withUserIdParam(c, async (userId) => {
      return helpers.withQuery(c, optionalLimitQuerySchema, { limit: c.req.query("limit") }, "Invalid history query", async ({ limit }) => {
        const history = await services.adminService.getUserCreditHistory(userId, limit);
        return c.json({ success: true, data: history });
      });
    });
  });

  router.get("/users/:userId/credits/purchases", async (c) => {
    try {
      ensureCreditBillingEnabled();
    } catch (error) {
      return billingModeErrorResponse(c, error);
    }

    return helpers.withUserIdParam(c, async (userId) => {
      return helpers.withQuery(c, optionalLimitQuerySchema, { limit: c.req.query("limit") }, "Invalid purchases query", async ({ limit }) => {
        const purchases = await services.adminService.getUserCreditPurchases(userId, limit);
        return c.json({ success: true, data: purchases });
      });
    });
  });

  router.get("/billing/stats", async (c) => {
    try {
      ensureCreditBillingEnabled();
    } catch (error) {
      return billingModeErrorResponse(c, error);
    }

    const stats = await services.adminService.getBillingStats();
    return c.json({ success: true, data: stats });
  });

  router.get("/billing/revenue", async (c) => {
    try {
      ensureCreditBillingEnabled();
    } catch (error) {
      return billingModeErrorResponse(c, error);
    }

    const parsedQuery = parseQuery(billingRangeQuerySchema, { timeRange: c.req.query("timeRange") });

    if (!parsedQuery.success) {
      return validationError(c, "Invalid time range");
    }

    const data = await services.adminService.getRevenueData(parsedQuery.data.timeRange);
    return c.json({ success: true, data });
  });

  router.get("/billing/transactions", async (c) => {
    try {
      ensureCreditBillingEnabled();
    } catch (error) {
      return billingModeErrorResponse(c, error);
    }

    const parsedQuery = parseQuery(billingListQuerySchema, {
      limit: c.req.query("limit"),
      offset: c.req.query("offset"),
      searchEmail: c.req.query("searchEmail"),
    });

    if (!parsedQuery.success) {
      return validationError(c, "Invalid transactions query");
    }

    const data = await services.adminService.getAllTransactions(
      parsedQuery.data.limit,
      parsedQuery.data.offset,
      parsedQuery.data.searchEmail,
    );
    return c.json({ success: true, data });
  });

  router.get("/billing/purchases", async (c) => {
    try {
      ensureCreditBillingEnabled();
    } catch (error) {
      return billingModeErrorResponse(c, error);
    }

    const parsedQuery = parseQuery(billingListQuerySchema, {
      limit: c.req.query("limit"),
      offset: c.req.query("offset"),
      searchEmail: c.req.query("searchEmail"),
    });

    if (!parsedQuery.success) {
      return validationError(c, "Invalid purchases query");
    }

    const data = await services.adminService.getAllPurchases(
      parsedQuery.data.limit,
      parsedQuery.data.offset,
      parsedQuery.data.searchEmail,
    );
    return c.json({ success: true, data });
  });

  router.get("/billing/transactions-chart", async (c) => {
    try {
      ensureCreditBillingEnabled();
    } catch (error) {
      return billingModeErrorResponse(c, error);
    }

    const parsedQuery = parseQuery(billingRangeQuerySchema, { timeRange: c.req.query("timeRange") });

    if (!parsedQuery.success) {
      return validationError(c, "Invalid time range");
    }

    const data = await services.adminService.getTransactionData(parsedQuery.data.timeRange);
    return c.json({ success: true, data });
  });

  router.get("/billing/credits-consumed-chart", async (c) => {
    try {
      ensureCreditBillingEnabled();
    } catch (error) {
      return billingModeErrorResponse(c, error);
    }

    const parsedQuery = parseQuery(billingRangeQuerySchema, { timeRange: c.req.query("timeRange") });

    if (!parsedQuery.success) {
      return validationError(c, "Invalid time range");
    }

    const data = await services.adminService.getCreditsConsumedData(parsedQuery.data.timeRange);
    return c.json({ success: true, data });
  });

  router.get("/billing/credits-dashboard", async (c) => {
    try {
      ensureCreditBillingEnabled();
    } catch (error) {
      return billingModeErrorResponse(c, error);
    }

    const parsedQuery = parseQuery(adminCreditsDashboardQuerySchema, {
      creditsPurchasesPage: c.req.query("creditsPurchasesPage"),
      creditsPurchasesSearch: c.req.query("creditsPurchasesSearch"),
      creditsRefundsPage: c.req.query("creditsRefundsPage"),
      creditsRefundsSearch: c.req.query("creditsRefundsSearch"),
      range: c.req.query("range"),
    });

    if (!parsedQuery.success) {
      return validationError(c, "Invalid credits dashboard query");
    }

    const data = await services.adminCreditsDashboardService.getDashboard(parsedQuery.data);
    return c.json({ success: true, data });
  });

  router.get("/billing/transaction-dashboard", async (c) => {
    c.header("Cache-Control", "private, no-store");

    try {
      ensureTransactionBillingEnabled();
    } catch (error) {
      return billingModeErrorResponse(c, error);
    }

    const parsedQuery = parseQuery(adminTransactionFinanceDashboardQuerySchema, {
      range: c.req.query("range"),
      startDate: c.req.query("startDate"),
      endDate: c.req.query("endDate"),
      grouping: c.req.query("grouping"),
      currency: c.req.query("currency"),
      status: c.req.query("status"),
      productKey: c.req.query("productKey"),
      search: c.req.query("search"),
      page: c.req.query("page"),
    });

    if (!parsedQuery.success) {
      return validationError(c, "Invalid transaction finance dashboard query");
    }

    const data = adminTransactionFinanceDashboardSchema.parse(
      await services.adminTransactionFinanceDashboardService.getDashboard(parsedQuery.data),
    );
    return c.json({ success: true, data });
  });

  router.post("/billing/transaction-refunds", async (c) => {
    try {
      ensureTransactionBillingEnabled();
    } catch (error) {
      return billingModeErrorResponse(c, error);
    }

    return helpers.withJsonBody(c, createTransactionRefundSchema, "Invalid transaction refund payload", async (body) => {
      const secretFailure = await helpers.requireAdminActionSecret(c, body.secret);
      if (secretFailure) return secretFailure;

      const actor = getAuthUser(c);
      let result: Awaited<ReturnType<typeof services.transactionService.createTransactionRefund>>;
      try {
        result = await services.transactionService.createTransactionRefund({
          orderId: body.orderId,
          reason: body.reason,
          actorUserId: actor.id,
        });
      } catch (error) {
        const message = safeErrorMessage(error, "Failed to create transaction refund");
        const status = message === "Transaction order not found" ? 404
          : message === "Only paid transaction orders can be refunded"
            || message === "Transaction order has no payment ID"
            || message === "Orders with consumed entitlements cannot be refunded"
            || message.includes("changed while the refund")
            ? 400
            : 502;
        return fail(c, message, status);
      }

      const auditFailure = await helpers.recordMutationAudit(c, {
        action: "billing.transaction_refund.create",
        outcome: "success",
        targetType: "transaction_order",
        targetId: result.order.id,
        after: {
          paymentId: result.order.paymentId,
          status: result.order.status,
          refundId: result.refund.refundId,
          refundStatus: result.refund.status,
        },
        metadata: {
          reason: body.reason ?? null,
          userId: result.order.userId,
          amount: result.refund.amount ?? null,
          currency: result.refund.currency ?? null,
        },
      });
      if (auditFailure) return auditFailure;

      return c.json({ success: true, data: { refund: result.refund, order: result.order } });
    });
  });

  router.post("/billing/credit-refunds", async (c) => {
    return helpers.withJsonBody(c, createCreditRefundSchema, "Invalid credit refund payload", async (body) => {
      const secretFailure = await helpers.requireAdminActionSecret(c, body.secret);
      if (secretFailure) return secretFailure;

      const actor = getAuthUser(c);
      let result: Awaited<ReturnType<typeof services.billingService.createCreditRefund>>;

      try {
        result = await services.billingService.createCreditRefund({
          paymentId: body.paymentId,
          reason: body.reason,
          actorUserId: actor.id,
        });
      } catch (error) {
        const message = safeErrorMessage(error, "Failed to create credit refund");
        const status = message === "Credit purchase not found" ? 404 : message === "Only completed credit purchases can be refunded" ? 400 : 502;
        return fail(c, message, status);
      }

      const auditFailure = await helpers.recordMutationAudit(c, {
        action: "billing.credit_refund.create",
        outcome: "success",
        targetType: "credit_purchase",
        targetId: result.purchase.id,
        after: {
          paymentId: result.purchase.paymentId,
          paymentStatus: result.purchase.paymentStatus,
          refundId: result.refund.refundId,
          refundStatus: result.refund.status,
        },
        metadata: {
          reason: body.reason ?? null,
          userId: result.purchase.userId,
          amount: result.refund.amount ?? null,
          currency: result.refund.currency ?? null,
        },
      });
      if (auditFailure) return auditFailure;

      return c.json({ success: true, data: { refund: result.refund, purchase: result.purchase } });
    });
  });

  router.get("/users/:userId/subscription", async (c) => {
    try {
      ensureSubscriptionBillingEnabled();
    } catch (error) {
      return billingModeErrorResponse(c, error);
    }

    return helpers.withUserIdParam(c, async (userId) => {
      const subscription = await services.subscriptionService.getUserSubscription(userId);
      return c.json({ success: true, data: subscription ?? null });
    });
  });

  router.get("/billing/subscriptions", async (c) => {
    try {
      ensureSubscriptionBillingEnabled();
    } catch (error) {
      return billingModeErrorResponse(c, error);
    }

    const parsedQuery = parseQuery(billingListQuerySchema, {
      limit: c.req.query("limit"),
      offset: c.req.query("offset"),
      searchEmail: c.req.query("searchEmail"),
    });

    if (!parsedQuery.success) {
      return validationError(c, "Invalid subscriptions query");
    }

    const data = await services.subscriptionService.listSubscriptions(
      parsedQuery.data.limit,
      parsedQuery.data.offset,
      parsedQuery.data.searchEmail,
    );
    return c.json({ success: true, data });
  });

  router.get("/billing/subscription-payments", async (c) => {
    try {
      ensureSubscriptionBillingEnabled();
    } catch (error) {
      return billingModeErrorResponse(c, error);
    }

    const parsedQuery = parseQuery(billingListQuerySchema, {
      limit: c.req.query("limit"),
      offset: c.req.query("offset"),
      searchEmail: c.req.query("searchEmail"),
    });

    if (!parsedQuery.success) {
      return validationError(c, "Invalid subscription payments query");
    }

    const data = await services.subscriptionService.listSubscriptionPayments(
      parsedQuery.data.limit,
      parsedQuery.data.offset,
      parsedQuery.data.searchEmail,
    );
    return c.json({ success: true, data });
  });

  router.get("/billing/subscription-stats", async (c) => {
    try {
      ensureSubscriptionBillingEnabled();
    } catch (error) {
      return billingModeErrorResponse(c, error);
    }

    const data = await services.subscriptionService.getSubscriptionStats();
    return c.json({ success: true, data });
  });

  router.get("/billing/subscription-finance-summary", async (c) => {
    try {
      ensureSubscriptionBillingEnabled();
    } catch (error) {
      return billingModeErrorResponse(c, error);
    }

    const data = await services.subscriptionService.getSubscriptionFinanceSummary();
    return c.json({ success: true, data });
  });

  router.get("/billing/subscription-finance-dashboard", async (c) => {
    try {
      ensureSubscriptionBillingEnabled();
    } catch (error) {
      return billingModeErrorResponse(c, error);
    }

    const parsedQuery = parseQuery(adminSubscriptionFinanceDashboardQuerySchema, {
      range: c.req.query("range"),
      startDate: c.req.query("startDate"),
      endDate: c.req.query("endDate"),
      grouping: c.req.query("grouping"),
      currency: c.req.query("currency"),
      planKey: c.req.query("planKey"),
      status: c.req.query("status"),
      search: c.req.query("search"),
      subscriptionsPage: c.req.query("subscriptionsPage"),
      subscriptionsSearch: c.req.query("subscriptionsSearch"),
    });

    if (!parsedQuery.success) {
      return validationError(c, "Invalid subscription finance dashboard query");
    }

    const data = await services.adminSubscriptionFinanceDashboardService.getDashboard(parsedQuery.data);
    return c.json({ success: true, data });
  });

  router.get("/billing/subscription-plan-distribution", async (c) => {
    try {
      ensureSubscriptionBillingEnabled();
    } catch (error) {
      return billingModeErrorResponse(c, error);
    }

    const data = await services.subscriptionService.getPlanDistribution();
    return c.json({ success: true, data });
  });

  router.get("/billing/subscription-events", async (c) => {
    try {
      ensureSubscriptionBillingEnabled();
    } catch (error) {
      return billingModeErrorResponse(c, error);
    }

    const parsedQuery = parseQuery(optionalLimitQuerySchema, { limit: c.req.query("limit") });

    if (!parsedQuery.success) {
      return validationError(c, "Invalid subscription events query");
    }

    const data = await services.subscriptionService.listSubscriptionEvents(parsedQuery.data.limit);
    return c.json({ success: true, data });
  });

  router.post("/billing/subscription-refunds", async (c) => {
    return helpers.withJsonBody(c, createSubscriptionRefundSchema, "Invalid subscription refund payload", async (body) => {
      const secretFailure = await helpers.requireAdminActionSecret(c, body.secret);
      if (secretFailure) return secretFailure;

      const refundBody = omitAdminSecret(body);
      const actor = getAuthUser(c);
      let result: Awaited<ReturnType<typeof services.subscriptionService.createSubscriptionRefund>>;

      try {
        result = await services.subscriptionService.createSubscriptionRefund({
          paymentId: refundBody.paymentId,
          reason: refundBody.reason,
          actorUserId: actor.id,
        });
      } catch (error) {
        const message = safeErrorMessage(error, "Failed to create subscription refund");
        const status = message === "Subscription payment not found" ? 404 : message === "Only completed payments can be refunded" ? 400 : 502;
        return fail(c, message, status);
      }

      const auditFailure = await helpers.recordMutationAudit(c, {
        action: "billing.subscription_refund.create",
        outcome: "success",
        targetType: "subscription_payment",
        targetId: result.payment.id,
        after: {
          paymentId: result.payment.paymentId,
          paymentStatus: result.payment.paymentStatus,
          refundId: result.refund.refundId,
          refundStatus: result.refund.status,
        },
        metadata: {
          reason: refundBody.reason ?? null,
          userId: result.payment.userId,
          amount: result.refund.amount ?? null,
          currency: result.refund.currency ?? null,
        },
      });
      if (auditFailure) return auditFailure;

      return c.json({ success: true, data: { refund: result.refund, payment: result.payment } });
    });
  });

  router.post("/billing/reconcile", async (c) => {
    const parsedBody = parseJsonBody(adminSecretOnlySchema, await c.req.json().catch(() => null));
    if (!parsedBody.success) {
      return validationError(c, "Invalid reconciliation payload");
    }

    const secretFailure = await helpers.requireAdminActionSecret(c, parsedBody.data.secret);
    if (secretFailure) return secretFailure;

    const run = await services.jobRunService.enqueue({
      jobKey: "platform-billing-reconciliation", triggerType: "manual",
      payload: { requestedBy: getAuthUser(c).id }, createdByUserId: getAuthUser(c).id,
    });
    await services.auditService.recordAuditEntry({
      ...getAuditRequestContext(c), action: "job.run", outcome: "success", targetType: "job_run", targetId: run.id,
    });
    return c.json({ success: true, data: { enqueued: true, jobId: run.id } }, 202);
  });

  router.get("/billing/reconciliation", async (c) => {
    const parsedQuery = parseQuery(adminBillingReconciliationQuerySchema, {
      limit: c.req.query("limit"),
      offset: c.req.query("offset"),
      status: c.req.query("status"),
    });

    if (!parsedQuery.success) {
      return validationError(c, "Invalid reconciliation query");
    }

    // Defaulting to the open queue: a resolved issue is history and would otherwise bury the
    // handful of rows an operator still has to act on.
    const status = parsedQuery.data.status ?? "open";
    const [latestRun, recentRuns, issues] = await Promise.all([
      services.billingReconciliationStore.latestRun(),
      services.billingReconciliationStore.listRuns({ limit: RECONCILIATION_RUN_HISTORY }),
      services.billingReconciliationStore.listIssues({
        limit: parsedQuery.data.limit,
        offset: parsedQuery.data.offset,
        status,
      }),
    ]);

    return c.json({
      success: true,
      data: {
        latestRun: latestRun ? serializeReconciliationRun(latestRun) : null,
        recentRuns: recentRuns.map(serializeReconciliationRun),
        issues: issues.issues.map(serializeReconciliationIssue),
        total: issues.total,
      },
    });
  });

  router.post("/billing/reconciliation/:issueId/acknowledge", async (c) => {
    const parsedParams = parseParams(adminBillingReconciliationIssueParamSchema, c.req.param());
    if (!parsedParams.success) {
      return validationError(c, "Invalid reconciliation issue id");
    }

    return helpers.withJsonBody(c, acknowledgeBillingReconciliationIssueSchema, "Invalid acknowledgement payload", async (body) => {
      const secretFailure = await helpers.requireAdminActionSecret(c, body.secret);
      if (secretFailure) return secretFailure;

      const issue = await services.billingReconciliationStore.acknowledgeIssue({
        id: parsedParams.data.issueId,
        userId: getAuthUser(c).id,
        note: body.note ?? null,
      });

      if (!issue) {
        return notFound(c, "Reconciliation issue not found or already resolved");
      }

      const auditFailure = await helpers.recordMutationAudit(c, {
        action: "admin.billing.reconciliation.acknowledge",
        outcome: "success",
        targetType: "billing_reconciliation_issue",
        targetId: issue.id,
        after: { status: issue.status },
        metadata: {
          issueType: issue.type,
          resourceId: issue.resourceId,
          provider: issue.provider,
          note: body.note ?? null,
        },
      });
      if (auditFailure) return auditFailure;

      return c.json({ success: true, data: serializeReconciliationIssue(issue) });
    });
  });

  router.post("/billing/reconciliation/:issueId/reopen", async (c) => {
    const parsedParams = parseParams(adminBillingReconciliationIssueParamSchema, c.req.param());
    if (!parsedParams.success) {
      return validationError(c, "Invalid reconciliation issue id");
    }

    return helpers.withJsonBody(c, adminSecretOnlySchema, "Invalid reopen payload", async (body) => {
      const secretFailure = await helpers.requireAdminActionSecret(c, body.secret);
      if (secretFailure) return secretFailure;

      // Only an acknowledgement can be taken back. A resolved issue is closed by the run itself,
      // and forcing it back open would just be overwritten by the next pass.
      const issue = await services.billingReconciliationStore.reopenIssue({ id: parsedParams.data.issueId });
      if (!issue) {
        return notFound(c, "Reconciliation issue is not acknowledged");
      }

      const auditFailure = await helpers.recordMutationAudit(c, {
        action: "admin.billing.reconciliation.reopen",
        outcome: "success",
        targetType: "billing_reconciliation_issue",
        targetId: issue.id,
        after: { status: issue.status },
        metadata: { issueType: issue.type, resourceId: issue.resourceId, provider: issue.provider },
      });
      if (auditFailure) return auditFailure;

      return c.json({ success: true, data: serializeReconciliationIssue(issue) });
    });
  });
}

import { useSecureCookies } from "./config/cookies";
import { getAuthCookiePrefix } from "@platform/auth-shared";
import { z } from "zod";
import {
  emailLayoutUpdateSchema, emailPreviewSchema, emailTemplateCatalogSchema,
  emailTemplateKeySchema, emailTemplatePreviewSchema, emailTemplateTestSchema, emailTemplateUpdateSchema,
  successResultSchema,
} from "@platform/contracts/wire";
import type { PlatformOpenApiOperation } from "@platform/module-contracts";

import {
  banUserSchema,
  acknowledgeBillingReconciliationIssueSchema,
  adminBillingReconciliationQuerySchema,
  adminCreditsDashboardQuerySchema,
  adminTransactionFinanceDashboardQuerySchema,
  adminTransactionFinanceDashboardResponseSchema,
  adminSecretOnlySchema,
  adminRunJobSchema,
  adminJobRunsQuerySchema,
  adminJobRunsListResponseSchema,
  adminJobRunResponseSchema,
  adminJobActionResponseSchema,
  adminJobsListResponseSchema,
  adminJobQueueStatsResponseSchema,
  jobKeyParamSchema,
  jobRunIdParamSchema,
  applicationConfigResponseSchema,
  billingListQuerySchema,
  billingRangeQuerySchema,
  clientLogSchema,
  capabilityKeyParamSchema,
  consumeCapabilityRequestSchema,
  countriesResponseSchema,
  countriesQuerySchema,
  createCheckoutRequestSchema,
  createCheckoutResponseSchema,
  createCreditRefundSchema,
  createTransactionRefundSchema,
  createSubscriptionRefundSchema,
  discountIdParamSchema,
  discountListQuerySchema,
  errorResultSchema,
  generateDiscountCodeSchema,
  healthResponseSchema,
  invoiceRequestSchema,
  logEntriesQuerySchema,
  logFilesQuerySchema,
  mobileRefreshRequestSchema,
  mobileRevokeRequestSchema,
  mobileTokenRequestSchema,
  notificationIdParamSchema,
  notificationSchema,
  notificationSendHistoryItemSchema,
  notificationSendResultSchema,
  notificationsListQuerySchema,
  optionalLimitQuerySchema,
  paginationQuerySchema,
  redeemVoucherSchema,
  resetApplicationSettingSchema,
  searchUsersQuerySchema,
  sessionResponseSchema,
  sendNotificationBaseSchema,
  sendNotificationToUsersSchema,
  setRoleSchema,
  setFullProductAccessSchema,
  setUserPasswordSchema,
  transactionBasketItemRequestSchema,
  transactionBasketResponseSchema,
  transactionCheckoutResponseSchema,
  transactionEntitlementResponseSchema,
  transactionEntitlementConsumeParamsSchema,
  transactionEntitlementsResponseSchema,
  transactionOrderParamsSchema,
  transactionOrderResponseSchema,
  transactionOrdersResponseSchema,
  transactionProductKeyParamsSchema,
  updateApplicationSettingSchema,
  userIdParamSchema,
  userOnlySchema,
  validateDiscountCodeSchema,
  verifyAdminSecretSchema,
  voucherIdParamSchema,
  voucherListQuerySchema,
  webhookEventIdParamSchema,
  webhookEventsQuerySchema,
} from "@platform/contracts/wire";

import { env } from "./env";
import { schemaFromZod } from "./lib/http";

type OpenApiOperation = {
  operationId: string;
  tags: string[];
  summary: string;
  description?: string;
  security?: Array<Record<string, string[]>>;
  parameters?: Array<Record<string, unknown>>;
  requestBody?: Record<string, unknown>;
  responses: Record<string, Record<string, unknown>>;
};

type OpenApiMethod = "get" | "post" | "patch" | "put" | "delete";
type OpenApiPathItem = Partial<Record<"get" | "post" | "patch" | "put" | "delete", OpenApiOperation>>;
export type MergeableOpenApiSpec = Record<string, unknown> & {
  components?: Record<string, unknown> & {
    securitySchemes?: Record<string, unknown>;
  };
  paths?: Record<string, unknown>;
};

export const API_VERSION_POLICY = {
  current: "unversioned",
  nextStablePrefix: "/api/v1",
  unversionedCompatibility: "temporary-aliases",
} as const;

export type AppOwnedApiRoute = {
  method: OpenApiMethod;
  path: string;
  operation: OpenApiOperation;
};

const cookieOrBearerAuth: Array<Record<string, string[]>> = [{ cookieAuth: [] }, { bearerAuth: [] }];
const genericSuccessSchema = z.object({ success: z.literal(true) }).passthrough();
const genericErrorSchema = errorResultSchema.passthrough();
const genericObjectSchema = z.object({}).passthrough();
const customerPortalResponseSchema = createCheckoutResponseSchema.extend({
  data: z.object({ portalUrl: z.string().url() }),
});
const notificationSendResultResponseSchema = z.object({
  success: z.literal(true),
  data: notificationSendResultSchema,
});
const notificationSendHistoryResponseSchema = z.object({
  success: z.literal(true),
  data: z.array(notificationSendHistoryItemSchema),
});
const activeBannerNotificationResponseSchema = z.object({
  success: z.literal(true),
  data: notificationSchema.nullable(),
});
const webhookEventsParameters = [
  queryParameter("limit", webhookEventsQuerySchema.shape.limit),
  queryParameter("offset", webhookEventsQuerySchema.shape.offset),
  queryParameter("provider", webhookEventsQuerySchema.shape.provider),
  queryParameter("status", webhookEventsQuerySchema.shape.status),
  queryParameter("eventType", webhookEventsQuerySchema.shape.eventType),
  queryParameter("paymentId", webhookEventsQuerySchema.shape.paymentId),
  queryParameter("text", webhookEventsQuerySchema.shape.text),
  queryParameter("dateFrom", webhookEventsQuerySchema.shape.dateFrom),
  queryParameter("dateTo", webhookEventsQuerySchema.shape.dateTo),
];

function jsonContent(schema: z.ZodTypeAny) {
  return {
    "application/json": {
      schema: schemaFromZod(schema),
    },
  };
}

function jsonResponse(description: string, schema: z.ZodTypeAny = genericSuccessSchema) {
  return {
    description,
    content: jsonContent(schema),
  };
}

function requestBody(schema: z.ZodTypeAny = genericObjectSchema) {
  return {
    required: true,
    content: jsonContent(schema),
  };
}

function queryParameter(name: string, schema: z.ZodTypeAny, required = false) {
  return {
    name,
    in: "query",
    required,
    schema: schemaFromZod(schema),
  };
}

function pathParameter(name: string, schema: z.ZodTypeAny) {
  return {
    name,
    in: "path",
    required: true,
    schema: schemaFromZod(schema),
  };
}

function headerParameter(name: string, schema: z.ZodTypeAny, required = false) {
  return {
    name,
    in: "header",
    required,
    schema: schemaFromZod(schema),
  };
}

function defaultResponses(
  description: string,
  extraStatuses: Array<"400" | "401" | "403" | "404" | "409" | "413" | "429" | "502" | "503"> = [],
  successStatus: "200" | "202" = "200",
) {
  const responses: Record<string, Record<string, unknown>> = {
    [successStatus]: jsonResponse(description),
  };

  for (const status of extraStatuses) {
    responses[status] = jsonResponse(
      {
        "400": "Bad request",
        "401": "Unauthorized",
        "403": "Forbidden",
        "404": "Not found",
        "409": "Conflict",
        "413": "Payload too large",
        "429": "Too many requests",
        "502": "Provider error",
        "503": "Service unavailable",
      }[status],
      genericErrorSchema,
    );
  }

  return responses;
}

function operationIdFor(method: OpenApiMethod, path: string) {
  const parts = path
    .replace(/[{}]/g, "")
    .split("/")
    .filter(Boolean)
    .flatMap((part) => part.split("-"));

  return `${method}${parts.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("")}`;
}

function route(
  method: OpenApiMethod,
  path: string,
  tags: string[],
  summary: string,
  options: Partial<Omit<OpenApiOperation, "operationId" | "tags" | "summary">> = {},
): AppOwnedApiRoute {
  return {
    method,
    path,
    operation: {
      operationId: operationIdFor(method, path),
      tags,
      summary,
      responses: defaultResponses("OK", options.security ? ["401"] : []),
      ...options,
    },
  };
}

function buildOpenApiPaths(routes: readonly (AppOwnedApiRoute | PlatformOpenApiOperation)[]) {
  return routes.reduce<Record<string, OpenApiPathItem>>((paths, apiRoute) => {
    paths[apiRoute.path] = {
      ...(paths[apiRoute.path] ?? {}),
      [apiRoute.method]: apiRoute.operation as OpenApiOperation,
    };
    return paths;
  }, {});
}

const paginationParameters = [
  queryParameter("limit", paginationQuerySchema.shape.limit),
  queryParameter("offset", paginationQuerySchema.shape.offset),
];
const adminUsersParameters = [
  ...paginationParameters,
  queryParameter("search", z.string().optional()),
  queryParameter("role", z.enum(["user", "admin"]).optional()),
];
const optionalLimitParameters = [queryParameter("limit", optionalLimitQuerySchema.shape.limit)];
const billingRangeParameters = [queryParameter("timeRange", billingRangeQuerySchema.shape.timeRange)];
const billingListParameters = [
  ...paginationParameters,
  queryParameter("searchEmail", billingListQuerySchema.shape.searchEmail),
];
const billingReconciliationParameters = [
  ...paginationParameters,
  queryParameter("status", adminBillingReconciliationQuerySchema.shape.status),
];
const searchUsersParameters = [
  queryParameter("query", searchUsersQuerySchema.shape.query, true),
  queryParameter("limit", searchUsersQuerySchema.shape.limit),
];

export const APP_OWNED_API_ROUTES: AppOwnedApiRoute[] = [
  route("get", "/health", ["System"], "Health check", {
    responses: {
      "200": jsonResponse("Service health status", healthResponseSchema),
    },
  }),
  route("get", "/ready", ["System"], "Readiness check", {
    responses: {
      "200": jsonResponse("Service readiness status", healthResponseSchema),
      "503": jsonResponse("Service not ready", genericErrorSchema),
    },
  }),
  route("get", "/countries", ["System"], "List countries for a locale", {
    parameters: [queryParameter("lang", countriesQuerySchema.shape.lang)],
    responses: {
      "200": jsonResponse("Localized countries", countriesResponseSchema),
      "400": jsonResponse("Bad request", genericErrorSchema),
    },
  }),
  route("post", "/logs/client", ["Logs"], "Ingest client-side log event", {
    requestBody: requestBody(clientLogSchema),
    responses: defaultResponses("Client log accepted", ["400", "413", "429"]),
  }),
  route("post", "/payments/checkout", ["Payments"], "Create a checkout session for credit purchase", {
    security: cookieOrBearerAuth,
    requestBody: requestBody(createCheckoutRequestSchema),
    responses: defaultResponses("Checkout session created", ["400", "401", "413", "429", "502"]),
  }),
  route("post", "/payments/webhooks/{provider}", ["Payments"], "Receive payment provider webhook events", {
    parameters: [pathParameter("provider", z.string().min(1)), headerParameter("x-dodo-signature", z.string(), true)],
    requestBody: requestBody(genericObjectSchema),
    responses: defaultResponses("Webhook processed", ["400", "401", "413"]),
  }),
  route("get", "/billing/reconcile", ["Billing"], "Enqueue billing reconciliation", {
    security: [{ bearerAuth: [] }],
    responses: defaultResponses("Billing reconciliation enqueued", ["401"], "202"),
  }),

  route("post", "/auth/mobile/token", ["Auth"], "Create native-client access and refresh tokens", {
    requestBody: requestBody(mobileTokenRequestSchema),
    responses: defaultResponses("Tokens issued", ["400", "401", "403", "413", "429"]),
  }),
  route("post", "/auth/mobile/refresh", ["Auth"], "Rotate mobile refresh token and issue new access token", {
    requestBody: requestBody(mobileRefreshRequestSchema),
    responses: defaultResponses("Token rotated", ["400", "401", "413", "429"]),
  }),
  route("post", "/auth/mobile/revoke", ["Auth"], "Revoke a mobile refresh token", {
    requestBody: requestBody(mobileRevokeRequestSchema),
    responses: defaultResponses("Token revoked", ["400", "413", "429"]),
  }),
  route("post", "/admin-auth/admin/stop-impersonating", ["Auth"], "Stop admin impersonation", {
    security: cookieOrBearerAuth,
    requestBody: requestBody(genericObjectSchema),
    responses: defaultResponses("Impersonation stopped", ["401", "403"]),
  }),
  route("get", "/session/me", ["Auth"], "Get current session user", {
    security: cookieOrBearerAuth,
    responses: defaultResponses("Current session user", ["401"]),
  }),
  route("get", "/session/admin/me", ["Auth"], "Get current admin session user", {
    security: cookieOrBearerAuth,
    responses: defaultResponses("Current admin session user", ["401", "403"]),
  }),

  route("get", "/me/session", ["Me"], "Get current authenticated user", {
    security: cookieOrBearerAuth,
    responses: {
      "200": jsonResponse("Current authenticated user", sessionResponseSchema),
      "401": jsonResponse("Unauthorized", genericErrorSchema),
    },
  }),
  route("get", "/me/application-config", ["Me"], "Get application capabilities for the authenticated client", {
    security: cookieOrBearerAuth,
    responses: {
      "200": jsonResponse("Application capabilities", applicationConfigResponseSchema),
      "401": jsonResponse("Unauthorized", genericErrorSchema),
    },
  }),
  route("get", "/me/profile-address", ["Me"], "Get current user's profile billing address", {
    security: cookieOrBearerAuth,
    responses: defaultResponses("Profile address", ["401"]),
  }),
  route("post", "/me/customer-portal", ["Me"], "Create a customer portal session", {
    security: cookieOrBearerAuth,
    responses: {
      "200": jsonResponse("Customer portal session", customerPortalResponseSchema),
      "400": jsonResponse("Bad request", genericErrorSchema),
      "401": jsonResponse("Unauthorized", genericErrorSchema),
      "404": jsonResponse("No billing customer", genericErrorSchema),
      "502": jsonResponse("Provider error", genericErrorSchema),
      "503": jsonResponse("Provider not configured", genericErrorSchema),
    },
  }),
  route("get", "/me/data-exports", ["Me"], "List current user data export requests", {
    security: cookieOrBearerAuth,
    responses: defaultResponses("Data export requests", ["401"]),
  }),
  route("post", "/me/data-exports", ["Me"], "Create a user data export request", {
    security: cookieOrBearerAuth,
    responses: defaultResponses("Data export request created", ["400", "401", "409"]),
  }),
  route("delete", "/me/data-exports/{exportId}", ["Me"], "Cancel a user data export request", {
    security: cookieOrBearerAuth,
    parameters: [pathParameter("exportId", z.string().uuid())],
    responses: defaultResponses("Data export request cancelled", ["400", "401", "404"]),
  }),
  route("get", "/me/api-keys", ["Me"], "List current user API keys", {
    security: cookieOrBearerAuth,
    responses: defaultResponses("API keys", ["401"]),
  }),
  route("post", "/me/api-keys", ["Me"], "Create an API key", {
    security: cookieOrBearerAuth,
    requestBody: requestBody(genericObjectSchema),
    responses: defaultResponses("API key created", ["400", "401", "413"]),
  }),
  route("delete", "/me/api-keys/{keyId}", ["Me"], "Revoke an API key", {
    security: cookieOrBearerAuth,
    parameters: [pathParameter("keyId", z.string().uuid())],
    responses: defaultResponses("API key revoked", ["400", "401", "404"]),
  }),
  route("get", "/me/data-exports/{exportId}/download", ["Me"], "Download a ready user data export", {
    security: cookieOrBearerAuth,
    parameters: [pathParameter("exportId", z.string().uuid())],
    responses: defaultResponses("Data export downloaded", ["400", "401", "404"]),
  }),
  route("get", "/me/credits/balance", ["Me"], "Get current user credit balance", {
    security: cookieOrBearerAuth,
    responses: defaultResponses("Current credit balance", ["401"]),
  }),
  route("get", "/me/credits/history", ["Me"], "Get current user credit history", {
    security: cookieOrBearerAuth,
    parameters: optionalLimitParameters,
    responses: defaultResponses("Credit history", ["400", "401"]),
  }),
  route("get", "/me/credits/purchases", ["Me"], "Get current user credit purchases", {
    security: cookieOrBearerAuth,
    parameters: optionalLimitParameters,
    responses: defaultResponses("Credit purchases", ["400", "401"]),
  }),
  route("post", "/me/credits/invoice", ["Me"], "Download invoice for a credit purchase", {
    security: cookieOrBearerAuth,
    requestBody: requestBody(invoiceRequestSchema),
    responses: defaultResponses("Invoice URL", ["400", "401"]),
  }),
  route("post", "/me/capabilities/{capabilityKey}/consume", ["Me"], "Consume a granted capability", {
    security: cookieOrBearerAuth,
    parameters: [pathParameter("capabilityKey", capabilityKeyParamSchema.shape.capabilityKey)],
    requestBody: requestBody(consumeCapabilityRequestSchema),
    responses: defaultResponses("Capability consumed", ["400", "401"]),
  }),
  route("get", "/me/subscription", ["Me"], "Get current user subscription", {
    security: cookieOrBearerAuth,
    responses: defaultResponses("Current subscription", ["400", "401"]),
  }),
  route("get", "/me/subscription/payments", ["Me"], "Get current user subscription payments", {
    security: cookieOrBearerAuth,
    parameters: optionalLimitParameters,
    responses: defaultResponses("Subscription payments", ["400", "401"]),
  }),
  route("post", "/me/subscription/invoice", ["Me"], "Download invoice for a subscription payment", {
    security: cookieOrBearerAuth,
    requestBody: requestBody(invoiceRequestSchema),
    responses: defaultResponses("Invoice URL", ["400", "401"]),
  }),
  route("get", "/me/transaction-basket", ["Me"], "Get current user transaction basket", {
    security: cookieOrBearerAuth,
    responses: {
      ...defaultResponses("Transaction basket", ["400", "401"]),
      "200": jsonResponse("Transaction basket", transactionBasketResponseSchema),
    },
  }),
  route("put", "/me/transaction-basket/items", ["Me"], "Add or update a transaction basket item", {
    security: cookieOrBearerAuth,
    requestBody: requestBody(transactionBasketItemRequestSchema),
    responses: {
      ...defaultResponses("Transaction basket", ["400", "401"]),
      "200": jsonResponse("Transaction basket", transactionBasketResponseSchema),
    },
  }),
  route("delete", "/me/transaction-basket/items/{productKey}", ["Me"], "Remove a transaction basket item", {
    security: cookieOrBearerAuth,
    parameters: [pathParameter("productKey", transactionProductKeyParamsSchema.shape.productKey)],
    responses: {
      ...defaultResponses("Transaction basket", ["400", "401"]),
      "200": jsonResponse("Transaction basket", transactionBasketResponseSchema),
    },
  }),
  route("delete", "/me/transaction-basket", ["Me"], "Clear current user transaction basket", {
    security: cookieOrBearerAuth,
    responses: {
      ...defaultResponses("Transaction basket", ["400", "401"]),
      "200": jsonResponse("Transaction basket", transactionBasketResponseSchema),
    },
  }),
  route("post", "/me/transaction-basket/checkout", ["Me"], "Create a checkout for the current transaction basket", {
    security: cookieOrBearerAuth,
    responses: {
      ...defaultResponses("Transaction checkout", ["400", "401"]),
      "200": jsonResponse("Transaction checkout", transactionCheckoutResponseSchema),
    },
  }),
  route("get", "/me/transaction-orders", ["Me"], "List current user transaction orders", {
    security: cookieOrBearerAuth,
    responses: {
      ...defaultResponses("Transaction orders", ["400", "401"]),
      "200": jsonResponse("Transaction orders", transactionOrdersResponseSchema),
    },
  }),
  route("get", "/me/transaction-orders/{orderId}", ["Me"], "Get current user transaction order", {
    security: cookieOrBearerAuth,
    parameters: [pathParameter("orderId", transactionOrderParamsSchema.shape.orderId)],
    responses: {
      ...defaultResponses("Transaction order", ["400", "401", "404"]),
      "200": jsonResponse("Transaction order", transactionOrderResponseSchema),
    },
  }),
  route("get", "/me/transaction-entitlements", ["Me"], "List current user transaction entitlements", {
    security: cookieOrBearerAuth,
    responses: {
      ...defaultResponses("Transaction entitlements", ["400", "401"]),
      "200": jsonResponse("Transaction entitlements", transactionEntitlementsResponseSchema),
    },
  }),
  route("post", "/me/transaction-entitlements/{entitlementId}/consume", ["Me"], "Consume a transaction entitlement", {
    security: cookieOrBearerAuth,
    parameters: [pathParameter("entitlementId", transactionEntitlementConsumeParamsSchema.shape.entitlementId)],
    responses: {
      ...defaultResponses("Transaction entitlement consumed", ["400", "401", "404"]),
      "200": jsonResponse("Transaction entitlement consumed", transactionEntitlementResponseSchema),
    },
  }),
  route("post", "/me/vouchers/redeem", ["Me"], "Redeem a voucher", {
    security: cookieOrBearerAuth,
    requestBody: requestBody(redeemVoucherSchema),
    responses: defaultResponses("Voucher redeemed", ["400", "401", "413", "429"]),
  }),
  route("get", "/me/notifications", ["Me"], "List current user notifications", {
    security: cookieOrBearerAuth,
    parameters: optionalLimitParameters,
    responses: defaultResponses("Notifications", ["400", "401"]),
  }),
  route("get", "/me/notifications/unread-count", ["Me"], "Get current user unread notification count", {
    security: cookieOrBearerAuth,
    responses: defaultResponses("Unread notification count", ["401"]),
  }),
  route("get", "/me/notifications/active-banner", ["Me"], "Get current user active banner notification", {
    security: cookieOrBearerAuth,
    responses: {
      ...defaultResponses("Active banner notification", ["401"]),
      "200": jsonResponse("Active banner notification", activeBannerNotificationResponseSchema),
    },
  }),
  route("post", "/me/notifications/{notificationId}/read", ["Me"], "Mark notification as read", {
    security: cookieOrBearerAuth,
    parameters: [pathParameter("notificationId", notificationIdParamSchema.shape.notificationId)],
    responses: defaultResponses("Notification marked read", ["400", "401"]),
  }),
  route("delete", "/me/notifications/{notificationId}", ["Me"], "Delete notification", {
    security: cookieOrBearerAuth,
    parameters: [pathParameter("notificationId", notificationIdParamSchema.shape.notificationId)],
    responses: defaultResponses("Notification deleted", ["400", "401"]),
  }),
  route("post", "/me/notifications/read-all", ["Me"], "Mark all notifications as read", {
    security: cookieOrBearerAuth,
    responses: defaultResponses("Notifications marked read", ["401"]),
  }),

  route("get", "/admin/session", ["Admin"], "Get current authenticated admin user", {
    security: cookieOrBearerAuth,
    responses: defaultResponses("Current authenticated admin user", ["401", "403"]),
  }),
  route("get", "/admin/status", ["Admin"], "Get admin access status", {
    security: cookieOrBearerAuth,
    responses: defaultResponses("Admin access status", ["401", "403"]),
  }),
  route("post", "/admin/verify-admin-secret", ["Admin"], "Verify admin secret", {
    security: cookieOrBearerAuth,
    requestBody: requestBody(verifyAdminSecretSchema),
    responses: defaultResponses("Admin secret verified", ["400", "401", "403", "413"]),
  }),
  route("get", "/admin/dashboard/stats", ["Admin"], "Get admin dashboard statistics", {
    security: cookieOrBearerAuth,
    responses: defaultResponses("Admin dashboard stats", ["401", "403"]),
  }),
  route("get", "/admin/application-settings", ["Admin Settings"], "Get runtime application settings", {
    security: cookieOrBearerAuth,
    responses: defaultResponses("Application settings", ["401", "403"]),
  }),
  route("put", "/admin/application-settings/setting", ["Admin Settings"], "Update a runtime application setting", {
    security: cookieOrBearerAuth,
    requestBody: requestBody(updateApplicationSettingSchema),
    responses: defaultResponses("Application setting updated", ["400", "401", "403"]),
  }),
  route("delete", "/admin/application-settings/setting", ["Admin Settings"], "Reset a runtime application setting", {
    security: cookieOrBearerAuth,
    requestBody: requestBody(resetApplicationSettingSchema),
    responses: defaultResponses("Application setting reset", ["400", "401", "403"]),
  }),
  route("get", "/admin/users", ["Admin Users"], "List users", {
    security: cookieOrBearerAuth,
    parameters: adminUsersParameters,
    responses: defaultResponses("Users", ["400", "401", "403"]),
  }),
  route("post", "/admin/users/set-role", ["Admin Users"], "Set user role", {
    security: cookieOrBearerAuth,
    requestBody: requestBody(setRoleSchema),
    responses: defaultResponses("Role updated", ["400", "401", "403"]),
  }),
  route("put", "/admin/users/{userId}/product-access", ["Admin Users"], "Set full product access", {
    security: cookieOrBearerAuth,
    parameters: [{ in: "path", name: "userId", required: true, schema: { type: "string", format: "uuid" } }],
    requestBody: requestBody(setFullProductAccessSchema),
    responses: defaultResponses("Product access updated", ["400", "401", "403", "404", "409", "503"]),
  }),
  route("post", "/admin/users/unban", ["Admin Users"], "Unban user", {
    security: cookieOrBearerAuth,
    requestBody: requestBody(userOnlySchema),
    responses: defaultResponses("User unbanned", ["400", "401", "403"]),
  }),
  route("post", "/admin/users/ban", ["Admin Users"], "Ban user", {
    security: cookieOrBearerAuth,
    requestBody: requestBody(banUserSchema),
    responses: defaultResponses("User banned", ["400", "401", "403"]),
  }),
  route("post", "/admin/users/impersonate", ["Admin Users"], "Impersonate user", {
    security: cookieOrBearerAuth,
    requestBody: requestBody(userOnlySchema),
    responses: defaultResponses("Impersonation started", ["400", "401", "403"]),
  }),
  route("post", "/admin/users/revoke-sessions", ["Admin Users"], "Revoke user sessions", {
    security: cookieOrBearerAuth,
    requestBody: requestBody(userOnlySchema),
    responses: defaultResponses("Sessions revoked", ["400", "401", "403"]),
  }),
  route("post", "/admin/users/set-password", ["Admin Users"], "Set user password", {
    security: cookieOrBearerAuth,
    requestBody: requestBody(setUserPasswordSchema),
    responses: defaultResponses("Password updated", ["400", "401", "403"]),
  }),
  route("get", "/admin/users/stats", ["Admin Users"], "Get user statistics", {
    security: cookieOrBearerAuth,
    responses: defaultResponses("User statistics", ["401", "403"]),
  }),
  route("get", "/admin/users/{userId}", ["Admin Users"], "Get user detail", {
    security: cookieOrBearerAuth,
    parameters: [pathParameter("userId", userIdParamSchema.shape.userId)],
    responses: defaultResponses("User detail", ["400", "401", "403", "404"]),
  }),
  route("get", "/admin/users/{userId}/credits/balance", ["Admin Users"], "Get user credit balance", {
    security: cookieOrBearerAuth,
    parameters: [pathParameter("userId", userIdParamSchema.shape.userId)],
    responses: defaultResponses("User credit balance", ["400", "401", "403"]),
  }),
  route("get", "/admin/users/{userId}/credits/history", ["Admin Users"], "Get user credit history", {
    security: cookieOrBearerAuth,
    parameters: [pathParameter("userId", userIdParamSchema.shape.userId), ...optionalLimitParameters],
    responses: defaultResponses("User credit history", ["400", "401", "403"]),
  }),
  route("get", "/admin/users/{userId}/credits/purchases", ["Admin Users"], "Get user credit purchases", {
    security: cookieOrBearerAuth,
    parameters: [pathParameter("userId", userIdParamSchema.shape.userId), ...optionalLimitParameters],
    responses: defaultResponses("User credit purchases", ["400", "401", "403"]),
  }),
  route("get", "/admin/users/{userId}/subscription", ["Admin Users"], "Get user subscription", {
    security: cookieOrBearerAuth,
    parameters: [pathParameter("userId", userIdParamSchema.shape.userId)],
    responses: defaultResponses("User subscription", ["400", "401", "403"]),
  }),

  route("get", "/admin/billing/stats", ["Admin Billing"], "Get billing statistics", { security: cookieOrBearerAuth, responses: defaultResponses("Billing statistics", ["401", "403"]) }),
  route("get", "/admin/billing/revenue", ["Admin Billing"], "Get revenue data", { security: cookieOrBearerAuth, parameters: billingRangeParameters, responses: defaultResponses("Revenue data", ["400", "401", "403"]) }),
  route("get", "/admin/billing/transactions", ["Admin Billing"], "List billing transactions", { security: cookieOrBearerAuth, parameters: billingListParameters, responses: defaultResponses("Billing transactions", ["400", "401", "403"]) }),
  route("get", "/admin/billing/purchases", ["Admin Billing"], "List billing purchases", { security: cookieOrBearerAuth, parameters: billingListParameters, responses: defaultResponses("Billing purchases", ["400", "401", "403"]) }),
  route("get", "/admin/billing/transactions-chart", ["Admin Billing"], "Get billing transactions chart", { security: cookieOrBearerAuth, parameters: billingRangeParameters, responses: defaultResponses("Billing transactions chart", ["400", "401", "403"]) }),
  route("get", "/admin/billing/credits-consumed-chart", ["Admin Billing"], "Get credits consumed chart", { security: cookieOrBearerAuth, parameters: billingRangeParameters, responses: defaultResponses("Credits consumed chart", ["400", "401", "403"]) }),
  route("get", "/admin/billing/credits-dashboard", ["Admin Billing"], "Get credits billing dashboard", { security: cookieOrBearerAuth, parameters: [queryParameter("creditsPurchasesPage", adminCreditsDashboardQuerySchema.shape.creditsPurchasesPage), queryParameter("creditsPurchasesSearch", adminCreditsDashboardQuerySchema.shape.creditsPurchasesSearch), queryParameter("creditsRefundsPage", adminCreditsDashboardQuerySchema.shape.creditsRefundsPage), queryParameter("creditsRefundsSearch", adminCreditsDashboardQuerySchema.shape.creditsRefundsSearch), queryParameter("range", adminCreditsDashboardQuerySchema.shape.range)], responses: defaultResponses("Credits billing dashboard", ["400", "401", "403"]) }),
  route("get", "/admin/billing/transaction-dashboard", ["Admin Billing"], "Get transaction finance dashboard", {
    security: cookieOrBearerAuth,
    parameters: [
      queryParameter("range", adminTransactionFinanceDashboardQuerySchema.shape.range),
      queryParameter("startDate", adminTransactionFinanceDashboardQuerySchema.shape.startDate),
      queryParameter("endDate", adminTransactionFinanceDashboardQuerySchema.shape.endDate),
      queryParameter("grouping", adminTransactionFinanceDashboardQuerySchema.shape.grouping),
      queryParameter("currency", adminTransactionFinanceDashboardQuerySchema.shape.currency),
      queryParameter("status", adminTransactionFinanceDashboardQuerySchema.shape.status),
      queryParameter("productKey", adminTransactionFinanceDashboardQuerySchema.shape.productKey),
      queryParameter("search", adminTransactionFinanceDashboardQuerySchema.shape.search),
      queryParameter("page", adminTransactionFinanceDashboardQuerySchema.shape.page),
    ],
    responses: {
      ...defaultResponses("Transaction finance dashboard", ["400", "401", "403"]),
      "200": jsonResponse("Transaction finance dashboard", adminTransactionFinanceDashboardResponseSchema),
    },
  }),
  route("post", "/admin/billing/credit-refunds", ["Admin Billing"], "Create credit purchase refund", { security: cookieOrBearerAuth, requestBody: requestBody(createCreditRefundSchema), responses: defaultResponses("Credit refund", ["400", "401", "403", "404"]) }),
  route("post", "/admin/billing/transaction-refunds", ["Admin Billing"], "Create transaction order refund", { security: cookieOrBearerAuth, requestBody: requestBody(createTransactionRefundSchema), responses: defaultResponses("Transaction refund", ["400", "401", "403", "404"]) }),
  route("get", "/admin/billing/subscriptions", ["Admin Billing"], "List billing subscriptions", { security: cookieOrBearerAuth, parameters: billingListParameters, responses: defaultResponses("Billing subscriptions", ["400", "401", "403"]) }),
  route("get", "/admin/billing/subscription-payments", ["Admin Billing"], "List subscription payments", { security: cookieOrBearerAuth, parameters: billingListParameters, responses: defaultResponses("Subscription payments", ["400", "401", "403"]) }),
  route("get", "/admin/billing/subscription-stats", ["Admin Billing"], "Get subscription billing statistics", { security: cookieOrBearerAuth, responses: defaultResponses("Subscription billing statistics", ["400", "401", "403"]) }),
  route("get", "/admin/billing/subscription-finance-summary", ["Admin Billing"], "Get subscription finance summary", { security: cookieOrBearerAuth, responses: defaultResponses("Subscription finance summary", ["400", "401", "403"]) }),
  route("get", "/admin/billing/subscription-finance-dashboard", ["Admin Billing"], "Get subscription finance dashboard", { security: cookieOrBearerAuth, responses: defaultResponses("Subscription finance dashboard", ["400", "401", "403"]) }),
  route("get", "/admin/billing/subscription-plan-distribution", ["Admin Billing"], "Get subscription plan distribution", { security: cookieOrBearerAuth, responses: defaultResponses("Subscription plan distribution", ["400", "401", "403"]) }),
  route("get", "/admin/billing/subscription-events", ["Admin Billing"], "List subscription events", { security: cookieOrBearerAuth, parameters: optionalLimitParameters, responses: defaultResponses("Subscription events", ["400", "401", "403"]) }),
  route("post", "/admin/billing/subscription-refunds", ["Admin Billing"], "Create subscription payment refund", { security: cookieOrBearerAuth, requestBody: requestBody(createSubscriptionRefundSchema), responses: defaultResponses("Subscription refund", ["400", "401", "403", "404"]) }),
  route("post", "/admin/billing/reconcile", ["Admin Billing"], "Enqueue billing reconciliation", { security: cookieOrBearerAuth, requestBody: requestBody(adminSecretOnlySchema), responses: defaultResponses("Billing reconciliation enqueued", ["400", "401", "403"], "202") }),
  route("get", "/admin/billing/reconciliation", ["Admin Billing"], "List billing reconciliation runs and open drift", { security: cookieOrBearerAuth, parameters: billingReconciliationParameters, responses: defaultResponses("Billing reconciliation state", ["400", "401", "403"]) }),
  route("post", "/admin/billing/reconciliation/{issueId}/acknowledge", ["Admin Billing"], "Acknowledge a reconciliation issue", { security: cookieOrBearerAuth, requestBody: requestBody(acknowledgeBillingReconciliationIssueSchema), responses: defaultResponses("Reconciliation issue acknowledged", ["400", "401", "403", "404"]) }),
  route("post", "/admin/billing/reconciliation/{issueId}/reopen", ["Admin Billing"], "Reopen an acknowledged reconciliation issue", { security: cookieOrBearerAuth, requestBody: requestBody(adminSecretOnlySchema), responses: defaultResponses("Reconciliation issue reopened", ["400", "401", "403", "404"]) }),

  route("get", "/admin/operations/stats", ["Admin Operations"], "Get operations statistics", { security: cookieOrBearerAuth, responses: defaultResponses("Operations statistics", ["401", "403"]) }),
  route("get", "/admin/operations/jobs", ["Admin Operations"], "List scheduled jobs and event handlers", { security: cookieOrBearerAuth, responses: { ...defaultResponses("Job definitions", ["401", "403"]), "200": jsonResponse("Job definitions", adminJobsListResponseSchema) } }),
  route("get", "/admin/operations/job-queue-stats", ["Admin Operations"], "Get job backlog and lease statistics", { security: cookieOrBearerAuth, responses: { ...defaultResponses("Job queue statistics", ["401", "403"]), "200": jsonResponse("Job queue statistics", adminJobQueueStatsResponseSchema) } }),
  route("get", "/admin/operations/job-runs", ["Admin Operations"], "List job runs by job and status", { security: cookieOrBearerAuth, parameters: [
    queryParameter("limit", adminJobRunsQuerySchema.shape.limit), queryParameter("offset", adminJobRunsQuerySchema.shape.offset),
    queryParameter("jobKey", adminJobRunsQuerySchema.shape.jobKey), queryParameter("status", adminJobRunsQuerySchema.shape.status),
  ], responses: { ...defaultResponses("Job runs", ["400", "401", "403"]), "200": jsonResponse("Job runs", adminJobRunsListResponseSchema) } }),
  route("get", "/admin/operations/job-runs/{runId}", ["Admin Operations"], "Inspect a job run", { security: cookieOrBearerAuth, parameters: [pathParameter("runId", jobRunIdParamSchema.shape.runId)], responses: { ...defaultResponses("Job run", ["400", "401", "403", "404"]), "200": jsonResponse("Job run", adminJobRunResponseSchema) } }),
  route("post", "/admin/operations/jobs/{jobKey}/run", ["Admin Operations"], "Queue a manual job run", { security: cookieOrBearerAuth, parameters: [pathParameter("jobKey", jobKeyParamSchema.shape.jobKey)], requestBody: requestBody(adminRunJobSchema), responses: { ...defaultResponses("Job queued", ["400", "401", "403", "404"], "202"), "202": jsonResponse("Job queued", adminJobRunResponseSchema) } }),
  route("post", "/admin/operations/job-runs/{runId}/redrive", ["Admin Operations"], "Redrive a dead letter or rerun a terminal job", { security: cookieOrBearerAuth, parameters: [pathParameter("runId", jobRunIdParamSchema.shape.runId)], requestBody: requestBody(adminSecretOnlySchema), responses: { ...defaultResponses("Run redriven", ["400", "401", "403", "404", "409"], "202"), "202": jsonResponse("Run redriven", adminJobActionResponseSchema) } }),
  route("post", "/admin/operations/job-runs/{runId}/cancel", ["Admin Operations"], "Cancel a queued job run", { security: cookieOrBearerAuth, parameters: [pathParameter("runId", jobRunIdParamSchema.shape.runId)], requestBody: requestBody(adminSecretOnlySchema), responses: { ...defaultResponses("Run cancelled", ["400", "401", "403", "404", "409"]), "200": jsonResponse("Run cancelled", adminJobActionResponseSchema) } }),
  route("get", "/admin/operations/activity-stats", ["Admin Operations"], "Get user activity statistics", { security: cookieOrBearerAuth, responses: defaultResponses("User activity statistics", ["401", "403"]) }),
  route("get", "/admin/operations/activity-events", ["Admin Operations"], "List authentication, integration, and synchronization activity", { security: cookieOrBearerAuth, parameters: optionalLimitParameters, responses: defaultResponses("User activity events", ["400", "401", "403"]) }),
  route("get", "/admin/operations/background-events", ["Admin Operations"], "List durable background events", { security: cookieOrBearerAuth, parameters: optionalLimitParameters, responses: defaultResponses("Background events", ["400", "401", "403"]) }),
  route("post", "/admin/operations/background-events/{eventId}/redrive", ["Admin Operations"], "Redrive a failed background event", { security: cookieOrBearerAuth, responses: defaultResponses("Background event redrive", ["400", "401", "403", "502"]) }),
  route("get", "/admin/operations/email-deliveries", ["Admin Operations"], "List email delivery records", { security: cookieOrBearerAuth, parameters: optionalLimitParameters, responses: defaultResponses("Email deliveries", ["400", "401", "403"]) }),
  route("get", "/admin/emails/templates", ["Admin Email"], "List effective email templates and shared layout", {
    security: cookieOrBearerAuth,
    responses: { ...defaultResponses("Email templates", ["401", "403"]), "200": jsonResponse("Email templates", successResultSchema(emailTemplateCatalogSchema)) },
  }),
  route("put", "/admin/emails/layout", ["Admin Email"], "Update shared email branding with revision protection", {
    security: cookieOrBearerAuth, requestBody: requestBody(emailLayoutUpdateSchema),
    responses: { ...defaultResponses("Email layout saved", ["400", "401", "403", "409"]), "200": jsonResponse("Email templates", successResultSchema(emailTemplateCatalogSchema)) },
  }),
  route("put", "/admin/emails/templates/{key}", ["Admin Email"], "Update a named email template with revision protection", {
    security: cookieOrBearerAuth, parameters: [pathParameter("key", emailTemplateKeySchema)], requestBody: requestBody(emailTemplateUpdateSchema),
    responses: { ...defaultResponses("Email template saved", ["400", "401", "403", "409"]), "200": jsonResponse("Email templates", successResultSchema(emailTemplateCatalogSchema)) },
  }),
  route("post", "/admin/emails/templates/{key}/preview", ["Admin Email"], "Preview an email draft using sample data", {
    security: cookieOrBearerAuth, parameters: [pathParameter("key", emailTemplateKeySchema)], requestBody: requestBody(emailTemplatePreviewSchema),
    responses: { ...defaultResponses("Email preview", ["400", "401", "403"]), "200": jsonResponse("Email preview", successResultSchema(emailPreviewSchema)) },
  }),
  route("post", "/admin/emails/templates/{key}/test", ["Admin Email"], "Queue a saved sample template to the current administrator", {
    security: cookieOrBearerAuth, parameters: [pathParameter("key", emailTemplateKeySchema)], requestBody: requestBody(emailTemplateTestSchema),
    responses: { ...defaultResponses("Email test queued", ["400", "401", "403", "404"], "202"), "202": jsonResponse("Email test queued", successResultSchema(z.object({ id: z.string().uuid() }))) },
  }),
  route("get", "/admin/emails/deliveries/{id}", ["Admin Email"], "Preview a delivery snapshot with links redacted", {
    security: cookieOrBearerAuth, parameters: [pathParameter("id", z.string().uuid())],
    responses: { ...defaultResponses("Email snapshot", ["400", "401", "403", "404"]), "200": jsonResponse("Email snapshot", successResultSchema(emailPreviewSchema)) },
  }),

  route("get", "/admin/webhooks", ["Admin Webhooks"], "List payment webhook events", { security: cookieOrBearerAuth, parameters: webhookEventsParameters, responses: defaultResponses("Webhook events", ["400", "401", "403"]) }),
  route("get", "/admin/webhooks/stats", ["Admin Webhooks"], "Get payment webhook processing statistics", { security: cookieOrBearerAuth, responses: defaultResponses("Webhook statistics", ["401", "403"]) }),
  route("get", "/admin/webhooks/{eventId}", ["Admin Webhooks"], "Get payment webhook event detail", { security: cookieOrBearerAuth, parameters: [pathParameter("eventId", webhookEventIdParamSchema.shape.eventId)], responses: defaultResponses("Webhook event detail", ["400", "401", "403", "404"]) }),

  route("get", "/admin/discounts", ["Admin Discounts"], "List discounts", { security: cookieOrBearerAuth, parameters: [...paginationParameters, queryParameter("search", discountListQuerySchema.shape.search), queryParameter("status", discountListQuerySchema.shape.status)], responses: defaultResponses("Discounts", ["400", "401", "403"]) }),
  route("get", "/admin/discounts/{discountId}", ["Admin Discounts"], "Get discount detail", { security: cookieOrBearerAuth, parameters: [pathParameter("discountId", discountIdParamSchema.shape.discountId)], responses: defaultResponses("Discount detail", ["400", "401", "403", "404"]) }),
  route("post", "/admin/discounts/generate-code", ["Admin Discounts"], "Generate discount code", { security: cookieOrBearerAuth, requestBody: requestBody(generateDiscountCodeSchema), responses: defaultResponses("Discount code", ["400", "401", "403"]) }),
  route("post", "/admin/discounts/validate-code", ["Admin Discounts"], "Validate discount code", { security: cookieOrBearerAuth, requestBody: requestBody(validateDiscountCodeSchema), responses: defaultResponses("Discount code validation", ["400", "401", "403"]) }),
  route("post", "/admin/discounts", ["Admin Discounts"], "Create discount", { security: cookieOrBearerAuth, requestBody: requestBody(genericObjectSchema), responses: defaultResponses("Discount created", ["400", "401", "403"]) }),
  route("patch", "/admin/discounts/{discountId}", ["Admin Discounts"], "Update discount", { security: cookieOrBearerAuth, parameters: [pathParameter("discountId", discountIdParamSchema.shape.discountId)], requestBody: requestBody(genericObjectSchema), responses: defaultResponses("Discount updated", ["400", "401", "403", "404"]) }),
  route("delete", "/admin/discounts/{discountId}", ["Admin Discounts"], "Delete discount", { security: cookieOrBearerAuth, parameters: [pathParameter("discountId", discountIdParamSchema.shape.discountId)], responses: defaultResponses("Discount deleted", ["400", "401", "403", "404"]) }),

  route("get", "/admin/vouchers", ["Admin Vouchers"], "List vouchers", { security: cookieOrBearerAuth, parameters: [...paginationParameters, queryParameter("search", voucherListQuerySchema.shape.search), queryParameter("status", voucherListQuerySchema.shape.status)], responses: defaultResponses("Vouchers", ["400", "401", "403"]) }),
  route("get", "/admin/vouchers/search-users", ["Admin Vouchers"], "Search users for voucher assignment", { security: cookieOrBearerAuth, parameters: searchUsersParameters, responses: defaultResponses("Users", ["400", "401", "403"]) }),
  route("get", "/admin/vouchers/{voucherId}", ["Admin Vouchers"], "Get voucher detail", { security: cookieOrBearerAuth, parameters: [pathParameter("voucherId", voucherIdParamSchema.shape.voucherId)], responses: defaultResponses("Voucher detail", ["400", "401", "403", "404"]) }),
  route("post", "/admin/vouchers", ["Admin Vouchers"], "Create voucher", { security: cookieOrBearerAuth, requestBody: requestBody(genericObjectSchema), responses: defaultResponses("Voucher created", ["400", "401", "403"]) }),
  route("patch", "/admin/vouchers/{voucherId}", ["Admin Vouchers"], "Update voucher", { description: "Vouchers are deactivate-only. To remove a voucher from use, update its status to inactive; no hard-delete voucher endpoint is exposed.", security: cookieOrBearerAuth, parameters: [pathParameter("voucherId", voucherIdParamSchema.shape.voucherId)], requestBody: requestBody(genericObjectSchema), responses: defaultResponses("Voucher updated", ["400", "401", "403", "404"]) }),

  route("get", "/admin/logs/files", ["Admin Logs"], "List log files", { security: cookieOrBearerAuth, parameters: [queryParameter("stream", logFilesQuerySchema.shape.stream)], responses: defaultResponses("Log files", ["400", "401", "403"]) }),
  route("get", "/admin/logs/entries", ["Admin Logs"], "Read log entries", { security: cookieOrBearerAuth, parameters: [queryParameter("stream", logEntriesQuerySchema.shape.stream), queryParameter("file", logEntriesQuerySchema.shape.file), queryParameter("limit", logEntriesQuerySchema.shape.limit)], responses: defaultResponses("Log entries", ["400", "401", "403"]) }),
  route("get", "/admin/notifications", ["Admin Notifications"], "List notifications", { security: cookieOrBearerAuth, parameters: [queryParameter("limit", notificationsListQuerySchema.shape.limit)], responses: defaultResponses("Notifications", ["400", "401", "403"]) }),
  route("get", "/admin/notifications/sends", ["Admin Notifications"], "List notification send history", {
    security: cookieOrBearerAuth,
    parameters: [queryParameter("limit", notificationsListQuerySchema.shape.limit)],
    responses: {
      ...defaultResponses("Notification send history", ["400", "401", "403"]),
      "200": jsonResponse("Notification send history", notificationSendHistoryResponseSchema),
    },
  }),
  route("get", "/admin/notifications/search-users", ["Admin Notifications"], "Search users for notification recipients", { security: cookieOrBearerAuth, parameters: searchUsersParameters, responses: defaultResponses("Users", ["400", "401", "403"]) }),
  route("post", "/admin/notifications/send-all", ["Admin Notifications"], "Send notification to all users and return recipient counts", {
    security: cookieOrBearerAuth,
    requestBody: requestBody(sendNotificationBaseSchema),
    responses: {
      ...defaultResponses("Notification recipient counts", ["400", "401", "403"]),
      "200": jsonResponse("Notification recipient counts", notificationSendResultResponseSchema),
    },
  }),
  route("post", "/admin/notifications/send-users", ["Admin Notifications"], "Send notification to selected users and return recipient counts", {
    security: cookieOrBearerAuth,
    requestBody: requestBody(sendNotificationToUsersSchema),
    responses: {
      ...defaultResponses("Notification recipient counts", ["400", "401", "403"]),
      "200": jsonResponse("Notification recipient counts", notificationSendResultResponseSchema),
    },
  }),
];

export function mergeOpenApiSpecs(
  authSpec: MergeableOpenApiSpec,
  additionalRoutes: readonly PlatformOpenApiOperation[] = [],
) {
  const customPaths = buildOpenApiPaths([...APP_OWNED_API_ROUTES, ...additionalRoutes]);
  return {
    ...authSpec,
    info: {
      title: "SaaS Platform API",
      version: "1.0.0",
      description:
        "Standalone API for authentication, billing, notifications, discounts, and admin operations shared by the web, admin, and future native clients.",
    },
    servers: [
      {
        url: env.API_URL,
        description: "Current unversioned compatibility routes",
      },
      {
        url: `${env.API_URL}${API_VERSION_POLICY.nextStablePrefix}`,
        description: "Planned stable v1 API prefix for generated and native clients",
      },
    ],
    components: {
      ...(authSpec.components ?? {}),
      securitySchemes: {
        ...(authSpec.components?.securitySchemes ?? {}),
        cookieAuth: {
          type: "apiKey",
          in: "cookie",
          name: `${useSecureCookies() ? "__Secure-" : ""}${getAuthCookiePrefix(env.API_URL)}.session_token`,
        },
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
        },
      },
    },
    paths: {
      ...(authSpec.paths ?? {}),
      ...customPaths,
    },
  };
}

export function createFallbackOpenApiSpec(additionalRoutes: readonly PlatformOpenApiOperation[] = []) {
  const customPaths = buildOpenApiPaths([...APP_OWNED_API_ROUTES, ...additionalRoutes]);
  return {
    openapi: "3.1.0",
    info: {
      title: "SaaS Platform API",
      version: "1.0.0",
      description:
        "Standalone API for authentication, billing, notifications, discounts, and admin operations shared by the web, admin, and future native clients.",
    },
    servers: [
      {
        url: env.API_URL,
        description: "Current unversioned compatibility routes",
      },
      {
        url: `${env.API_URL}${API_VERSION_POLICY.nextStablePrefix}`,
        description: "Planned stable v1 API prefix for generated and native clients",
      },
    ],
    components: {
      securitySchemes: {
        cookieAuth: {
          type: "apiKey",
          in: "cookie",
          name: `${useSecureCookies() ? "__Secure-" : ""}${getAuthCookiePrefix(env.API_URL)}.session_token`,
        },
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
        },
      },
    },
    paths: {
      "/auth/sign-in/email": {
        post: {
          summary: "Sign in with email and password (browser session flow)",
          responses: {
            "200": { description: "Signed in" },
            "401": { description: "Invalid credentials" },
          },
        },
      },
      ...customPaths,
    },
  };
}

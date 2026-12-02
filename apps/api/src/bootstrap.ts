import type { PlatformDb } from "@platform/platform-db";
import type { RuntimeApplicationSettingDefinition } from "@platform/contracts/ts";
import type { OperationalMetricDefinition } from "./modules/operations/operational-events";
import DodoPayments from "dodopayments";

import { createEmailModule, createResendProvider } from "@platform/email-core";
import {
  createPaymentWebhookIngestion,
  createPaymentsModule,
  mapDodoEvent,
  type WebhookFailureAuditEvent,
} from "@platform/payments-core";
import type { PlatformProductDefinition } from "@platform/module-contracts";
import { createPlatformDb } from "@platform/platform-db";

import { applicationConfig } from "./config/application";
import { creditPackages, paymentConfig } from "./config/billing";
import { env } from "./env";
import { databasePoolMax } from "./config/connection-pools";
import { createPlatformAuthModules, createPaymentProviderAuthPlugins } from "./composition/auth";
import { createAdminService } from "./modules/admin/service";
import { createAuditService } from "./modules/audit/service";
import { createMeteredOperationService } from "./modules/billing/metered-operations";
import { createCapabilityService } from "./modules/billing/capability-service";
import { createApplicationSettingsService } from "./modules/application-settings/service";
import { createCheckoutIntentsService } from "./modules/billing/checkout-intents";
import { createAccountClosureService } from "./modules/billing/account-closure";
import { createBillingReconciliationService } from "./modules/billing/reconciliation";
import { createBillingReconciliationStore } from "./modules/billing/reconciliation-store";
import { createAdminCreditsDashboardService } from "./modules/billing/credits-dashboard-service";
import { createAdminSubscriptionFinanceDashboardService } from "./modules/billing/subscription-finance-dashboard-service";
import { createAdminTransactionFinanceDashboardService } from "./modules/billing/transaction-finance-dashboard-service";
import { createBillingService } from "./modules/billing/service";
import { createDiscountsService } from "./modules/discounts/service";
import { createPaymentEventHandler } from "./modules/billing/payment-event-handler";
import { createSubscriptionService } from "./modules/billing/subscription-service";
import { createSubscriptionWebhookHandler } from "./modules/billing/subscription-webhooks";
import { createTransactionService } from "./modules/billing/transaction-service";
import { createPaymentProviderRegistry } from "./modules/payments/provider";
import { assertPaymentProviderUsable } from "./modules/payments/provider-validation";
import { createDodoPaymentProvider } from "./modules/payments/providers/dodo";
import { createStripePaymentProvider } from "./modules/payments/providers/stripe";
import { createPaymentWebhookEventStore } from "./modules/payments/webhook-event-store";
import { createNotificationsService } from "./modules/notifications/service";
import { createPrivacyService } from "./modules/privacy/service";
import { createAzureBlobPrivacyExportStorage } from "./modules/privacy/storage";
import { createS3PrivacyExportStorage } from "./modules/privacy/s3-storage";
import { S3Client } from "@aws-sdk/client-s3";
import { createAzureBlobServiceClient } from "./modules/storage/blob-client";
import { createOperationalEventsService } from "./modules/operations/operational-events";
import { createOperationalHealthCheck, type OperationalCheck } from "./modules/operations/health";
import { createFinancialRetentionService, financialRetentionPolicy } from "./modules/billing/financial-retention";
import { createVouchersService } from "./modules/vouchers/service";
import { createApiKeysService } from "./modules/api-keys/service";
import { createEmailDeliveryService } from "./modules/email/delivery";
import { createEmailTemplateService } from "./modules/email/template-service";
import { createPlatformJobRegistry } from "./jobs/registry";
import { createJobRunService } from "./jobs/service";
import { createOutboxPublisher, insertOutboxEvent } from "./modules/background/outbox";
import { createWebhookRecoveryService } from "./modules/payments/webhook-recovery";
import { createPostgresRateLimitStore } from "./modules/security/postgres-rate-limit-store";
import { createProductLifecycleCoordinator } from "./composition/product-lifecycle";
import { onProductPaymentEvent } from "./composition/product-payment-events";
import { logger } from "./observability/logger";

export { createPaymentProviderAuthPlugins };
export function createPlatformServices(productDefinition: PlatformProductDefinition, options: {
  db?: PlatformDb;
  settings?: readonly RuntimeApplicationSettingDefinition[];
  metrics?: readonly OperationalMetricDefinition[];
  operationalChecks?: () => Promise<OperationalCheck[]>;
} = {}) {
const adminAllowlist = new Set(
  (env.ADMIN_ALLOWLIST ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean),
);

const db = options.db ?? createPlatformDb({ connectionString: env.DATABASE_URL, max: databasePoolMax() }).db;
const productLifecycle = createProductLifecycleCoordinator();
const rateLimitStore = createPostgresRateLimitStore(db);
const auditService = createAuditService({ db });
const applicationSettingsService = createApplicationSettingsService({ db, definitions: options.settings });
const emailTemplateService = createEmailTemplateService(db, productDefinition.displayName, env.APP_URL);
const operationalEventsService = createOperationalEventsService({ db, metrics: options.metrics, warn: (metadata, message) => logger.warn(metadata, message) });

const emailProvider = env.RESEND_API_KEY
  ? createResendProvider({
      apiKey: env.RESEND_API_KEY,
      from: env.RESEND_FROM_EMAIL ?? "noreply@example.com",
    })
  : {
      async send() {
        return { success: false, error: new Error("No email provider configured") } as const;
      },
    };

const outboxPublisher = createOutboxPublisher({
  db,
  send: (event) => jobRunService.dispatchEvent(event),
});
const emailDeliveryService = createEmailDeliveryService({
  db,
  provider: emailProvider,
  publishOutbox: outboxPublisher.publishById,
});

const emailModule = createEmailModule({
  provider: {
    send: emailDeliveryService.sendEmail,
  },
  defaultFrom: env.RESEND_FROM_EMAIL ?? "noreply@example.com",
});

const notificationsService = createNotificationsService({ db });
function createPrivacyExportStorage() {
  if (env.PRIVACY_EXPORT_STORAGE_PROVIDER === "s3") {
    const bucket = env.S3_PRIVACY_EXPORT_BUCKET;
    const region = env.S3_PRIVACY_EXPORT_REGION;
    if (!bucket || !region) throw new Error("S3 privacy export storage requires a bucket and region");
    return createS3PrivacyExportStorage({
      client: new S3Client({
        region,
        endpoint: env.S3_PRIVACY_EXPORT_ENDPOINT,
        forcePathStyle: env.S3_PRIVACY_EXPORT_FORCE_PATH_STYLE,
      }),
      bucket,
    });
  }
  return createAzureBlobPrivacyExportStorage({
    serviceClient: createAzureBlobServiceClient({
      accountUrl: env.AZURE_STORAGE_ACCOUNT_URL,
      connectionString: env.AZURE_PRIVACY_EXPORT_STORAGE_CONNECTION_STRING,
      managedIdentityClientId: env.AZURE_STORAGE_MANAGED_IDENTITY_CLIENT_ID,
    }),
    containerName: env.AZURE_PRIVACY_EXPORT_STORAGE_CONTAINER,
  });
}
const privacyExportStorage = createPrivacyExportStorage();
const privacyService = createPrivacyService({
  db,
  storage: privacyExportStorage,
  enqueueExport: (executor, input) => insertOutboxEvent(executor, {
    name: "platform/privacy.export.requested",
    data: input,
    dedupeKey: `privacy-export:${input.exportId}`,
  }),
  exportProductData: productLifecycle.exportUserData,
});
const apiKeysService = createApiKeysService({ db });

const dodoPaymentsClient = env.DODO_PAYMENTS_API_KEY
  ? new DodoPayments({
      bearerToken: env.DODO_PAYMENTS_API_KEY,
      environment: paymentConfig.environment,
    })
  : null;


const dodoPaymentProvider = createDodoPaymentProvider({
  apiKey: env.DODO_PAYMENTS_API_KEY,
  environment: paymentConfig.environment,
  appUrl: env.APP_URL,
  brands: paymentConfig.dodo[paymentConfig.environment].brands,
  client: dodoPaymentsClient,
});

const paymentProviders = createPaymentProviderRegistry(
  dodoPaymentProvider,
  [
    dodoPaymentProvider,
    createStripePaymentProvider(),
  ],
);

const billingService = createBillingService({
  db,
  paymentProvider: paymentProviders.activeProvider,
  capabilities: productDefinition.capabilities,
  notifications: notificationsService,
  audit: auditService,
});
const capabilityService = createCapabilityService({
  db,
  bypassBillingRestrictions: env.NODE_ENV === "development" && productDefinition.billing.developmentBypass,
  definitions: productDefinition.capabilities,
  consumeCredits: billingService.consumeCredits,
  getCreditBalance: billingService.getCreditBalance,
});
const meteredOperationService = createMeteredOperationService({ db, capabilities: capabilityService });
const accountClosureService = createAccountClosureService({ db, provider: paymentProviders.activeProvider });
const subscriptionService = createSubscriptionService({ db, paymentProvider: paymentProviders.activeProvider });
const checkoutIntentsService = createCheckoutIntentsService({ db });
const billingReconciliationStore = createBillingReconciliationStore({ db });
const billingReconciliationService = createBillingReconciliationService({
  db,
  paymentProvider: paymentProviders.activeProvider,
  recordOperationalEvent: operationalEventsService.record,
  recordRun: billingReconciliationStore.recordRun,
  repair: {
    upsertUserSubscription: subscriptionService.upsertUserSubscription,
    recordSubscriptionPaymentReversal: subscriptionService.recordSubscriptionPaymentReversal,
    recordRefundState: subscriptionService.recordRefundState,
    expireCheckoutIntent: checkoutIntentsService.markExpired,
  },
});
const transactionService = createTransactionService({
  db,
  paymentProvider: paymentProviders.activeProvider,
  checkoutIntents: checkoutIntentsService,
  alert: (code, detail) => logger.error({ alert: code, ...detail }, code),
});
const adminService = createAdminService({
  db,
  adminSecret: env.ADMIN_SECRET,
});
const adminCreditsDashboardService = createAdminCreditsDashboardService({ adminService });
const adminSubscriptionFinanceDashboardService = createAdminSubscriptionFinanceDashboardService({
  db,
  paymentProvider: paymentProviders.activeProvider,
});
const adminTransactionFinanceDashboardService = createAdminTransactionFinanceDashboardService({
  db,
  paymentProvider: paymentProviders.activeProvider,
});
const discountsService = createDiscountsService({
  db,
  paymentProvider: paymentProviders.activeProvider,
});
const discountResolver = {
  async findByCode(code: string) {
    const normalizedCode = code.trim().toUpperCase();
    const { discounts } = await discountsService.getDiscounts(100, 0, normalizedCode, "active");
    return discounts.find((discount) => discount.code === normalizedCode) ?? null;
  },
};
const vouchersService = createVouchersService({
  db,
  notifications: notificationsService,
});
const paymentWebhookEventStore = createPaymentWebhookEventStore({ db });
const onWebhookFailure = async (event: WebhookFailureAuditEvent) => {
  try {
    await auditService.recordAuditEntry({
      action: "billing.webhook.failure",
      outcome: "failure",
      targetType: "payment_webhook_event",
      targetId: event.providerEventId ?? null,
      metadata: {
        provider: event.provider,
        providerEventId: event.providerEventId ?? null,
        eventType: event.eventType ?? null,
        paymentId: event.paymentId ?? null,
        error: event.error,
      },
    });
  } catch {
    // Webhook audit failures must not mask webhook response behavior.
  }
};
const paymentEventHandler = createPaymentEventHandler({
  onPaymentEvent: (event) => onProductPaymentEvent(db, event),
  creditPackages,
  billing: billingService,
  checkoutIntents: checkoutIntentsService,
  discounts: discountResolver,
  subscriptions: {
    handleSubscriptionWebhook: createSubscriptionWebhookHandler({
      subscriptions: subscriptionService,
      notifications: {
        subscriptionCanceled: (userId, endDate) => notificationsService.createNotification({
          userId,
          title: "subscriptionCanceled.title",
          message: "subscriptionCanceled.message",
          type: "warning",
          category: "billing",
          data: { endDate },
        }),
        subscriptionRenewed: (userId, planName, amount) => notificationsService.createNotification({
          userId,
          title: "subscriptionRenewed.title",
          message: "subscriptionRenewed.message",
          type: "success",
          category: "billing",
          data: { planName, amount },
        }),
        subscriptionPaymentFailed: (userId, accessUntil) => notificationsService.createNotification({
          userId,
          title: "subscriptionPaymentFailed.title",
          message: "subscriptionPaymentFailed.message",
          type: "error",
          category: "billing",
          data: { accessUntil },
        }),
        subscriptionInactive: (userId) => notificationsService.createNotification({
          userId,
          title: "subscriptionInactive.title",
          message: "subscriptionInactive.message",
          type: "error",
          category: "billing",
          data: {},
        }),
      },
    }),
    getUserSubscription: subscriptionService.getUserSubscription,
    resolveSubscriptionProduct: subscriptionService.resolveSubscriptionProduct,
    recordSubscriptionPayment: subscriptionService.recordSubscriptionPayment,
    recordSubscriptionPaymentReversal: subscriptionService.recordSubscriptionPaymentReversal,
    recordRefundState: subscriptionService.recordRefundState,
  },
  transactions: {
    handleTransactionPayment: transactionService.handleTransactionPayment,
    processTransactionRefund: transactionService.processTransactionRefund,
    recordRefundState: transactionService.recordRefundState,
    processTransactionDispute: transactionService.processTransactionDispute,
  },
});
const dodoWebhookIngestion = createPaymentWebhookIngestion({
  provider: "dodo",
  mapEvent: mapDodoEvent,
  webhookEventStore: paymentWebhookEventStore,
  onWebhookFailure,
  onPaymentEvent: paymentEventHandler,
});
const webhookRecoveryService = createWebhookRecoveryService({
  db,
  replay: async (provider, payload, context) => {
    if (provider !== "dodo") throw new Error(`Unsupported webhook recovery provider: ${provider}`);
    const event = mapDodoEvent(payload);
    if (!event) throw new Error("Stored webhook payload is no longer supported");
    event.providerEventId = context.providerEventId;
    event.signatureTimestamp = context.signatureTimestamp;
    await paymentEventHandler(event);
  },
  onRecoveryFailure: ({ provider, providerEventId, error }) => onWebhookFailure({
    provider,
    providerEventId,
    outcome: "failure",
    error,
  }),
});
const financialRetention = createFinancialRetentionService({ db, policy: financialRetentionPolicy(env.FINANCIAL_ARCHIVE_RETENTION_DAYS, env.FINANCIAL_ARCHIVE_RETENTION_POLICY) });
const jobRegistry = createPlatformJobRegistry({
  cleanupFinancialArchives: () => financialRetention.run({ apply: true }),
  checkOperationalHealth: createOperationalHealthCheck({ db, productChecks: options.operationalChecks, report: (record) => {
    if (record.healthy) logger.info(record, "Operational health checked");
    else logger.warn(record, "Operational backlog requires attention");
  } }),
  billingReconciliation: () => billingReconciliationService.reconcileProviderBillingStateSafely(),
  recoverWebhooks: () => webhookRecoveryService.recoverFailed(),
  expirePrivacyExports: () => privacyService.expireExports(),
  generatePrivacyExport: privacyService.generateExport,
  deliverEmail: emailDeliveryService.deliver,
  publishPendingEvents: outboxPublisher.publishPending,
  cleanupEmails: emailDeliveryService.cleanupCompleted,
  cleanupOutbox: outboxPublisher.cleanupPublished,
  cleanupRateLimits: () => rateLimitStore.cleanupExpired(),
  cleanupOperationalEvents: operationalEventsService.cleanup,
  expireCheckoutIntents: (olderThan: Date) => checkoutIntentsService.expireStalePending({ olderThan }),
  expireTransactionOrders: () => transactionService.expireStalePendingOrders(),
  releaseTransactionBasketClaims: () => transactionService.releaseStaleBasketClaims(),
});
const jobRunService = createJobRunService({
  db, registry: jobRegistry, connectionString: env.DATABASE_URL,
  error: (metadata, message) => logger.error(metadata, message),
  warn: (metadata, message) => logger.warn(metadata, message),
});

const { authModule, adminAuthModule } = createPlatformAuthModules({
  db,
  rateLimitStore,
  adminAllowlist,
  accountClosureService,
  productLifecycle,
  emailModule,
  emailTemplateService,
  operationalEventsService,
  dodoPaymentsClient,
  dodoWebhookIngestion,
});

const paymentsModule = createPaymentsModule({
  dodoWebhookSecret: env.DODO_PAYMENTS_WEBHOOK_SECRET,
  webhookEventStore: paymentWebhookEventStore,
  onWebhookFailure,
  onPaymentEvent: paymentEventHandler,
});

// Deliberately after the payments module: the check needs both the selected provider and the set
// of webhook dispatchers that actually got registered. A provider that fails this cannot sell
// anything or fulfil anything, and every way of discovering that later is a paying customer.
if (applicationConfig.features.billing) {
  assertPaymentProviderUsable({
    provider: paymentProviders.activeProvider,
    billingModes: [applicationConfig.billing.mode],
    webhookProviders: paymentsModule.webhookProviders,
  });
}

return {
  db,
  rateLimitStore,
  authModule,
  adminAuthModule,
  adminService,
  adminCreditsDashboardService,
  adminSubscriptionFinanceDashboardService,
  adminTransactionFinanceDashboardService,
  apiKeysService,
  auditService,
  operationalEventsService,
  applicationSettingsService,
  billingService,
  billingReconciliationService,
  billingReconciliationStore,
  capabilityService,
  meteredOperationService,

  checkoutIntentsService,
  subscriptionService,
  transactionService,
  discountsService,
  discountResolver,
  emailDeliveryService,
  emailTemplateService,
  emailModule,
  outboxPublisher,
  jobRunService,
  jobRegistry,
  notificationsService,
  privacyService,
  productLifecycle,
  vouchersService,
  paymentsModule,
  paymentProviders,
  webhookRecoveryService,
  dodoPaymentsClient,
};
}

export type PlatformServices = ReturnType<typeof createPlatformServices>;

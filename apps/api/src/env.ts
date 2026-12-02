import { z } from "zod";

import { paymentConfig, developmentBillingBypass, creditPackages, subscriptionPlans, transactionProducts } from "./config/billing";
import { productDefinition } from "./composition/product-definition";
import { validatePaymentCatalog } from "./config/payment-policy";
import { productEnvShape, refineProductEnv } from "./composition/product-env";
import { emptyToUndefined } from "./lib/env-schema";

const placeholderSecrets = new Set([
  "replace-with-strong-secret",
  "changeme",
  "change-me",
]);

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("production"),
  APP_DEPLOYMENT_ENVIRONMENT: z.enum(["development", "production"]).default("production"),
  PORT: z.coerce.number().int().positive().default(8787),
  WORKER_HEALTH_PORT: z.coerce.number().int().positive().default(8788),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(4),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  LOG_FILE_PATH: z.string().min(1).optional(),
  DATABASE_URL: z.string().min(1),
  APP_URL: z.string().url(),
  API_URL: z.string().url(),
  COOKIE_DOMAIN: emptyToUndefined(z.string()),
  COOKIE_SAMESITE: z.enum(["lax", "strict", "none"]).default("lax"),
  BETTER_AUTH_SECRET: z.string().min(16),
  BETTER_AUTH_ALLOWED_ORIGINS: z.string().optional(),
  ADMIN_ALLOWLIST: z.string().optional(),
  ADMIN_APP_URL: z.string().url().optional(),
  ADMIN_SECRET: z.string().optional(),
  ADMIN_PORTAL_TOTP_REQUIRED: z.string()
    .trim()
    .toLowerCase()
    .pipe(z.enum(["true", "false"]))
    .transform((value) => value === "true")
    .default(false),
  TRUST_PROXY: z.string()
    .trim()
    .toLowerCase()
    .pipe(z.enum(["true", "false"]))
    .transform((value) => value === "true")
    .default(false),
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(1).max(10).default(1),
  FINANCIAL_ARCHIVE_RETENTION_DAYS: z.preprocess(value => value === "" ? undefined : value, z.coerce.number().int().min(1).max(36500).optional()),
  FINANCIAL_ARCHIVE_RETENTION_POLICY: emptyToUndefined(z.string().trim().min(1)),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  DODO_PAYMENTS_API_KEY: z.string().optional(),
  DODO_PAYMENTS_WEBHOOK_SECRET: z.string().optional(),
  BILLING_RECONCILIATION_SECRET: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  RESEND_FROM_EMAIL: z.string().optional(),
  PRIVACY_EXPORT_STORAGE_PROVIDER: z.enum(["azure", "s3"]).default("azure"),
  S3_PRIVACY_EXPORT_BUCKET: emptyToUndefined(z.string().trim().min(1)),
  S3_PRIVACY_EXPORT_REGION: emptyToUndefined(z.string().trim().min(1)),
  S3_PRIVACY_EXPORT_ENDPOINT: emptyToUndefined(z.string().url()),
  S3_PRIVACY_EXPORT_FORCE_PATH_STYLE: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  AZURE_STORAGE_ACCOUNT_URL: emptyToUndefined(z.string().url()),
  AZURE_STORAGE_MANAGED_IDENTITY_CLIENT_ID: emptyToUndefined(z.string().uuid()),
  AZURE_PRIVACY_EXPORT_STORAGE_CONNECTION_STRING: emptyToUndefined(z.string().trim().min(1)),
  AZURE_PRIVACY_EXPORT_STORAGE_CONTAINER: z.string()
    .trim()
    .regex(/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$/)
    .default("privacy-exports"),
  ...productEnvShape,
  JWT_SECRET: z.string().min(16),
  JWT_ISSUER: z.string().default("api"),
  JWT_AUDIENCE: z.string().default("mobile-clients"),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  JWT_REFRESH_TTL_SECONDS: z.coerce.number().int().positive().default(2592000),
}).superRefine((value, ctx) => {
  if (value.PRIVACY_EXPORT_STORAGE_PROVIDER === "s3") {
    for (const key of ["S3_PRIVACY_EXPORT_BUCKET", "S3_PRIVACY_EXPORT_REGION"] as const) {
      if (!value[key]) ctx.addIssue({ code: "custom", path: [key], message: `${key} is required for S3 privacy export storage` });
    }
    if (value.S3_PRIVACY_EXPORT_ENDPOINT && URL.canParse(value.S3_PRIVACY_EXPORT_ENDPOINT)) {
      const endpoint = new URL(value.S3_PRIVACY_EXPORT_ENDPOINT);
      if (!["http:", "https:"].includes(endpoint.protocol) || endpoint.username || endpoint.password
        || (value.NODE_ENV === "production" && endpoint.protocol !== "https:")) {
        ctx.addIssue({ code: "custom", path: ["S3_PRIVACY_EXPORT_ENDPOINT"], message: "S3 endpoint must use HTTPS in production and must not contain credentials" });
      }
    }
  }
  if (value.DODO_PAYMENTS_WEBHOOK_SECRET && !value.DODO_PAYMENTS_API_KEY) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["DODO_PAYMENTS_API_KEY"],
      message: "DODO_PAYMENTS_API_KEY is required when DODO_PAYMENTS_WEBHOOK_SECRET is configured",
    });
  }
  refineProductEnv(value, ctx);
  if (developmentBillingBypass && value.NODE_ENV !== "development") {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["product-billing.json"],
      message: "developmentBypass in product-billing.json may only be enabled when NODE_ENV=development",
    });
  }

  if (value.NODE_ENV !== "production") return;

  for (const key of ["BETTER_AUTH_SECRET", "JWT_SECRET"] as const) {
    if (placeholderSecrets.has(value[key]) || value[key].length < 32) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key],
        message: `${key} must be a non-placeholder production secret with at least 32 characters`,
      });
    }
  }

  if (value.JWT_SECRET === value.BETTER_AUTH_SECRET) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["JWT_SECRET"],
      message: "JWT_SECRET must be distinct from BETTER_AUTH_SECRET in production",
    });
  }


  for (const key of ["ADMIN_SECRET", "BILLING_RECONCILIATION_SECRET"] as const) {
    const secret = value[key];
    if (!secret || placeholderSecrets.has(secret) || secret.length < 32) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key],
        message: `${key} must be configured in production with at least 32 characters`,
      });
    }
  }

  if (!value.ADMIN_PORTAL_TOTP_REQUIRED && value.APP_DEPLOYMENT_ENVIRONMENT !== "development") {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["ADMIN_PORTAL_TOTP_REQUIRED"],
      message: "ADMIN_PORTAL_TOTP_REQUIRED must be true outside development deployments",
    });
  }

  const developmentStorageConnection = value.APP_DEPLOYMENT_ENVIRONMENT === "development"
    && !value.AZURE_STORAGE_ACCOUNT_URL && !!value.AZURE_PRIVACY_EXPORT_STORAGE_CONNECTION_STRING;
  if (value.PRIVACY_EXPORT_STORAGE_PROVIDER === "azure" && !value.AZURE_STORAGE_ACCOUNT_URL && !developmentStorageConnection) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["AZURE_STORAGE_ACCOUNT_URL"],
      message: "AZURE_STORAGE_ACCOUNT_URL must be configured in production",
    });
  }
  if (value.PRIVACY_EXPORT_STORAGE_PROVIDER === "azure" && !developmentStorageConnection && !value.AZURE_STORAGE_MANAGED_IDENTITY_CLIENT_ID) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["AZURE_STORAGE_MANAGED_IDENTITY_CLIENT_ID"],
      message: "AZURE_STORAGE_MANAGED_IDENTITY_CLIENT_ID must be configured in production",
    });
  }

  for (const key of ["APP_URL", "API_URL"] as const) {
    if (new URL(value[key]).protocol !== "https:") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key],
        message: `${key} must use https in production`,
      });
    }
  }

  try {
    validatePaymentCatalog({ enabled: productDefinition.billing.enabled, mode: productDefinition.billing.mode ?? "subscriptions", payments: paymentConfig, credits: creditPackages, subscriptions: subscriptionPlans, transactions: transactionProducts });
  } catch (error) {
    ctx.addIssue({ code: "custom", path: ["product-billing.json"], message: error instanceof Error ? error.message : "Invalid billing configuration" });
  }

  if (paymentConfig.environment === "live_mode") {
    for (const key of ["DODO_PAYMENTS_API_KEY", "DODO_PAYMENTS_WEBHOOK_SECRET"] as const) {
      if (!value[key]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `${key} is required for live payments`,
        });
      }
    }


  }
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment variables for api", parsed.error.flatten().fieldErrors);
  throw new Error("Invalid environment variables");
}

export const env = parsed.data;

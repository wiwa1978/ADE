import { afterEach, describe, expect, it, vi } from "vitest";

// Each case re-imports the whole environment module graph after `vi.resetModules()`; that costs
// seconds when the four app suites run concurrently, which is load, not a stalled test.
vi.setConfig({ testTimeout: 30_000 });

import type { BillingMode } from "../../src/config/application";

type DodoEnvironmentOptions = {
  apiKey?: string;
  webhookSecret?: string;
  nodeEnv?: "production" | "test";
  paymentProvider?: "dodo" | "stripe";
  billingMode?: BillingMode;
  brands?: Partial<Record<BillingMode, string>>;
  dodoEnvironment?: "test_mode" | "live_mode";
  liveModeApproved?: string;
  developmentBypass?: boolean;
};

async function loadDodoEnvironment(options: DodoEnvironmentOptions = {}) {
  vi.resetModules();
  const nodeEnv = options.nodeEnv ?? "test";
  vi.stubEnv("NODE_ENV", nodeEnv);
  vi.stubEnv("DATABASE_URL", "postgres://postgres:postgres@localhost:5432/test");
  vi.stubEnv("APP_URL", nodeEnv === "production" ? "https://app.example.com" : "http://localhost:3100");
  vi.stubEnv("API_URL", nodeEnv === "production" ? "https://api.example.com" : "http://localhost:8787");
  vi.stubEnv("BETTER_AUTH_SECRET", "this-is-a-long-enough-production-secret");
  vi.stubEnv("JWT_SECRET", "this-is-a-long-enough-production-jwt-secret");
  vi.stubEnv("ADMIN_SECRET", "this-is-a-long-enough-production-admin-secret");
  vi.stubEnv("ADMIN_PORTAL_TOTP_REQUIRED", "true");
  vi.stubEnv("BILLING_RECONCILIATION_SECRET", "long-enough-production-reconciliation-secret");
  vi.stubEnv("AZURE_STORAGE_ACCOUNT_URL", "https://storage.example.test/");
  vi.stubEnv("AZURE_STORAGE_MANAGED_IDENTITY_CLIENT_ID", "11111111-1111-4111-8111-111111111111");
  vi.stubEnv("INTERVALS_CLIENT_ID", "intervals-client-id");
  vi.stubEnv("INTERVALS_CLIENT_SECRET", "intervals-client-secret");
  vi.stubEnv("INTERVALS_CALLBACK_URL", "https://api.example.com/callbacks/intervals");
  vi.stubEnv("INTERVALS_WEBHOOK_SECRET", "intervals-webhook-secret-value");
  vi.stubEnv("WATTSINSIGHT_TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 1).toString("base64"));
  vi.stubEnv("OPENROUTESERVICE_API_KEY", "openrouteservice-api-key");
  vi.stubEnv("DODO_PAYMENTS_API_KEY", options.apiKey);
  vi.stubEnv("DODO_PAYMENTS_WEBHOOK_SECRET", options.webhookSecret);
  vi.doMock("../../src/composition/product-billing.json", async () => {
    const actual = await vi.importActual<{ default: Record<string, unknown> }>("../../src/composition/product-billing.json");
    const environment = options.dodoEnvironment ?? "test_mode";
    const brands = options.brands ?? { credits: "brnd_Credits", subscriptions: "brnd_Subscriptions", transactions: "brnd_Transactions" };
    return { default: { ...actual.default, developmentBypass: options.developmentBypass ?? false, mode: options.billingMode ?? "subscriptions", payments: {
      environment, liveApproved: options.liveModeApproved === "approved-live-payments",
      dodo: { [environment]: { brands } },
    } } };
  });
  return import("../../src/env");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
  vi.doUnmock("../../src/composition/product-billing.json");
});

describe("Dodo environment configuration", () => {
  it("rejects a webhook secret without the API key required to mount its endpoint", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(loadDodoEnvironment({ webhookSecret: "dodo-webhook-secret" }))
      .rejects.toThrow("Invalid environment variables");
  });

  it("allows an API key without a webhook secret", async () => {
    const { env } = await loadDodoEnvironment({ apiKey: "dodo-api-key" });

    expect(env.DODO_PAYMENTS_API_KEY).toBe("dodo-api-key");
    expect(env.DODO_PAYMENTS_WEBHOOK_SECRET).toBeUndefined();
  });

  it("ignores stale environment policy while reading credentials", async () => {
    vi.stubEnv("DODO_PAYMENTS_ENVIRONMENT", "live_mode");
    vi.stubEnv("DODO_SUBSCRIPTIONS_BRAND_ID", "brndIgnored");
    const { env } = await loadDodoEnvironment({ apiKey: "fixture" });
    expect(env).not.toHaveProperty("DODO_PAYMENTS_ENVIRONMENT");
    const { paymentConfig } = await import("../../src/config/billing");
    expect(paymentConfig.environment).toBe("test_mode");
    expect(paymentConfig.dodo.test_mode.brands.subscriptions).toBe("brnd_Subscriptions");
  });

  it("rejects the JSON development bypass in production", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(loadDodoEnvironment({ nodeEnv: "production", developmentBypass: true })).rejects.toThrow("Invalid environment variables");
  });

  it("requires credentials when the JSON selects live payments", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(loadDodoEnvironment({ nodeEnv: "production", dodoEnvironment: "live_mode", liveModeApproved: "approved-live-payments" })).rejects.toThrow("Invalid environment variables");
    expect(console.error).toHaveBeenCalledWith("Invalid environment variables for api", expect.objectContaining({ DODO_PAYMENTS_API_KEY: expect.any(Array), DODO_PAYMENTS_WEBHOOK_SECRET: expect.any(Array) }));
  });
});

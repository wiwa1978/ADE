import { afterEach, describe, expect, it, vi } from "vitest";

// Each case re-imports the whole environment module graph after `vi.resetModules()`; that costs
// seconds when the four app suites run concurrently, which is load, not a stalled test.
vi.setConfig({ testTimeout: 30_000 });

async function loadAdminTotpPolicy(value?: string) {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("DATABASE_URL", "postgres://postgres:postgres@localhost:5432/test");
  vi.stubEnv("APP_URL", "http://localhost:3100");
  vi.stubEnv("API_URL", "http://localhost:8787");
  vi.stubEnv("BETTER_AUTH_SECRET", "this-is-a-long-enough-secret");
  vi.stubEnv("JWT_SECRET", "this-is-a-long-enough-jwt-secret");
  vi.stubEnv("ADMIN_PORTAL_TOTP_REQUIRED", value);

  const { env } = await import("../../src/env");
  return env.ADMIN_PORTAL_TOTP_REQUIRED;
}

async function loadProductionAdminTotpPolicy(
  value?: string,
  deploymentEnvironment?: string,
  overrides: Record<string, string | undefined> = {},
) {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("APP_DEPLOYMENT_ENVIRONMENT", deploymentEnvironment);
  vi.stubEnv("DATABASE_URL", "postgres://postgres:postgres@localhost:5432/test");
  vi.stubEnv("APP_URL", "https://app.example.test");
  vi.stubEnv("API_URL", "https://api.example.test");
  vi.stubEnv("ADMIN_APP_URL", "https://admin.example.test");
  vi.stubEnv("BETTER_AUTH_SECRET", "production-better-auth-secret-value-00000000");
  vi.stubEnv("JWT_SECRET", "production-jwt-secret-value-000000000000");
  vi.stubEnv("ADMIN_SECRET", "production-admin-secret-value-000000000");
  vi.stubEnv("BILLING_RECONCILIATION_SECRET", "production-billing-secret-value-0000000");
  vi.stubEnv("AZURE_STORAGE_ACCOUNT_URL", "https://storage.example.test/");
  vi.stubEnv("AZURE_STORAGE_MANAGED_IDENTITY_CLIENT_ID", "11111111-1111-4111-8111-111111111111");
  vi.stubEnv("INTERVALS_CLIENT_ID", "intervals-client-id");
  vi.stubEnv("INTERVALS_CLIENT_SECRET", "intervals-client-secret");
  vi.stubEnv("INTERVALS_CALLBACK_URL", "https://api.example.test/callbacks/intervals");
  vi.stubEnv("INTERVALS_WEBHOOK_SECRET", "intervals-webhook-secret-value");
  vi.stubEnv("WATTSINSIGHT_TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 1).toString("base64"));
  vi.stubEnv("OPENROUTESERVICE_API_KEY", "openrouteservice-api-key");
  vi.stubEnv("DODO_SUBSCRIPTIONS_BRAND_ID", "brnd_production_subscriptions");
  vi.stubEnv("ADMIN_PORTAL_TOTP_REQUIRED", value);

  for (const [key, setting] of Object.entries(overrides)) vi.stubEnv(key, setting);
  const { env } = await import("../../src/env");
  return env.ADMIN_PORTAL_TOTP_REQUIRED;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("ADMIN_PORTAL_TOTP_REQUIRED", () => {
  it("defaults to false when omitted", async () => {
    await expect(loadAdminTotpPolicy()).resolves.toBe(false);
  }, 15_000);

  it("parses true", async () => {
    await expect(loadAdminTotpPolicy("true")).resolves.toBe(true);
  });

  it("parses false", async () => {
    await expect(loadAdminTotpPolicy("false")).resolves.toBe(false);
  });

  it("rejects invalid values", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(loadAdminTotpPolicy("yes")).rejects.toThrow("Invalid environment variables");
  });

  it("must be enabled in production", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(loadProductionAdminTotpPolicy("false")).rejects.toThrow("Invalid environment variables");
    await expect(loadProductionAdminTotpPolicy("true")).resolves.toBe(true);
  });

  it("can be disabled for a development deployment running in production mode", async () => {
    await expect(loadProductionAdminTotpPolicy("false", "development")).resolves.toBe(false);
  });

  it("supports an explicit blob connection string in development without managed identity", async () => {
    await expect(loadProductionAdminTotpPolicy("false", "development", {
      AZURE_STORAGE_ACCOUNT_URL: undefined,
      AZURE_STORAGE_MANAGED_IDENTITY_CLIENT_ID: undefined,
      AZURE_PRIVACY_EXPORT_STORAGE_CONNECTION_STRING: "UseDevelopmentStorage=true",
    })).resolves.toBe(false);
  });

  it("requires managed identity for production and for a configured account URL", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const connectionString = { AZURE_PRIVACY_EXPORT_STORAGE_CONNECTION_STRING: "UseDevelopmentStorage=true" };
    await expect(loadProductionAdminTotpPolicy("true", "production", {
      ...connectionString,
      AZURE_STORAGE_ACCOUNT_URL: undefined,
      AZURE_STORAGE_MANAGED_IDENTITY_CLIENT_ID: undefined,
    })).rejects.toThrow("Invalid environment variables");
    await expect(loadProductionAdminTotpPolicy("false", "development", {
      ...connectionString,
      AZURE_STORAGE_MANAGED_IDENTITY_CLIENT_ID: undefined,
    })).rejects.toThrow("Invalid environment variables");
    await expect(loadProductionAdminTotpPolicy("false", "development", {
      AZURE_STORAGE_ACCOUNT_URL: undefined,
      AZURE_STORAGE_MANAGED_IDENTITY_CLIENT_ID: undefined,
      AZURE_PRIVACY_EXPORT_STORAGE_CONNECTION_STRING: undefined,
    })).rejects.toThrow("Invalid environment variables");
  });
});

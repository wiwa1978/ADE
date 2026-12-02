import { afterEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });

async function loadStorageEnv(overrides: Record<string, string | undefined> = {}) {
  vi.resetModules();
  for (const [name, value] of Object.entries({
    NODE_ENV: "production",
    APP_DEPLOYMENT_ENVIRONMENT: "production",
    DATABASE_URL: "postgres://postgres@localhost:5432/test",
    APP_URL: "https://web.example.test",
    API_URL: "https://api.example.test",
    BETTER_AUTH_SECRET: "production-better-auth-secret-value-00000000",
    JWT_SECRET: "production-jwt-secret-value-000000000000",
    ADMIN_SECRET: "production-admin-secret-value-000000000",
    BILLING_RECONCILIATION_SECRET: "production-billing-secret-value-0000000",
    ADMIN_PORTAL_TOTP_REQUIRED: "true",
    AZURE_STORAGE_ACCOUNT_URL: undefined,
    AZURE_STORAGE_MANAGED_IDENTITY_CLIENT_ID: undefined,
    PRIVACY_EXPORT_STORAGE_PROVIDER: "s3",
    S3_PRIVACY_EXPORT_BUCKET: "privacy-exports",
    S3_PRIVACY_EXPORT_REGION: "us-east-1",
    S3_PRIVACY_EXPORT_ENDPOINT: "https://storage.example.test",
    ...overrides,
  })) vi.stubEnv(name, value);
  return (await import("../../src/env")).env;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.restoreAllMocks();
});

describe("privacy export storage configuration", () => {
  it("allows S3-compatible production storage without Azure configuration", async () => {
    const env = await loadStorageEnv();
    expect(env.PRIVACY_EXPORT_STORAGE_PROVIDER).toBe("s3");
    expect(env.S3_PRIVACY_EXPORT_BUCKET).toBe("privacy-exports");
  });

  it("requires a bucket and region and rejects insecure production endpoints", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(loadStorageEnv({ S3_PRIVACY_EXPORT_BUCKET: undefined })).rejects.toThrow("Invalid environment variables");
    await expect(loadStorageEnv({ S3_PRIVACY_EXPORT_REGION: undefined })).rejects.toThrow("Invalid environment variables");
    await expect(loadStorageEnv({ S3_PRIVACY_EXPORT_ENDPOINT: "http://storage.example.test" })).rejects.toThrow("Invalid environment variables");
  });
});

// Regression tests for the Critical/High findings in
// docs/reviews/security-quality-audit-2026-10-30.md. Each one FAILS on the current code and is
// expected to pass once the matching fix lands. Do not weaken them to make CI green.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });

const read = (relative: string) => readFileSync(resolve(__dirname, "../../src", relative), "utf8");

describe("SEC-01: /auth/mobile/* must not be shadowed by the Better Auth catch-all", () => {
  it("mounts the mobile router before the /auth catch-all router", () => {
    const source = read("platform-app.ts");
    const mobile = source.indexOf('app.route("/auth/mobile"');
    const catchAll = source.indexOf('app.route("/auth", services.authModule.router)');
    expect(mobile).toBeGreaterThan(-1);
    expect(catchAll).toBeGreaterThan(-1);
    // Hono dispatches in registration order and the Better Auth router answers every
    // GET/POST/OPTIONS under /auth with its own 404, so a later mobile mount is unreachable.
    expect(mobile).toBeLessThan(catchAll);
  });
});

describe("SEC-02: a password reset must evict existing sessions", () => {
  it("enables revokeSessionsOnPasswordReset for both auth realms", () => {
    expect(read("composition/auth.ts")).toMatch(/revokeSessionsOnPasswordReset:\s*true/);
  });
});

describe("SEC-03: production must not boot with the admin TOTP requirement off", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("rejects ADMIN_PORTAL_TOTP_REQUIRED unset in production", async () => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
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
    vi.stubEnv("ADMIN_ALLOWLIST", "admin@example.test");
    vi.stubEnv("ADMIN_PORTAL_TOTP_REQUIRED", undefined);

    await expect(import("../../src/env")).rejects.toThrow();
  });
});

describe("SEC-05..SEC-15: Phase 1 security hardening regressions", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("disables open sign-up and social providers for the admin realm and sets impersonationSessionDuration", () => {
    const authComposition = read("composition/auth.ts");
    expect(authComposition).toMatch(/disableSignUp:\s*!realmConfig\.includePublicPlugins/);
    expect(authComposition).toMatch(/socialProviders:\s*realmConfig\.includePublicPlugins\s*\?\s*buildSocialProviders\(env,\s*authConfig\)\s*:\s*\{\}/);
    expect(authComposition).toMatch(/impersonationSessionDuration:\s*60\s*\*\s*60/);
  });

  it("re-exports unified authAdditionalUserFields from @platform/auth-shared in @platform/auth-core", async () => {
    const [coreFields, sharedFields] = await Promise.all([
      import("@platform/auth-core"),
      import("@platform/auth-shared"),
    ]);
    expect(coreFields.authAdditionalUserFields).toBe(sharedFields.authAdditionalUserFields);
    expect(coreFields.authAdditionalUserFields).toHaveProperty("dateFormat");
    expect(coreFields.authAdditionalUserFields).toHaveProperty("timeFormat");
  });

  it("defaults NODE_ENV to production and rejects JWT_SECRET equal to BETTER_AUTH_SECRET in production", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.resetModules();
    vi.stubEnv("NODE_ENV", undefined);
    vi.stubEnv("DATABASE_URL", "postgres://postgres:postgres@localhost:5432/test");
    vi.stubEnv("APP_URL", "http://localhost:3100");
    vi.stubEnv("API_URL", "http://localhost:8787");
    vi.stubEnv("BETTER_AUTH_SECRET", "short-dev-secret-1234");
    vi.stubEnv("JWT_SECRET", "short-jwt-secret-1234");
    // Unset NODE_ENV now defaults to production and fails closed on non-HTTPS / short secrets.
    await expect(import("../../src/env")).rejects.toThrow("Invalid environment variables");

    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DATABASE_URL", "postgres://postgres:postgres@localhost:5432/test");
    vi.stubEnv("APP_URL", "https://app.example.test");
    vi.stubEnv("API_URL", "https://api.example.test");
    vi.stubEnv("ADMIN_APP_URL", "https://admin.example.test");
    vi.stubEnv("BETTER_AUTH_SECRET", "same-production-secret-value-0000000000000");
    vi.stubEnv("JWT_SECRET", "same-production-secret-value-0000000000000");
    vi.stubEnv("ADMIN_SECRET", "production-admin-secret-value-000000000");
    vi.stubEnv("BILLING_RECONCILIATION_SECRET", "production-billing-secret-value-0000000");
    vi.stubEnv("AZURE_STORAGE_ACCOUNT_URL", "https://storage.example.test/");
    vi.stubEnv("AZURE_STORAGE_MANAGED_IDENTITY_CLIENT_ID", "11111111-1111-4111-8111-111111111111");
    vi.stubEnv("ADMIN_PORTAL_TOTP_REQUIRED", "true");
    await expect(import("../../src/env")).rejects.toThrow("Invalid environment variables");
  });

  it("pins JWT verification algorithm to HS256", () => {
    const tokenServiceSource = readFileSync(
      resolve(__dirname, "../../../../packages/auth-core/src/token-service.ts"),
      "utf8",
    );
    expect(tokenServiceSource).toMatch(/algorithms:\s*\["HS256"\]/);
  });

  it("does not expose module health error detail in /ready", async () => {
    const { createSystemRouter } = await import("../../src/routes/system");
    const router = createSystemRouter(
      { db: { execute: vi.fn().mockResolvedValue([]) } } as never,
      [{ id: "secret-check", required: true, check: async () => { throw new Error("postgres://user:pass@internal:5432"); } }],
    );
    const res = await router.request("/ready");
    expect(res.status).toBe(503);
    const body = await res.json() as { checks: Array<Record<string, unknown>> };
    expect(body.checks[0]).toEqual({ id: "secret-check", required: true, status: "not_ready" });
    expect(JSON.stringify(body)).not.toContain("postgres://");
  });
});


import { cpSync, mkdirSync, mkdtempSync, rmSync, existsSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { productApps } from "./product-layout";

import { requireTestDatabaseUrl } from "../apps/api/tests/support/database";

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const mode = process.argv[2];
if (mode !== "integration" && mode !== "admin-system") {
  throw new Error("Usage: bun scripts/run-postgres-tests.ts <integration|admin-system>");
}

const testDatabaseUrl = requireTestDatabaseUrl();

async function run(args: string[], options: { cwd?: string; env?: Record<string, string | undefined> } = {}) {
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: options.cwd ?? repositoryRoot,
      env: { ...process.env, ...options.env } as NodeJS.ProcessEnv,
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (exitCode) => {
      if (exitCode === 0) {
        resolvePromise();
      } else {
        reject(new Error(`Command failed with exit code ${exitCode ?? "unknown"}: bun ${args.join(" ")}`));
      }
    });
  });
}

const databaseEnvironment = {
  DATABASE_URL: testDatabaseUrl,
  MIGRATION_DATABASE_URL: process.env.MIGRATION_DATABASE_URL ?? testDatabaseUrl,
  TEST_DATABASE_URL: testDatabaseUrl,
  DRIZZLE_REQUIRE_DATABASE_URL: "1",
};

await run(["run", "db:migrate"], { env: databaseEnvironment });

if (mode === "integration") {
  await run(["run", "--cwd", "apps/api", "test:integration"], { env: databaseEnvironment });
} else {
  // Prefer RUNNER_TEMP on CI so the ~1.5 GB fixture + node_modules lives on the runner's
  // workspace disk rather than a size/quota-limited tmpfs /tmp mount.
  const fixtureParent = process.env.RUNNER_TEMP?.trim() || tmpdir();
  mkdirSync(fixtureParent, { recursive: true });
  const fixtureRoot = mkdtempSync(join(fixtureParent, "saas-browser-fixture-"));
  let fixtureCleaned = false;
  const cleanupFixture = () => {
    if (fixtureCleaned) return;
    fixtureCleaned = true;
    rmSync(fixtureRoot, { recursive: true, force: true });
  };
  const onSignal = (signal: NodeJS.Signals) => {
    cleanupFixture();
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  const exclude = new Set(["node_modules", ".git", "coverage", "test-results", "playwright-report"]);
  try {
    for (const directory of ["apps/api", "apps/web", "apps/admin", ...productApps, "packages"]) {
      cpSync(join(repositoryRoot, directory), join(fixtureRoot, directory), { recursive: true,
        filter: path => !exclude.has(basename(path)) && !basename(path).startsWith(".env") && !basename(path).startsWith(".next") && !path.endsWith(".tsbuildinfo"),
      });
    }
    for (const file of ["package.json", "bun.lock", "tsconfig.base.json"]) copyFileSync(join(repositoryRoot, file), join(fixtureRoot, file));
    await run(["install", "--frozen-lockfile", "--ignore-scripts"], { cwd: fixtureRoot });
    copyFileSync(join(repositoryRoot, "apps/api/tests/support/billing-catalog.json"), join(fixtureRoot, "apps/api/src/composition/product-billing.json"));
    const adminEmail = process.env.E2E_ADMIN_EMAIL ?? "admin-e2e@example.test";
    const adminPassword = process.env.E2E_ADMIN_PASSWORD ?? "System-test-password-2026!";
    const userEmail = process.env.E2E_USER_EMAIL ?? "user-e2e@example.test";
    const userPassword = process.env.E2E_USER_PASSWORD ?? "System-test-user-password-2026!";
    const apiPort = process.env.E2E_API_PORT ?? "18787";
    const adminPort = process.env.E2E_ADMIN_PORT ?? "13101";
    const webPort = process.env.E2E_WEB_PORT ?? "13100";
    const webUrl = `http://127.0.0.1:${webPort}`;
    const apiUrl = `http://127.0.0.1:${apiPort}`;
    const adminUrl = `http://127.0.0.1:${adminPort}`;
    const systemEnvironment = {
      ...databaseEnvironment,
      NODE_ENV: "test",
      BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? "system-test-better-auth-secret-2026",
      JWT_SECRET: process.env.JWT_SECRET ?? "system-test-jwt-secret-2026",
      JWT_ISSUER: process.env.JWT_ISSUER ?? "api-test",
      JWT_AUDIENCE: process.env.JWT_AUDIENCE ?? "test-clients",
      AZURE_PRIVACY_EXPORT_STORAGE_CONNECTION_STRING: process.env.AZURE_PRIVACY_EXPORT_STORAGE_CONNECTION_STRING ?? "UseDevelopmentStorage=true",
      AZURE_PRIVACY_EXPORT_STORAGE_CONTAINER: process.env.AZURE_PRIVACY_EXPORT_STORAGE_CONTAINER ?? "privacy-exports",
      BILLING_RECONCILIATION_SECRET: "system-test-reconciliation-secret-2026",
      ADMIN_PORTAL_TOTP_REQUIRED: "false",
      PORT: apiPort,
      WORKER_HEALTH_PORT: process.env.E2E_WORKER_HEALTH_PORT ?? "18788",
      WORKER_CONCURRENCY: "2",
      APP_URL: webUrl,
      API_URL: apiUrl,
      ADMIN_APP_URL: adminUrl,
      NEXT_PUBLIC_APP_URL: webUrl,
      NEXT_PUBLIC_API_URL: apiUrl,
      NEXT_PUBLIC_MAIN_APP_URL: webUrl,
      NEXT_DIST_DIR: ".next-system",
      NEXT_PUBLIC_APP_NAME: "SingleTenant Hono System Test",
      BETTER_AUTH_ALLOWED_ORIGINS: `${webUrl},${adminUrl},${apiUrl}`,
      ADMIN_ALLOWLIST: adminEmail,
      E2E_SYSTEM: "1",
      ADMIN_SECRET: process.env.E2E_ADMIN_SECRET ?? "System-test-admin-secret-2026",
      E2E_ADMIN_SECRET: process.env.E2E_ADMIN_SECRET ?? "System-test-admin-secret-2026",
      E2E_ADMIN_EMAIL: adminEmail,
      E2E_ADMIN_PASSWORD: adminPassword,
      E2E_USER_EMAIL: userEmail,
      E2E_USER_PASSWORD: userPassword,
      PLAYWRIGHT_API_URL: apiUrl,
      PLAYWRIGHT_BASE_URL: adminUrl,
      PLAYWRIGHT_PORT: adminPort,
      PLAYWRIGHT_WEB_PORT: webPort,
      PLAYWRIGHT_WEB_URL: webUrl,
    };

    await run(["run", "--cwd", "apps/api", "test:e2e:fixtures"], { cwd: fixtureRoot, env: systemEnvironment });
    try {
      await run(["run", "--cwd", "apps/admin", "test:e2e:system"], { cwd: fixtureRoot, env: systemEnvironment });
    } finally {
      await run(["run", "--cwd", "apps/api", "test:e2e:fixtures", "--", "--cleanup"], { cwd: fixtureRoot, env: systemEnvironment });
      await run(["run", "--cwd", "apps/api", "test:e2e:fixtures", "--", "--verify-clean"], { cwd: fixtureRoot, env: systemEnvironment });
      for (const report of ["test-results", "playwright-report"]) {
        const source = join(fixtureRoot, "apps/admin", report);
        if (existsSync(source)) cpSync(source, join(repositoryRoot, "apps/admin", report), { recursive: true });
      }
    }
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    cleanupFixture();
  }
}

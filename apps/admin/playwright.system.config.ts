import { defineConfig, devices } from "@playwright/test";

const adminPort = Number(process.env.PLAYWRIGHT_PORT ?? 13101);
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${adminPort}`;
const apiURL = process.env.PLAYWRIGHT_API_URL ?? "http://127.0.0.1:18787";
const webPort = Number(process.env.PLAYWRIGHT_WEB_PORT ?? 13100);
const webURL = process.env.PLAYWRIGHT_WEB_URL ?? `http://127.0.0.1:${webPort}`;
const webServerTimeout = Number(process.env.PLAYWRIGHT_WEBSERVER_TIMEOUT ?? (process.env.CI ? 300_000 : 120_000));

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "**/*.system.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: process.env.CI ? "github" : "list",
  expect: { timeout: 20_000 },
  timeout: 120_000,
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "bun --cwd ../api src/server.ts",
      url: `${apiURL}/ready`,
      reuseExistingServer: false,
      timeout: webServerTimeout,
    },
    {
      command: "bun --cwd ../api src/worker.ts",
      url: `http://127.0.0.1:${process.env.WORKER_HEALTH_PORT ?? 18788}/ready`,
      reuseExistingServer: false,
      timeout: webServerTimeout,
    },
    {
      command: `bunx next dev -p ${adminPort}`,
      url: baseURL,
      reuseExistingServer: false,
      timeout: webServerTimeout,
    },
    {
      command: `bunx next dev -p ${webPort}`,
      cwd: "../web",
      url: webURL,
      reuseExistingServer: false,
      timeout: webServerTimeout,
    },
  ],
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});

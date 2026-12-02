import { afterEach, describe, expect, it, vi } from "vitest";

import { databasePoolMax, jobQueuePoolMax } from "../../src/config/connection-pools";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("connection pool sizes", () => {
  it("keeps the roomy development defaults outside production", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DATABASE_POOL_MAX", "");
    vi.stubEnv("JOB_QUEUE_POOL_MAX", "");
    expect(databasePoolMax()).toBe(10);
    expect(jobQueuePoolMax()).toBe(5);
  });

  it("uses small pools in production so overlapping revisions fit the server", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DATABASE_POOL_MAX", "");
    vi.stubEnv("JOB_QUEUE_POOL_MAX", "");
    expect(databasePoolMax()).toBe(2);
    expect(jobQueuePoolMax()).toBe(1);
    expect(jobQueuePoolMax({ worker: true })).toBe(2);
  });

  it("honours explicit overrides and ignores invalid ones", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DATABASE_POOL_MAX", "8");
    vi.stubEnv("JOB_QUEUE_POOL_MAX", "0");
    expect(databasePoolMax()).toBe(8);
    expect(jobQueuePoolMax()).toBe(1);
    vi.stubEnv("DATABASE_POOL_MAX", "many");
    expect(databasePoolMax()).toBe(2);
  });
});

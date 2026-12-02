import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import { createPostgresMobileSignInBackoffStore } from "../../../src/modules/security/postgres-mobile-backoff-store";

describe("PostgreSQL mobile sign-in backoff store", () => {
  it("computes retryAfterSeconds from persisted failure count and updatedAt", async () => {
    const now = Date.parse("2026-08-09T12:00:10.000Z");
    const limit = vi.fn().mockResolvedValue([{
      count: 6,
      updatedAt: new Date("2026-08-09T12:00:00.000Z"),
      resetAt: new Date("2026-08-09T13:00:00.000Z"),
    }]);
    const db = {
      select: vi.fn(() => ({ from: vi.fn(() => ({ where: vi.fn(() => ({ limit })) })) })),
    };

    const store = createPostgresMobileSignInBackoffStore(db as never);
    // 6 failures -> 30s backoff from 12:00:00 -> 20s left at 12:00:10
    await expect(store.retryAfterSeconds("user@example.com:203.0.113.5", now)).resolves.toBe(20);
  });

  it("hashes keys before writing failures and clearing them", async () => {
    const onConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
    const values = vi.fn(() => ({ onConflictDoUpdate }));
    const deleteWhere = vi.fn().mockResolvedValue(undefined);
    const db = {
      insert: vi.fn(() => ({ values })),
      delete: vi.fn(() => ({ where: deleteWhere })),
    };

    const store = createPostgresMobileSignInBackoffStore(db as never);
    await store.recordFailure("user@example.com:203.0.113.5", Date.parse("2026-08-09T12:00:00.000Z"));
    await store.clearFailures("user@example.com:203.0.113.5");

    expect(values).toHaveBeenCalledWith(expect.objectContaining({
      key: createHash("sha256").update("mobile-sign-in-backoff:user@example.com:203.0.113.5").digest("hex"),
      count: 1,
    }));
    expect(onConflictDoUpdate).toHaveBeenCalledOnce();
    expect(deleteWhere).toHaveBeenCalledOnce();
  });
});

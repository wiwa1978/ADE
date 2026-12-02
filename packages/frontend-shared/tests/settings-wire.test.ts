import { describe, expect, it } from "vitest";

import {
  linkedAccountListSchema,
  passkeyListSchema,
  sessionListSchema,
} from "../src/settings/wire";

describe("settings wire schemas", () => {
  it("accepts a session with a missing user agent", () => {
    const parsed = sessionListSchema.safeParse([
      {
        id: "s1",
        token: "t1",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        expiresAt: "2026-02-01T00:00:00.000Z",
      },
    ]);

    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data[0]?.userAgent).toBeUndefined();
  });

  it("accepts an explicitly null user agent and ip address", () => {
    const parsed = sessionListSchema.safeParse([
      {
        id: "s1",
        token: "t1",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        expiresAt: "2026-02-01T00:00:00.000Z",
        ipAddress: null,
        userAgent: null,
      },
    ]);

    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data[0]?.userAgent).toBeNull();
  });

  it("normalises Date timestamps to the wire string form", () => {
    const parsed = sessionListSchema.safeParse([
      {
        id: "s1",
        token: "t1",
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        updatedAt: new Date("2026-01-01T00:00:00.000Z"),
        expiresAt: new Date("2026-02-01T00:00:00.000Z"),
      },
    ]);

    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data[0]?.createdAt).toBe("2026-01-01T00:00:00.000Z");
  });

  it("rejects a session payload missing its token instead of asserting it", () => {
    const parsed = sessionListSchema.safeParse([
      { id: "s1", createdAt: "2026-01-01T00:00:00.000Z" },
    ]);

    expect(parsed.success).toBe(false);
  });

  it("accepts passkeys without a name or creation date", () => {
    const parsed = passkeyListSchema.safeParse([{ id: "p1" }]);

    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data[0]?.name).toBeUndefined();
  });

  it("rejects a passkey payload without an id", () => {
    expect(passkeyListSchema.safeParse([{ name: "Yubikey" }]).success).toBe(false);
  });

  it("rejects a linked account payload missing its provider", () => {
    expect(linkedAccountListSchema.safeParse([{ id: "a1", accountId: "x" }]).success).toBe(false);
  });
});

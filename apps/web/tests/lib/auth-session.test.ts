import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  cookies: vi.fn(async () => ({ toString: (): string => "__Secure-session=session-token" })),
  env: {
    INTERNAL_API_URL: "http://api:8787",
    NEXT_PUBLIC_API_URL: "https://singletenant-hono-api.dev.wauters.dev",
    NEXT_PUBLIC_APP_URL: "https://singletenant-hono-web.dev.wauters.dev",
  },
}));

vi.mock("next/headers", () => ({ cookies: mocks.cookies }));
vi.mock("@/env", () => ({ env: mocks.env }));

import { getCurrentSession } from "../../src/lib/auth-session";

describe("web server-side auth session", () => {
  beforeEach(() => {
    mocks.fetch.mockReset();
    mocks.fetch.mockResolvedValue(new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", mocks.fetch);
  });

  it("checks the session through the internal API URL when configured", async () => {
    await expect(getCurrentSession()).resolves.toBeNull();

    expect(mocks.fetch).toHaveBeenCalledWith(
      "http://api:8787/me/session",
      expect.objectContaining({
        method: "GET",
        headers: { cookie: "__Secure-session=session-token" },
        cache: "no-store",
      }),
    );
  });

  it("surfaces API outages rather than treating them as logged out", async () => {
    mocks.fetch.mockRejectedValue(new Error("network unavailable"));
    await expect(getCurrentSession()).rejects.toThrow("network unavailable");
    mocks.fetch.mockResolvedValue(new Response(null, { status: 503 }));
    await expect(getCurrentSession()).rejects.toThrow("Session API returned HTTP 503");
  });
});

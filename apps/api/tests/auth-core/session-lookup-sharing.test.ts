import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
}));

vi.mock("better-auth", () => ({ betterAuth: () => ({ api: { getSession: mocks.getSession }, handler: vi.fn() }) }));

import { createAuthModule } from "@platform/auth-core";

const user = { id: "u1", role: "user", email: "a@example.com", emailVerified: true, banned: false, banExpires: null, twoFactorEnabled: false };

function buildApp(findById = vi.fn(async () => user)) {
  const module = createAuthModule({
    betterAuthOptions: {} as never,
    auth: { api: { getSession: mocks.getSession }, handler: vi.fn() } as never,
    users: { findById } as never,
    admin: { allowlist: new Set(), totpRequired: false },
    jwt: { secret: "x".repeat(64), issuer: "i", audience: "a", accessTokenTtlSeconds: 900, refreshTokenTtlSeconds: 3600 },
    refreshTokens: {} as never,
  });
  const app = new Hono();
  app.use("/*", module.requireAuth);
  app.get("/me", c => c.json({ ok: true }));
  return { app, findById };
}

describe("session lookups", () => {
  beforeEach(() => {
    mocks.getSession.mockReset();
    mocks.getSession.mockImplementation(async () => { await new Promise(r => setTimeout(r, 20)); return { user: { id: "u1" }, session: { id: "s1" } }; });
  });

  it("shares one lookup between requests with the same credentials that overlap", async () => {
    const { app, findById } = buildApp();
    const responses = await Promise.all(Array.from({ length: 5 }, () => app.request("/me", { headers: { cookie: "session=abc" } })));
    expect(responses.map(r => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(mocks.getSession).toHaveBeenCalledTimes(1);
    expect(findById).toHaveBeenCalledTimes(1);
  });

  it("looks again on the next request, so a revoked session is rejected immediately", async () => {
    const { app } = buildApp();
    expect((await app.request("/me", { headers: { cookie: "session=abc" } })).status).toBe(200);
    mocks.getSession.mockImplementation(async () => null);
    expect((await app.request("/me", { headers: { cookie: "session=abc" } })).status).toBe(401);
    expect(mocks.getSession).toHaveBeenCalledTimes(2);
  });

  it("never shares a lookup between different credentials", async () => {
    const { app } = buildApp();
    await Promise.all([app.request("/me", { headers: { cookie: "session=abc" } }), app.request("/me", { headers: { cookie: "session=xyz" } })]);
    expect(mocks.getSession).toHaveBeenCalledTimes(2);
  });
});

import { Hono } from "hono";
import { APIError } from "better-auth/api";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Mock ONLY the betterAuth() factory so we can stub auth.api.signInEmail
// without standing up a real Postgres + better-auth instance. The real
// `createAuthModule` (gate, route handler, token service, validators) still
// runs unmodified — this is what the previous wholesale `@platform/auth-core`
// mock was hiding.
type StubbedSession = {
  user: { id: string; role: string; email: string };
  session: { id: string };
} | null;

const mocks = vi.hoisted(() => ({
  signInEmail: vi.fn(),
  getSession: vi.fn<(args: { headers: Headers }) => Promise<StubbedSession>>(async () => null),
  authHandler: vi.fn(async () => new Response(null, { status: 200 })),
}));

vi.mock("better-auth", () => ({
  betterAuth: () => ({
    api: { getSession: mocks.getSession, signInEmail: mocks.signInEmail },
    handler: mocks.authHandler,
  }),
}));

import { createAuthModule } from "@platform/auth-core";

type FindByIdResult = Awaited<ReturnType<Parameters<typeof createAuthModule>[0]["users"]["findById"]>>;
type RefreshTokenRecord = Awaited<ReturnType<Parameters<typeof createAuthModule>[0]["refreshTokens"]["findActiveByHash"]>>;

function buildApp(opts: {
  findById: () => FindByIdResult;
  findActiveRefreshToken?: () => RefreshTokenRecord;
  findRefreshTokenByHash?: () => Awaited<ReturnType<NonNullable<Parameters<typeof createAuthModule>[0]["refreshTokens"]["findByHash"]>>>;
  rotateRefreshToken?: () => boolean | Promise<boolean>;
  onAuthenticationEvent?: Parameters<typeof createAuthModule>[0]["onAuthenticationEvent"];
  resolveClientIp?: Parameters<typeof createAuthModule>[0]["resolveClientIp"];
}) {
  const refreshTokens = {
    create: vi.fn(async () => {}),
    findActiveByHash: vi.fn(async () => opts.findActiveRefreshToken?.() ?? null),
    ...(opts.findRefreshTokenByHash ? { findByHash: vi.fn(async () => opts.findRefreshTokenByHash?.() ?? null) } : {}),
    rotate: vi.fn(async () => opts.rotateRefreshToken?.() ?? true),
    revokeByHash: vi.fn(async () => {}),
    revokeAllForUser: vi.fn(async () => {}),
    cleanupExpired: vi.fn(async () => {}),
  };

  const module = createAuthModule({
    betterAuthOptions: {} as never,
    auth: {
      api: { getSession: mocks.getSession, signInEmail: mocks.signInEmail },
      handler: mocks.authHandler,
    } as never,
    users: {
      findById: vi.fn(async () => opts.findById()),
    },
    admin: { allowlist: new Set(), totpRequired: false },
    jwt: {
      secret: "x".repeat(64),
      issuer: "test-issuer",
      audience: "test-audience",
      accessTokenTtlSeconds: 900,
      refreshTokenTtlSeconds: 3600,
    },
    refreshTokens,
    onAuthenticationEvent: opts.onAuthenticationEvent,
    resolveClientIp: opts.resolveClientIp,
  });

  const app = new Hono();
  app.route("/auth/mobile", module.mobileRouter);
  app.route("/session", module.sessionRouter);
  const authApp = new Hono();
  authApp.route("/auth", module.router);
  return { app, authApp, refreshTokens };
}

const baseUser = {
  id: "11111111-1111-1111-1111-111111111111",
  role: "user",
  email: "user@example.com",
  emailVerified: true,
  twoFactorEnabled: false,
  banned: false,
  banExpires: null,
};

function expectApiErrorCode(code: string) {
  return {
    success: false,
    error: expect.objectContaining({ code }),
  };
}

describe("POST /auth/mobile/token gate", () => {
  it("uses the host's trusted ingress resolver for audit IPs and otherwise ignores spoofed headers", async () => {
    mocks.signInEmail.mockResolvedValue({ user: { id: baseUser.id } });
    const headers = { "content-type": "application/json", "x-forwarded-for": "192.0.2.99, 198.51.100.24", "x-real-ip": "192.0.2.99" };
    const onAuthenticationEvent = vi.fn();
    const body = JSON.stringify({ email: "user@example.com", password: "password123" });
    const untrusted = buildApp({ findById: () => baseUser, onAuthenticationEvent }).app;
    expect((await untrusted.request("/auth/mobile/token", { method: "POST", headers, body })).status).toBe(200);
    expect(onAuthenticationEvent).toHaveBeenLastCalledWith(expect.objectContaining({ ip: null }));
    const resolveClientIp = vi.fn(() => "198.51.100.24");
    const trusted = buildApp({ findById: () => baseUser, onAuthenticationEvent, resolveClientIp }).app;
    expect((await trusted.request("/auth/mobile/token", { method: "POST", headers, body })).status).toBe(200);
    expect(onAuthenticationEvent).toHaveBeenLastCalledWith(expect.objectContaining({ ip: "198.51.100.24" }));
    expect(resolveClientIp).toHaveBeenCalledWith(expect.any(Headers));
  });
  beforeEach(() => {
    mocks.getSession.mockReset();
    mocks.getSession.mockResolvedValue(null);
    mocks.signInEmail.mockReset();
    mocks.authHandler.mockReset();
    mocks.authHandler.mockResolvedValue(new Response(null, { status: 200 }));
    mocks.signInEmail.mockResolvedValue({ user: { id: baseUser.id } });
  });

  async function call(app: Hono) {
    return app.request("/auth/mobile/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "user@example.com", password: "password123" }),
    });
  }

  it("401 INVALID_CREDENTIALS when better-auth refuses sign-in", async () => {
    mocks.signInEmail.mockResolvedValueOnce({});
    const { app, refreshTokens } = buildApp({ findById: () => baseUser });
    const res = await call(app);
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject(expectApiErrorCode("INVALID_CREDENTIALS"));
    expect(refreshTokens.create).not.toHaveBeenCalled();
  });

  it("403 EMAIL_NOT_VERIFIED when account email is unverified", async () => {
    const { app, refreshTokens } = buildApp({
      findById: () => ({ ...baseUser, emailVerified: false }),
    });
    const res = await call(app);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject(expectApiErrorCode("EMAIL_NOT_VERIFIED"));
    // CRITICAL: no refresh token persisted for an ungated user
    expect(refreshTokens.create).not.toHaveBeenCalled();
  });

  it("403 TWO_FACTOR_REQUIRED when account has 2FA enabled", async () => {
    const { app, refreshTokens } = buildApp({
      findById: () => ({ ...baseUser, twoFactorEnabled: true }),
    });
    const res = await call(app);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject(expectApiErrorCode("TWO_FACTOR_REQUIRED"));
    expect(refreshTokens.create).not.toHaveBeenCalled();
  });

  it("403 ACCOUNT_BANNED for banned accounts", async () => {
    const { app, refreshTokens } = buildApp({
      findById: () => ({ ...baseUser, banned: true }),
    });
    const res = await call(app);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject(expectApiErrorCode("ACCOUNT_BANNED"));
    expect(refreshTokens.create).not.toHaveBeenCalled();
  });

  it("401 INVALID_CREDENTIALS when persisted user has been deleted between signIn and findById", async () => {
    const { app, refreshTokens } = buildApp({ findById: () => null });
    const res = await call(app);
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject(expectApiErrorCode("INVALID_CREDENTIALS"));
    expect(refreshTokens.create).not.toHaveBeenCalled();
  });

  it("200 issues tokens for a fully verified, un-2FA, un-banned user", async () => {
    const { app, refreshTokens } = buildApp({ findById: () => baseUser });
    const res = await call(app);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      success: boolean;
      data: { accessToken: string; refreshToken: string; tokenType: string };
    };
    expect(body.success).toBe(true);
    expect(body.data.tokenType).toBe("Bearer");
    expect(body.data.accessToken.length).toBeGreaterThan(16);
    expect(body.data.refreshToken.length).toBeGreaterThan(16);
    expect(refreshTokens.create).toHaveBeenCalledOnce();
  });

  it("records successful and rejected mobile login outcomes", async () => {
    const onAuthenticationEvent = vi.fn().mockResolvedValue(undefined);
    const { app } = buildApp({ findById: () => baseUser, onAuthenticationEvent });

    expect((await call(app)).status).toBe(200);
    expect(onAuthenticationEvent).toHaveBeenCalledWith(expect.objectContaining({
      outcome: "success",
      source: "mobile",
      userId: baseUser.id,
      statusCode: 200,
    }));

    mocks.signInEmail.mockResolvedValueOnce({});
    expect((await call(app)).status).toBe(401);
    expect(onAuthenticationEvent).toHaveBeenCalledWith(expect.objectContaining({
      outcome: "failure",
      source: "mobile",
      statusCode: 401,
      errorCode: "INVALID_CREDENTIALS",
    }));
  });

  it("records web email login success and failure without credentials", async () => {
    const onAuthenticationEvent = vi.fn().mockResolvedValue(undefined);
    const { authApp } = buildApp({ findById: () => baseUser, onAuthenticationEvent });
    mocks.authHandler.mockResolvedValueOnce(new Response(JSON.stringify({ user: { id: baseUser.id } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));

    const success = await authApp.request("/auth/sign-in/email", { method: "POST" });
    expect(success.status).toBe(200);
    expect(onAuthenticationEvent).toHaveBeenCalledWith(expect.objectContaining({
      outcome: "success",
      source: "web",
      userId: baseUser.id,
    }));

    mocks.authHandler.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: "INVALID_CREDENTIALS", message: "Invalid credentials" } }), {
      status: 401,
      headers: { "content-type": "application/json" },
    }));
    const failure = await authApp.request("/auth/sign-in/email", { method: "POST" });
    expect(failure.status).toBe(401);
    expect(onAuthenticationEvent).toHaveBeenCalledWith(expect.objectContaining({
      outcome: "failure",
      source: "web",
      errorCode: "INVALID_CREDENTIALS",
    }));
    expect(JSON.stringify(onAuthenticationEvent.mock.calls)).not.toContain("user@example.com");
    expect(JSON.stringify(onAuthenticationEvent.mock.calls)).not.toContain("password123");
  });
});

describe("bearer-token auth lifecycle gate", () => {
  beforeEach(() => {
    mocks.getSession.mockReset();
    mocks.getSession.mockResolvedValue(null);
    mocks.signInEmail.mockReset();
    mocks.signInEmail.mockResolvedValue({ user: { id: baseUser.id } });
  });

  async function issueAccessToken(findById: () => FindByIdResult = () => baseUser) {
    const { app } = buildApp({ findById });
    const res = await callMobileToken(app);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { accessToken: string } };
    return body.data.accessToken;
  }

  async function callSession(app: Hono, accessToken: string) {
    return app.request("/session/me", {
      headers: { authorization: `Bearer ${accessToken}` },
    });
  }

  async function callMobileToken(app: Hono) {
    return app.request("/auth/mobile/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "user@example.com", password: "password123" }),
    });
  }

  it("401 UNAUTHORIZED for malformed bearer token instead of throwing", async () => {
    const { app } = buildApp({ findById: () => baseUser });

    const res = await callSession(app, "not-a-jwt");

    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject(expectApiErrorCode("UNAUTHORIZED"));
    expect(mocks.getSession).not.toHaveBeenCalled();
  });

  it("401 UNAUTHORIZED when bearer user was deleted after token issuance", async () => {
    const accessToken = await issueAccessToken();
    const { app } = buildApp({ findById: () => null });

    const res = await callSession(app, accessToken);

    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject(expectApiErrorCode("UNAUTHORIZED"));
  });

  it("403 ACCOUNT_BANNED when bearer user was banned after token issuance", async () => {
    const accessToken = await issueAccessToken();
    const { app } = buildApp({ findById: () => ({ ...baseUser, banned: true }) });

    const res = await callSession(app, accessToken);

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject(expectApiErrorCode("ACCOUNT_BANNED"));
  });
});

describe("cookie-session auth lifecycle gate", () => {
  it.each([
    [null, 403],
    [new Date("2099-01-01"), 403],
    [new Date("2000-01-01"), 200],
  ])("checks the current ban with expiry %s on cached browser sessions", async (banExpires, status) => {
    mocks.getSession.mockResolvedValue({ user: baseUser, session: { id: "session-1" } });
    const { app } = buildApp({ findById: () => ({ ...baseUser, banned: true, banExpires }) });
    const response = await app.request("/session/me", { headers: { cookie: "better-auth.session_token=old" } });
    expect(response.status).toBe(status);
    expect(mocks.getSession).toHaveBeenCalledWith(expect.objectContaining({
      query: { disableCookieCache: true },
    }));
    if (status === 403) expect(await response.json()).toMatchObject(expectApiErrorCode("ACCOUNT_BANNED"));
  });

  beforeEach(() => {
    mocks.getSession.mockReset();
    mocks.signInEmail.mockReset();
  });

  it("uses the persisted user instead of stale session user fields", async () => {
    mocks.getSession.mockResolvedValue({
      user: { id: baseUser.id, role: "admin", email: "stale-admin@example.com" },
      session: { id: "session-1" },
    });
    const { app } = buildApp({ findById: () => ({ ...baseUser, role: "user", email: "fresh-user@example.com" }) });

    const res = await app.request("/session/me", {
      headers: { cookie: "better-auth.session_token=session-token" },
    });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      success: true,
      data: {
        id: baseUser.id,
        role: "user",
        email: "fresh-user@example.com",
      },
    });
  });

  it("rejects cookie sessions whose user no longer exists", async () => {
    mocks.getSession.mockResolvedValue({
      user: { id: baseUser.id, role: "admin", email: "stale-admin@example.com" },
      session: { id: "session-1" },
    });
    const { app } = buildApp({ findById: () => null });

    const res = await app.request("/session/me", {
      headers: { cookie: "better-auth.session_token=session-token" },
    });

    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toMatchObject(expectApiErrorCode("UNAUTHORIZED"));
  });
});

describe("POST /auth/mobile/refresh lifecycle gate", () => {
  beforeEach(() => {
    mocks.getSession.mockReset();
    mocks.getSession.mockResolvedValue(null);
    mocks.signInEmail.mockReset();
    mocks.signInEmail.mockResolvedValue({ user: { id: baseUser.id } });
  });

  async function callRefresh(app: Hono) {
    return app.request("/auth/mobile/refresh", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: "r".repeat(32) }),
    });
  }

  it("401 INVALID_REFRESH_TOKEN when refresh token is missing or inactive", async () => {
    const { app, refreshTokens } = buildApp({ findById: () => baseUser });

    const res = await callRefresh(app);

    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject(expectApiErrorCode("INVALID_REFRESH_TOKEN"));
    expect(refreshTokens.rotate).not.toHaveBeenCalled();
  });

  it("401 INVALID_REFRESH_TOKEN when refresh token user was deleted", async () => {
    const { app, refreshTokens } = buildApp({
      findById: () => null,
      findActiveRefreshToken: () => ({ userId: baseUser.id }),
    });

    const res = await callRefresh(app);

    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject(expectApiErrorCode("INVALID_REFRESH_TOKEN"));
    expect(refreshTokens.rotate).not.toHaveBeenCalled();
  });

  it("403 ACCOUNT_BANNED when refresh token user is banned", async () => {
    const { app, refreshTokens } = buildApp({
      findById: () => ({ ...baseUser, banned: true }),
      findActiveRefreshToken: () => ({ userId: baseUser.id }),
    });

    const res = await callRefresh(app);

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject(expectApiErrorCode("ACCOUNT_BANNED"));
    expect(refreshTokens.rotate).not.toHaveBeenCalled();
  });

  it("401 REFRESH_TOKEN_REUSED and revokes all user tokens when an already-rotated token is replayed", async () => {
    const { app, refreshTokens } = buildApp({
      findById: () => baseUser,
      findRefreshTokenByHash: () => ({
        userId: baseUser.id,
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: new Date(Date.now() - 10_000),
        replacedByTokenHash: "next-hash",
      }),
    });

    const res = await callRefresh(app);

    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject(expectApiErrorCode("REFRESH_TOKEN_REUSED"));
    expect(refreshTokens.revokeAllForUser).toHaveBeenCalledWith(baseUser.id);
    expect(refreshTokens.rotate).not.toHaveBeenCalled();
  });

  it("401 REFRESH_TOKEN_REUSED when rotation loses the race", async () => {
    const { app, refreshTokens } = buildApp({
      findById: () => baseUser,
      findActiveRefreshToken: () => ({ userId: baseUser.id }),
      rotateRefreshToken: () => false,
    });

    const res = await callRefresh(app);

    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject(expectApiErrorCode("REFRESH_TOKEN_REUSED"));
    expect(refreshTokens.revokeAllForUser).toHaveBeenCalledWith(baseUser.id);
  });

  it("200 rotates refresh token for eligible users", async () => {
    const { app, refreshTokens } = buildApp({
      findById: () => baseUser,
      findActiveRefreshToken: () => ({ userId: baseUser.id }),
    });

    const res = await callRefresh(app);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      success: true,
      data: {
        tokenType: "Bearer",
      },
    });
    expect(refreshTokens.rotate).toHaveBeenCalledOnce();
  });
});

describe("POST /auth/mobile/token credential-stuffing backoff", () => {
  beforeEach(() => {
    mocks.getSession.mockReset();
    mocks.getSession.mockResolvedValue(null);
    mocks.signInEmail.mockReset();
    mocks.authHandler.mockReset();
    mocks.authHandler.mockResolvedValue(new Response(null, { status: 200 }));
  });

  function callToken(app: Hono, email = "user@example.com") {
    return app.request("/auth/mobile/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "wrong-password" }),
    });
  }

  it("answers 401 when better-auth rejects the credentials, then backs the account off", async () => {
    mocks.signInEmail.mockRejectedValue(
      APIError.from("UNAUTHORIZED", { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" }),
    );
    const { app } = buildApp({ findById: () => baseUser });

    for (let attempt = 1; attempt <= 6; attempt += 1) {
      expect((await callToken(app)).status).toBe(401);
    }

    const blocked = await callToken(app);

    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBe("30");
    expect(await blocked.json()).toMatchObject(expectApiErrorCode("RATE_LIMITED"));
    expect(mocks.signInEmail).toHaveBeenCalledTimes(6);
  });

  it("backs off each account independently", async () => {
    mocks.signInEmail.mockRejectedValue(
      APIError.from("UNAUTHORIZED", { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" }),
    );
    const { app } = buildApp({ findById: () => baseUser });

    for (let attempt = 1; attempt <= 6; attempt += 1) {
      expect((await callToken(app)).status).toBe(401);
    }

    expect((await callToken(app)).status).toBe(429);
    expect((await callToken(app, "other@example.com")).status).toBe(401);
  });

  it("normalizes the account key so casing cannot open a fresh bucket", async () => {
    mocks.signInEmail.mockRejectedValue(
      APIError.from("UNAUTHORIZED", { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" }),
    );
    const { app } = buildApp({ findById: () => baseUser });

    for (let attempt = 1; attempt <= 6; attempt += 1) {
      expect((await callToken(app)).status).toBe(401);
    }

    expect((await callToken(app, "USER@Example.com")).status).toBe(429);
  });

  it("clears the failure count once the credentials verify", async () => {
    mocks.signInEmail.mockRejectedValue(
      APIError.from("UNAUTHORIZED", { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" }),
    );
    const { app } = buildApp({ findById: () => baseUser });

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      expect((await callToken(app)).status).toBe(401);
    }

    mocks.signInEmail.mockResolvedValueOnce({ user: { id: baseUser.id } });
    expect((await callToken(app)).status).toBe(200);

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      expect((await callToken(app)).status).toBe(401);
    }
  });

  it("propagates non-credential failures instead of counting them", async () => {
    mocks.signInEmail.mockRejectedValue(new Error("database is down"));
    const { app } = buildApp({ findById: () => baseUser });

    expect((await callToken(app)).status).toBe(500);
  });
});

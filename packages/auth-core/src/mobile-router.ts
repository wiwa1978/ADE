import { isAPIError } from "better-auth/api";
import { zValidator } from "@hono/zod-validator";
import { Hono, type Context } from "hono";

import {
  errorCode,
  mobileRefreshRequestSchema,
  mobileRevokeRequestSchema,
  mobileTokenRequestSchema,
} from "@platform/contracts";

import { enforceMobileSignInGate } from "./mobile-sign-in-gate";
import type { createTokenService } from "./token-service";
import type { AuthContextVariables, AuthModuleOptions, MobileSignInBackoffStore } from "./types";

const MOBILE_SIGN_IN_FAILURE_ALLOWANCE = 5;
const MOBILE_SIGN_IN_BACKOFF_BASE_MS = 30_000;
const MOBILE_SIGN_IN_BACKOFF_MAX_MS = 15 * 60_000;
const MOBILE_SIGN_IN_FAILURE_RETENTION_MS = 60 * 60_000;
const MOBILE_SIGN_IN_TRACKED_ACCOUNTS = 10_000;

type MobileSignInFailureState = {
  failures: number;
  blockedUntil: number;
  expiresAt: number;
};

export function mobileSignInBackoffMs(failures: number) {
  const overage = failures - MOBILE_SIGN_IN_FAILURE_ALLOWANCE;
  if (overage <= 0) return 0;
  return Math.min(MOBILE_SIGN_IN_BACKOFF_BASE_MS * 2 ** (overage - 1), MOBILE_SIGN_IN_BACKOFF_MAX_MS);
}

function createInMemoryMobileSignInBackoffStore(): MobileSignInBackoffStore {
  const failuresByAccount = new Map<string, MobileSignInFailureState>();

  function prune(now: number) {
    for (const [account, state] of failuresByAccount) {
      if (state.expiresAt <= now) failuresByAccount.delete(account);
    }
  }

  return {
    async retryAfterSeconds(key, now) {
      prune(now);
      const state = failuresByAccount.get(key);
      if (!state || state.blockedUntil <= now) return 0;
      return Math.ceil((state.blockedUntil - now) / 1000);
    },
    async recordFailure(key, now) {
      prune(now);
      const existing = failuresByAccount.get(key);
      const failures = (existing && existing.expiresAt > now ? existing.failures : 0) + 1;
      const backoffMs = mobileSignInBackoffMs(failures);

      if (!existing && failuresByAccount.size >= MOBILE_SIGN_IN_TRACKED_ACCOUNTS) {
        const oldest = failuresByAccount.keys().next();
        if (!oldest.done) failuresByAccount.delete(oldest.value);
      }

      failuresByAccount.set(key, {
        failures,
        blockedUntil: now + backoffMs,
        expiresAt: now + Math.max(MOBILE_SIGN_IN_FAILURE_RETENTION_MS, backoffMs),
      });
    },
    async clearFailures(key) {
      failuresByAccount.delete(key);
    },
  };
}

function invalidRefreshTokenResponse(c: { json: (body: unknown, status?: number) => Response }) {
  return c.json(
    {
      success: false,
      error: {
        code: errorCode.invalidRefreshToken,
        message: "Invalid refresh token",
      },
    },
    401,
  );
}

function reusedRefreshTokenResponse(c: { json: (body: unknown, status?: number) => Response }) {
  return c.json(
    {
      success: false,
      error: {
        code: errorCode.refreshTokenReused,
        message: "Refresh token has already been used",
      },
    },
    401,
  );
}

export function gateInputForUser(user: NonNullable<Awaited<ReturnType<AuthModuleOptions["users"]["findById"]>>>) {
  return {
    emailVerified: user.emailVerified ?? false,
    twoFactorEnabled: user.twoFactorEnabled ?? false,
    banned: user.banned ?? false,
    banExpires: user.banExpires ?? null,
  };
}

type NotifyAuthentication = (
  c: Context<{ Variables: AuthContextVariables }>,
  event: {
    outcome: "success" | "failure";
    source: "web" | "mobile";
    userId?: string | null;
    statusCode: number;
    errorCode?: string | null;
    errorMessage?: string | null;
  },
) => Promise<void>;

export function createMobileAuthRouter(deps: {
  auth: { api: { signInEmail: (args: { body: { email: string; password: string }; asResponse: false }) => Promise<unknown> } };
  options: AuthModuleOptions;
  tokenService: ReturnType<typeof createTokenService>;
  notifyAuthentication: NotifyAuthentication;
}) {
  const { auth, options, tokenService, notifyAuthentication } = deps;
  const backoffStore = options.mobileSignInBackoff ?? createInMemoryMobileSignInBackoffStore();
  const mobileRouter = new Hono<{ Variables: AuthContextVariables }>();

  function mobileSignInKey(email: string, headers: Headers) {
    const normalizedEmail = email.trim().toLowerCase();
    const clientIp = options.resolveClientIp?.(headers);
    return clientIp ? `${normalizedEmail}:${clientIp}` : normalizedEmail;
  }

  mobileRouter.post("/token", zValidator("json", mobileTokenRequestSchema), async (c) => {
    const body = c.req.valid("json");
    const account = mobileSignInKey(body.email, c.req.raw.headers);
    const now = Date.now();

    const retryAfterSeconds = await backoffStore.retryAfterSeconds(account, now);
    if (retryAfterSeconds > 0) {
      await notifyAuthentication(c, {
        outcome: "failure",
        source: "mobile",
        statusCode: 429,
        errorCode: errorCode.rateLimited,
        errorMessage: "Too many sign-in attempts",
      });
      c.header("retry-after", String(retryAfterSeconds));
      return c.json(
        {
          success: false,
          error: {
            code: errorCode.rateLimited,
            message: "Too many sign-in attempts",
          },
        },
        429,
      );
    }

    const signInResult = (await auth.api.signInEmail({
      body: {
        email: body.email,
        password: body.password,
      },
      asResponse: false,
    }).catch((error: unknown) => {
      if (isAPIError(error) && error.statusCode === 401) return null;
      throw error;
    })) as { user?: { id?: string } } | null;

    const userId = signInResult?.user?.id;
    if (!userId) {
      await backoffStore.recordFailure(account, now);
      await notifyAuthentication(c, {
        outcome: "failure",
        source: "mobile",
        statusCode: 401,
        errorCode: errorCode.invalidCredentials,
        errorMessage: "Invalid credentials",
      });
      return c.json(
        {
          success: false,
          error: {
            code: errorCode.invalidCredentials,
            message: "Invalid credentials",
          },
        },
        401,
      );
    }

    await backoffStore.clearFailures(account);

    // Re-load the persisted user so the gate evaluates the authoritative
    // emailVerified / twoFactorEnabled / banned flags rather than whatever
    // shape better-auth returned. Same gate is used for the future social
    // login mobile path (see enforceMobileSignInGate).
    const persistedUser = await options.users.findById(userId);
    if (!persistedUser) {
      await backoffStore.recordFailure(account, now);
      await notifyAuthentication(c, {
        outcome: "failure",
        source: "mobile",
        userId,
        statusCode: 401,
        errorCode: errorCode.invalidCredentials,
        errorMessage: "Invalid credentials",
      });
      return c.json(
        {
          success: false,
          error: {
            code: errorCode.invalidCredentials,
            message: "Invalid credentials",
          },
        },
        401,
      );
    }

    const gate = enforceMobileSignInGate(gateInputForUser(persistedUser));

    if (!gate.ok) {
      await notifyAuthentication(c, {
        outcome: "failure",
        source: "mobile",
        userId,
        statusCode: gate.status,
        errorCode: gate.errorCode,
        errorMessage: gate.error,
      });
      return c.json(
        {
          success: false,
          error: {
            code: gate.errorCode,
            message: gate.error,
          },
        },
        gate.status,
      );
    }

    await options.refreshTokens.cleanupExpired();
    const accessToken = await tokenService.signAccessToken(userId);
    const refreshToken = tokenService.createRefreshToken();
    const refreshTokenHash = tokenService.hashRefreshToken(refreshToken);
    const expiresAt = new Date(Date.now() + options.jwt.refreshTokenTtlSeconds * 1000);

    await options.refreshTokens.create({
      tokenHash: refreshTokenHash,
      userId,
      expiresAt,
    });
    await notifyAuthentication(c, { outcome: "success", source: "mobile", userId, statusCode: 200 });

    return c.json({
      success: true,
      data: {
        accessToken,
        refreshToken,
        expiresInSeconds: options.jwt.accessTokenTtlSeconds,
        tokenType: "Bearer",
      },
    });
  });

  mobileRouter.post("/refresh", zValidator("json", mobileRefreshRequestSchema), async (c) => {
    await options.refreshTokens.cleanupExpired();
    const body = c.req.valid("json");
    const currentTokenHash = tokenService.hashRefreshToken(body.refreshToken);
    let activeToken: { userId: string } | null = null;

    if (options.refreshTokens.findByHash) {
      const record = await options.refreshTokens.findByHash(currentTokenHash);
      if (!record) {
        return invalidRefreshTokenResponse(c);
      }

      if (record.revokedAt) {
        if (record.replacedByTokenHash) {
          await options.refreshTokens.revokeAllForUser?.(record.userId);
          return reusedRefreshTokenResponse(c);
        }
        return invalidRefreshTokenResponse(c);
      }

      if (record.expiresAt <= new Date()) {
        return invalidRefreshTokenResponse(c);
      }

      activeToken = { userId: record.userId };
    } else {
      activeToken = await options.refreshTokens.findActiveByHash(currentTokenHash);
    }

    if (!activeToken) {
      return invalidRefreshTokenResponse(c);
    }

    const persistedUser = await options.users.findById(activeToken.userId);
    if (!persistedUser) {
      return invalidRefreshTokenResponse(c);
    }

    const gate = enforceMobileSignInGate(gateInputForUser(persistedUser));
    if (!gate.ok) {
      return c.json(
        {
          success: false,
          error: {
            code: gate.errorCode,
            message: gate.error,
          },
        },
        gate.status,
      );
    }

    const nextRefreshToken = tokenService.createRefreshToken();
    const nextRefreshTokenHash = tokenService.hashRefreshToken(nextRefreshToken);

    const rotated = await options.refreshTokens.rotate({
      currentTokenHash,
      nextTokenHash: nextRefreshTokenHash,
      userId: activeToken.userId,
      nextExpiresAt: new Date(Date.now() + options.jwt.refreshTokenTtlSeconds * 1000),
    });

    if (!rotated) {
      await options.refreshTokens.revokeAllForUser?.(activeToken.userId);
      return reusedRefreshTokenResponse(c);
    }

    const accessToken = await tokenService.signAccessToken(activeToken.userId);

    return c.json({
      success: true,
      data: {
        accessToken,
        refreshToken: nextRefreshToken,
        expiresInSeconds: options.jwt.accessTokenTtlSeconds,
        tokenType: "Bearer",
      },
    });
  });

  mobileRouter.post("/revoke", zValidator("json", mobileRevokeRequestSchema), async (c) => {
    const body = c.req.valid("json");
    await options.refreshTokens.revokeByHash(tokenService.hashRefreshToken(body.refreshToken));
    return c.json({ success: true, data: { revoked: true } });
  });

  return mobileRouter;
}

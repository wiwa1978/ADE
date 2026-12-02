import { betterAuth } from "better-auth";
import { Hono } from "hono";

import { errorCode } from "@platform/contracts";
import { normalizeAuthRole } from "@platform/auth-shared";

import { enforceAccountAccess } from "./account-access-gate";
import { createAuthenticationNotifier, parseAuthenticationPayload, redactAuthLogBody } from "./auth-events";
import { createRequireAdminAccess } from "./middleware/require-admin-access";
import { requireAdmin } from "./middleware/require-admin";
import { createRequireAuth } from "./middleware/require-auth";
import { createMobileAuthRouter, gateInputForUser } from "./mobile-router";
import { enforceMobileSignInGate } from "./mobile-sign-in-gate";
import { createTokenService } from "./token-service";
import type { AuthContextVariables, AuthModuleOptions } from "./types";

export function createAuthModule(options: AuthModuleOptions) {
  const auth = options.auth ?? betterAuth(options.betterAuthOptions);
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const tokenService = createTokenService({
    secret: options.jwt.secret,
    issuer: options.jwt.issuer,
    audience: options.jwt.audience,
    accessTokenTtlSeconds: options.jwt.accessTokenTtlSeconds,
  });
  const notifyAuthentication = createAuthenticationNotifier(options);

  const resolveAuth: Parameters<typeof createRequireAuth>[0] = async (headers) => {
    const authorization = headers.get("authorization");
    if (authorization?.startsWith("Bearer ")) {
      const token = authorization.slice("Bearer ".length).trim();

      if (token) {
        const verified = await tokenService.verifyAccessToken(token).catch(() => null);
        if (!verified) {
          return {
            ok: false,
            status: 401,
            error: "Invalid access token",
            errorCode: errorCode.unauthorized,
          };
        }

        const { userId } = verified;
        const tokenUser = await options.users.findById(userId);

        if (!tokenUser) {
          return {
            ok: false,
            status: 401,
            error: "Invalid access token",
            errorCode: errorCode.unauthorized,
          };
        }

        const gate = enforceMobileSignInGate(gateInputForUser(tokenUser));
        if (!gate.ok) {
          return {
            ok: false,
            status: gate.status,
            error: gate.error,
            errorCode: gate.errorCode,
          };
        }

        return {
          user: tokenUser,
          session: null,
        };
      }
    }

    // Authorization must observe revocation immediately, even when the browser
    // still holds a valid signed session-cache cookie.
    const session = (await auth.api.getSession({ headers, query: { disableCookieCache: true } })) as
      | {
          user?: { id?: string; role?: string | null; email?: string | null; twoFactorEnabled?: boolean | null };
          session?: unknown;
        }
      | null;

    if (!session?.user?.id) {
      return session;
    }

    const persistedUser = await options.users.findById(session.user.id);
    if (!persistedUser) {
      return null;
    }

    const accountAccess = enforceAccountAccess(persistedUser);
    if (!accountAccess.ok) return accountAccess;

    return {
      user: {
        ...persistedUser,
        twoFactorEnabled: session.user.twoFactorEnabled ?? persistedUser.twoFactorEnabled ?? null,
      },
      session: session.session ?? null,
    };
  };

  // A dashboard load fires several API calls at once with the same credentials. Requests that arrive while a lookup is
  // running share it; nothing is kept afterwards, so a revoked or banned session is rejected on the very next request.
  const inFlightAuth = new Map<string, ReturnType<typeof resolveAuth>>();
  const requireAuth = createRequireAuth((headers) => {
    const authorization = headers.get("authorization");
    const cookie = headers.get("cookie");
    if (!authorization && !cookie) return resolveAuth(headers);
    const key = `${authorization ?? ""}\n${cookie ?? ""}`;
    let pending = inFlightAuth.get(key);
    if (!pending) {
      pending = resolveAuth(headers).finally(() => inFlightAuth.delete(key));
      inFlightAuth.set(key, pending);
    }
    return pending;
  });
  const requireAdminAccess = createRequireAdminAccess({
    allowlist: options.admin.allowlist,
    totpRequired: options.admin.totpRequired,
    users: options.users,
  });

  router.on(["GET", "POST", "OPTIONS"], "/*", async (c) => {
    const response = await auth.handler(c.req.raw);
    const isEmailSignIn = c.req.method === "POST" && c.req.path.endsWith("/sign-in/email");
    const responseBody = isEmailSignIn || response.status >= 400
      ? await response.clone().text()
      : null;

    if (response.status >= 400) {
      const errorEvent = {
        method: c.req.method,
        path: c.req.path,
        status: response.status,
        body: redactAuthLogBody(responseBody ?? ""),
      };
      if (options.onAuthError) {
        options.onAuthError(errorEvent);
      } else {
        console.error("[auth-core] Auth request failed", errorEvent);
      }
    }

    if (isEmailSignIn && responseBody !== null) {
      const payload = parseAuthenticationPayload(responseBody);
      if (response.ok && payload.userId) {
        await notifyAuthentication(c, { outcome: "success", source: "web", userId: payload.userId, statusCode: response.status });
      } else if (!response.ok) {
        await notifyAuthentication(c, {
          outcome: "failure",
          source: "web",
          statusCode: response.status,
          errorCode: payload.errorCode,
          errorMessage: payload.errorMessage,
        });
      }
    }

    return response;
  });

  const sessionRouter = new Hono<{ Variables: AuthContextVariables }>();
  sessionRouter.use("/*", requireAuth);
  sessionRouter.get("/me", (c) => {
    const authUser = c.get("authUser") as { id: string; role?: string | null; email?: string | null };
    return c.json({
      success: true,
      data: {
        ...authUser,
        role: normalizeAuthRole(authUser.role),
      },
    });
  });
  sessionRouter.get("/admin/me", requireAdminAccess, (c) => {
    const authUser = c.get("authUser") as { id: string; role?: string | null; email?: string | null };
    return c.json({
      success: true,
      data: {
        ...authUser,
        role: normalizeAuthRole(authUser.role),
      },
    });
  });

  const mobileRouter = createMobileAuthRouter({
    auth,
    options,
    tokenService,
    notifyAuthentication,
  });

  return {
    auth,
    router,
    sessionRouter,
    mobileRouter,
    requireAuth,
    requireAdmin,
    requireAdminAccess,
  };
}

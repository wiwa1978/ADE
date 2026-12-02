import { getAuthCookiePrefix } from "@platform/auth-shared";
import type { MiddlewareHandler } from "hono";

import { errorCode } from "@platform/contracts/wire";

import type { AppEnv } from "../context";
import { env } from "../env";
import { expandLocalDevOriginAliases } from "../lib/local-dev-origins";

const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const SESSION_COOKIE_NAMES = [
  "better-auth.session_token",
  "__Secure-better-auth.session_token",
  "better-auth-admin.session_token",
  "__Secure-better-auth-admin.session_token",
  ...(["public", "admin"] as const).flatMap((realm) => {
    const prefix = getAuthCookiePrefix(env.API_URL, realm);
    return [`${prefix}.session_token`, `__Secure-${prefix}.session_token`];
  }),
];

function configuredOrigins() {
  return expandLocalDevOriginAliases([
    env.APP_URL,
    env.API_URL,
    env.ADMIN_APP_URL,
    ...(env.BETTER_AUTH_ALLOWED_ORIGINS?.split(",").map((item) => item.trim()).filter(Boolean) ?? []),
  ].filter((origin): origin is string => Boolean(origin)));
}

const trustedOrigins = new Set(configuredOrigins());
const adminTrustedOrigins = new Set(expandLocalDevOriginAliases(
  [env.ADMIN_APP_URL, env.API_URL].filter((origin): origin is string => Boolean(origin)),
));

function isAdminPath(path: string) {
  return path === "/admin" || path.startsWith("/admin/") || path === "/admin-auth" || path.startsWith("/admin-auth/");
}

function isWebhookPath(path: string) {
  return path === "/payments/webhooks/dodo" || path.startsWith("/payments/webhooks/");
}

function isBearerRequest(authorization: string | undefined) {
  return authorization?.trim().toLowerCase().startsWith("bearer ") === true;
}

function hasSessionCookie(cookieHeader: string | undefined) {
  if (!cookieHeader) return false;

  return cookieHeader
    .split(";")
    .map((cookie) => cookie.trim())
    .some((cookie) => SESSION_COOKIE_NAMES.some((name) => cookie.startsWith(`${name}=`)));
}

function originFromReferer(referer: string | undefined) {
  if (!referer) return null;

  try {
    return new URL(referer).origin;
  } catch {
    return null;
  }
}

export function isTrustedRequestOrigin(headers: Headers, path = "") {
  const allowedOrigins = isAdminPath(path) ? adminTrustedOrigins : trustedOrigins;
  const origin = headers.get("origin");
  if (origin) {
    return allowedOrigins.has(origin);
  }

  const refererOrigin = originFromReferer(headers.get("referer") ?? undefined);
  return Boolean(refererOrigin && allowedOrigins.has(refererOrigin));
}

export const originGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  const method = c.req.method.toUpperCase();

  const creditPurchase = c.req.header("x-credit-cost") !== undefined;
  if ((!UNSAFE_METHODS.has(method) && !creditPurchase) || isWebhookPath(c.req.path)) {
    return next();
  }

  if (isBearerRequest(c.req.header("authorization")) || !hasSessionCookie(c.req.header("cookie"))) {
    return next();
  }

  if (!isTrustedRequestOrigin(c.req.raw.headers, c.req.path)) {
    return c.json(
      {
        success: false,
        error: {
          code: errorCode.forbidden,
          message: "Forbidden origin",
        },
      },
      403,
    );
  }

  return next();
};

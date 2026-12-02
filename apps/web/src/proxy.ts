import { getAuthCookiePrefix } from "@platform/auth-shared";
// Keep proxy fast: only check presence of session cookie
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import createMiddleware from "next-intl/middleware";

import {
  buildContentSecurityPolicy,
  canonicalBrowserUrl,
  createCspNonce,
  loginRedirectUrl,
  matchesRoutePrefix,
} from "@platform/frontend-shared/proxy";
import { getPublicRuntimeConfig } from "@platform/frontend-shared/runtime-config";

import { routing } from "./i18n/routing";
import { getPathLocale } from "./i18n/path-locale";
import { getSessionCookie } from "better-auth/cookies";

const intlMiddleware = createMiddleware(routing);
const AUTHENTICATED_ONLY = ["/dashboard", "/billing", "/settings", "/extensions"];

const isProduction = process.env.NODE_ENV === "production";

export function proxy(request: NextRequest) {
  const runtimeConfig = getPublicRuntimeConfig();
  const canonical = canonicalBrowserUrl(request.url, runtimeConfig.NEXT_PUBLIC_APP_URL, process.env.NODE_ENV, request.headers.get("host"));
  if (canonical) return NextResponse.redirect(canonical, 307);
  const nonce = createCspNonce();
  const policy = buildContentSecurityPolicy({
    nonce,
    apiUrl: runtimeConfig.NEXT_PUBLIC_API_URL,
    isProduction,
    allowBlobImages: true,
  });
  request.headers.set("x-nonce", nonce);
  request.headers.set("content-security-policy", policy);

  const response = routeRequest(request);
  response.headers.set("content-security-policy", policy);
  return response;
}

function routeRequest(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const { activeLocale, pathWithoutLocale } = getPathLocale(pathname);

  // fast cookie-only check (no DB)
  const rawCookie = getSessionCookie(request, { cookiePrefix: getAuthCookiePrefix(getPublicRuntimeConfig().NEXT_PUBLIC_API_URL) });
  const isAuthenticated = !!rawCookie;

  const needsAuth = matchesRoutePrefix(pathWithoutLocale, AUTHENTICATED_ONLY);

  if (needsAuth && !isAuthenticated) {
    return NextResponse.redirect(
      loginRedirectUrl({
        requestUrl: request.url,
        locale: activeLocale,
        callbackUrl: pathname + (search ?? ""),
      }),
    );
  }

  return intlMiddleware(request as unknown as Parameters<typeof intlMiddleware>[0]);
}

export const config = {
  // Next requires a statically analyzable literal here; it cannot be an imported binding.
  matcher: ["/((?!api|health|ready|_next|_vercel|static|.*\\..*).*)"],
};

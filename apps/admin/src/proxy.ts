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
const ADMIN_ONLY = ["/admin", "/dashboard", "/settings", "/billing"];

const isProduction = process.env.NODE_ENV === "production";

export async function proxy(request: NextRequest) {
  const runtimeConfig = getPublicRuntimeConfig();
  const canonical = canonicalBrowserUrl(request.url, runtimeConfig.NEXT_PUBLIC_APP_URL, process.env.NODE_ENV, request.headers.get("host"));
  if (canonical) return NextResponse.redirect(canonical, 307);
  const nonce = createCspNonce();
  const policy = buildContentSecurityPolicy({
    nonce,
    apiUrl: runtimeConfig.NEXT_PUBLIC_API_URL,
    isProduction,
  });
  request.headers.set("x-nonce", nonce);
  request.headers.set("content-security-policy", policy);

  const response = await routeRequest(request);
  response.headers.set("content-security-policy", policy);
  return response;
}

async function routeRequest(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const { activeLocale, pathWithoutLocale } = getPathLocale(pathname);

  // fast cookie-only check (no DB)
  const rawCookie = getSessionCookie(request, { cookiePrefix: getAuthCookiePrefix(getPublicRuntimeConfig().NEXT_PUBLIC_API_URL, "admin") });
  const isAuthenticated = !!rawCookie;

  const isAdminRoute = matchesRoutePrefix(pathWithoutLocale, ADMIN_ONLY);

  if (isAdminRoute && !isAuthenticated) {
    return NextResponse.redirect(
      loginRedirectUrl({
        requestUrl: request.url,
        locale: activeLocale,
        callbackUrl: pathname + (search ?? ""),
      }),
    );
  }

  if (isAdminRoute && isAuthenticated) {
    const adminLoginUrl = loginRedirectUrl({ requestUrl: request.url, locale: activeLocale });

    const headers = new Headers();
    headers.set("cookie", request.headers.get("cookie") || "");

    const apiBaseUrl = process.env.INTERNAL_API_URL || getPublicRuntimeConfig().NEXT_PUBLIC_API_URL;
    if (!apiBaseUrl) {
      console.error("[admin-proxy] No API URL configured for session validation");
      return new NextResponse("Authentication service unavailable", { status: 503 });
    }

    const sessionUrl = `${apiBaseUrl.replace(/\/$/, "")}/admin/status`;
    try {
      const res = await fetch(sessionUrl, { headers, cache: "no-store" });
      if (res.status === 401 || res.status === 403) {
        return NextResponse.redirect(adminLoginUrl);
      }
      if (!res.ok) {
        console.error(`[admin-proxy] Admin status API returned HTTP ${res.status}`);
        return new NextResponse("Authentication service unavailable", { status: 503 });
      }

      const body: unknown = await res.json();
      const status = typeof body === "object" && body !== null && "data" in body ? body.data : null;
      if (typeof status !== "object" || status === null
        || !("totpRequired" in status) || typeof status.totpRequired !== "boolean"
        || !("twoFactorEnabled" in status) || typeof status.twoFactorEnabled !== "boolean") {
        console.error("[admin-proxy] Admin status API returned an invalid response");
        return new NextResponse("Authentication service unavailable", { status: 503 });
      }

      const requiresTotpEnrollment = status.totpRequired && !status.twoFactorEnabled;
      const setupUrl = new URL(`/${activeLocale}/settings?reason=totp-required`, request.url);
      if (requiresTotpEnrollment) {
        if (pathWithoutLocale !== "/settings" || search !== "?reason=totp-required") {
          return NextResponse.redirect(setupUrl, 307);
        }
      } else if (pathWithoutLocale === "/settings" && search === "?reason=totp-required") {
        return NextResponse.redirect(new URL(`/${activeLocale}/settings`, request.url), 307);
      }

      return intlMiddleware(request as unknown as Parameters<typeof intlMiddleware>[0]);
    } catch (error) {
      console.error("[admin-proxy] Admin status API request failed", error);
      return new NextResponse("Authentication service unavailable", { status: 503 });
    }
  }

  return intlMiddleware(request as unknown as Parameters<typeof intlMiddleware>[0]);
}

export const config = {
  // Next requires a statically analyzable literal here; it cannot be an imported binding.
  matcher: ["/((?!api|health|ready|_next|_vercel|static|.*\\..*).*)"],
};

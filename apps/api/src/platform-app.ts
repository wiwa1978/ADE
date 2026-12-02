import { getAuthCookiePrefix } from "@platform/auth-shared";
import { Hono, type MiddlewareHandler } from "hono";
import { requestId } from "hono/request-id";

import type { PlatformApiModule, PlatformRouteContribution } from "@platform/module-contracts";

import { createEntitlementGate, type CompiledEntitlement } from "./composition/endpoint-entitlements";
import type { CapabilityService } from "./modules/billing/capability-service";

import type { PlatformServices } from "./bootstrap";
import { createPlatformModuleRegistry } from "./composition/modules";
import type { AppEnv } from "./context";
import { env } from "./env";
import { useSecureCookies } from "./config/cookies";
import { forbidden } from "./lib/http";
import { corsMiddleware } from "./middleware/cors";
import { errorHandler } from "./middleware/error-handler";
import { originGuard } from "./middleware/origin-guard";
import { createApiKeyOrSessionAuth } from "./middleware/api-key-auth";
import { createRequestGuardrails } from "./middleware/request-guardrails";
import { requestLogger } from "./middleware/request-logger";
import { securityHeaders } from "./middleware/security-headers";
import { isImpersonatedSession } from "./modules/admin/governance";
import { runWithBetterAuthWebhookContext } from "./modules/payments/better-auth-webhook-context";
import { APP_OWNED_API_ROUTES } from "./openapi";
import { createAdminRouter } from "./routes/admin";
import { createAuthRouter } from "./routes/auth";
import { createDocsRouter } from "./routes/docs";
import { createLogsRouter } from "./routes/logs";
import { createMeRouter } from "./routes/me";
import { createCheckoutRouter, createPaymentsRouter } from "./routes/payments";
import { createSystemRouter } from "./routes/system";

const unsafeMethods = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const impersonationAllowedAdminAuthMutations = new Set([
  "/admin-auth/admin/stop-impersonating",
  "/admin-auth/sign-out",
]);

function clearSessionCookieHeader(realm: "public" | "admin") {
  const cookiePrefix = getAuthCookiePrefix(env.API_URL, realm);
  const secure = useSecureCookies();
  const parts = [
    `${secure ? "__Secure-" : ""}${cookiePrefix}.session_token=`,
    "Path=/",
    "HttpOnly",
    "Max-Age=0",
    `SameSite=${env.COOKIE_SAMESITE}`,
  ];

  if (env.COOKIE_DOMAIN) parts.push(`Domain=${env.COOKIE_DOMAIN}`);
  if (secure) parts.push("Secure");

  return parts.join("; ");
}

function mountProductRoute(
  app: Hono<AppEnv>,
  route: PlatformRouteContribution,
  userAuth: MiddlewareHandler<AppEnv>,
  resolveCapabilities: (userId: string) => Promise<readonly string[]>,
  capabilities: CapabilityService,
  entitlements: readonly CompiledEntitlement[],
  rateLimitStore: PlatformServices["rateLimitStore"],
) {
  const routePattern = `${route.mountPath}/*`;
  app.use(routePattern, async (c, next) => {
    c.set("moduleId", route.id);
    return next();
  });
  if (route.access === "user") {
    app.use(routePattern, userAuth);
    app.use(routePattern, async (c, next) => {
      const userId = c.get("authUser")?.id;
      const method = c.req.method === "HEAD" ? "GET" : c.req.method;
      const rule = route.guardrails?.find(rule => rule.method === method && rule.path.test(c.req.path) && rule.rateLimit);
      if (userId && rule?.rateLimit) {
        const limit = await rateLimitStore.consume(`product-user:${route.id}:${method}:${rule.path.source}:${userId}`, rule.rateLimit);
        if (!limit.allowed) {
          c.header("retry-after", String(limit.retryAfterSeconds));
          return c.json({ success: false, error: { code: "RATE_LIMITED", message: "Too many requests" } }, 429);
        }
      }
      return next();
    });
  }
  if (route.requiredCapability) {
    app.use(routePattern, async (c, next) => {
      const userId = c.get("authUser")?.id;
      if (!userId || !(await resolveCapabilities(userId)).includes(route.requiredCapability!)) {
        return forbidden(c, "Capability not granted");
      }
      return next();
    });
  }
  if (entitlements.length > 0) {
    app.use(routePattern, createEntitlementGate(entitlements, resolveCapabilities, capabilities));
  }

  for (const middleware of route.middleware ?? []) {
    app.use(routePattern, middleware as MiddlewareHandler<AppEnv>);
  }
  app.route(route.mountPath, route.router);
}

export function createPlatformApp(services: PlatformServices, modules: readonly PlatformApiModule[] = []) {
  const registry = createPlatformModuleRegistry(modules);
  const platformOpenApiOperations = new Set(APP_OWNED_API_ROUTES.map((route) => `${route.method}:${route.path}`));
  for (const route of registry.openApiRoutes) {
    if (platformOpenApiOperations.has(`${route.method}:${route.path}`)) {
      throw new Error(`Product OpenAPI operation conflicts with platform route: ${route.method.toUpperCase()} ${route.path}`);
    }
  }
  services.productLifecycle.setPrivacyContributions(registry.privacy);
  services.jobRunService.registerDefinitions(registry.jobs);
  const app = new Hono<AppEnv>();
  const adminApplicationUrl = env.ADMIN_APP_URL;
  if (!adminApplicationUrl) throw new Error("ADMIN_APP_URL is required for admin routes");

  const requestGuardrails = createRequestGuardrails({
    rateLimitStore: services.rateLimitStore,
    trustProxy: env.TRUST_PROXY,
    trustedProxyHops: env.TRUSTED_PROXY_HOPS,
    additionalGuardrails: registry.routes.flatMap((route) => route.guardrails ?? []),
  });

  const apiKeyOrSessionAuth = createApiKeyOrSessionAuth({
    db: services.db,
    apiKeysService: services.apiKeysService,
    sessionAuth: services.authModule.requireAuth,
  });

  const blockImpersonatedAdminMutations: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (!unsafeMethods.has(c.req.method) || !isImpersonatedSession(c.get("authSession"))) {
      return next();
    }

    return forbidden(c, "Admin actions are blocked while impersonating another user.");
  };

  const blockImpersonatedAdminAuthSelfService: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (!unsafeMethods.has(c.req.method) || impersonationAllowedAdminAuthMutations.has(c.req.path)) {
      return next();
    }

    const sessionResult = await services.adminAuthModule.auth.api.getSession({
      headers: c.req.raw.headers,
      query: { disableCookieCache: true },
    }).catch(() => null) as { session?: unknown } | null;

    if (isImpersonatedSession(sessionResult?.session)) {
      return forbidden(c, "Account mutations are blocked while impersonating another user.");
    }

    return next();
  };

  app.use("/*", requestId());
  app.use("/*", requestLogger);
  app.use("/*", corsMiddleware);
  app.use("/*", originGuard);
  app.use("/*", requestGuardrails);
  app.use("/*", securityHeaders);
  app.onError(errorHandler);

  app.get("/login", (c) => c.redirect(new URL(`/login${new URL(c.req.url).search}`, env.APP_URL).toString(), 307));
  app.get("/:locale/login", (c) => {
    const locale = c.req.param("locale");
    if (!["en", "nl", "fr"].includes(locale)) return c.notFound();
    return c.redirect(new URL(`/${locale}/login${new URL(c.req.url).search}`, env.APP_URL).toString(), 307);
  });

  app.route("/admin-auth", createAuthRouter(services, services.adminAuthModule));
  app.use("/admin-auth/admin/*", async (c, next) => {
    await next();
    if (c.res.status === 403) {
      c.res.headers.append("Set-Cookie", clearSessionCookieHeader("admin"));
    }
  });
  app.use("/admin-auth/admin/*", services.adminAuthModule.requireAuth);
  app.use("/admin-auth/admin/*", services.adminAuthModule.requireAdminAccess);
  app.use("/admin-auth/admin/*", blockImpersonatedAdminMutations);
  app.use("/auth/admin/*", services.authModule.requireAuth);
  app.use("/auth/admin/*", services.authModule.requireAdminAccess);
  app.use("/auth/admin/*", async (c, next) => {
    await next();
    if (c.res.status === 403) {
      c.res.headers.append("Set-Cookie", clearSessionCookieHeader("public"));
    }
  });
  // The plugin remains available through its server API to our audited admin
  // routes. Its public endpoints bypass reason/confirmation/last-admin checks.
  // The audited stop-impersonating route is deliberately registered above.
  app.use("/auth/admin/*", async (c) => c.notFound());
  app.use("/admin-auth/admin/*", async (c) => c.notFound());
  app.use("/auth/dodopayments/webhooks", async (c, next) => {
    await runWithBetterAuthWebhookContext(c.req.raw.headers, c.get("requestId") ?? null, next);
  });

  // Must precede the /auth catch-all: Hono dispatches in registration order and Better Auth answers every /auth/* path.
  app.route("/auth/mobile", services.authModule.mobileRouter);
  app.route("/auth", services.authModule.router);
  app.use("/admin-auth/*", blockImpersonatedAdminAuthSelfService);
  app.route("/admin-auth", services.adminAuthModule.router);
  app.route("/session", services.authModule.sessionRouter);
  app.route("/", createSystemRouter(services, registry.healthChecks));
  app.route("/", createLogsRouter());
  app.route("/", createPaymentsRouter(services));
  app.route("/me", createMeRouter(services, {
    requireAuth: apiKeyOrSessionAuth,
    resolveCapabilities: registry.resolveCapabilities,
  }));
  app.use("/admin/*", services.adminAuthModule.requireAuth);
  app.use("/admin/*", services.adminAuthModule.requireAdminAccess);
  app.use("/admin/*", blockImpersonatedAdminMutations);
  app.route("/admin/me", createMeRouter(services, {
    requireAuth: false,
    resolveCapabilities: registry.resolveCapabilities,
  }));
  app.route("/admin", createCheckoutRouter(services, {
    requireAuth: false,
    applicationUrl: adminApplicationUrl,
  }));
  app.route("/admin", createAdminRouter(services));

  for (const route of registry.routes) {
    mountProductRoute(
      app,
      route,
      apiKeyOrSessionAuth,
      registry.resolveCapabilities,
      services.capabilityService,
      registry.entitlements.get(route.id) ?? [],
      services.rateLimitStore,
    );
  }

  app.route("/", createDocsRouter(services, registry.openApiRoutes));
  return app;
}

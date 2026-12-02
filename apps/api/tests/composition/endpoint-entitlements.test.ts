import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import type { CapabilityDefinition, PlatformApiModule } from "@platform/module-contracts";

import { compileEntitlement, createEntitlementGate, validateEntitlements } from "../../src/composition/endpoint-entitlements";
import { createPlatformModuleRegistry } from "../../src/composition/modules";
import type { AppEnv } from "../../src/context";
import type { CapabilityService } from "../../src/modules/billing/capability-service";
import { createMeteredRouteHandler } from "../../src/composition/metered-route";
import type { MeteredOperationService } from "../../src/modules/billing/metered-operations";

const paidCapability: CapabilityDefinition = {
  key: "reports.export",
  defaultAccess: "denied",
  consumption: "none",
  grants: { plans: ["Gold"] },
};

const meteredCapability: CapabilityDefinition = {
  key: "route.plan",
  defaultAccess: "denied",
  consumption: "credits",
  creditCost: 3,
};

function sellingModule(
  build: (router: Hono) => void,
  entitlements: NonNullable<PlatformApiModule["routes"]>[number]["entitlements"],
  capabilities: readonly CapabilityDefinition[] = [paidCapability],
): PlatformApiModule {
  const router = new Hono();
  build(router);
  return {
    id: "catalog",
    capabilities,
    routes: [{ id: "catalog-api", mountPath: "/api/v1", access: "user", router, entitlements }],
  };
}

function gatedApp(
  entitlements: Parameters<typeof createEntitlementGate>[0],
  resolveCapabilities: (userId: string) => Promise<readonly string[]>,
  capabilities: Partial<CapabilityService>,
  handler: (c: never) => Response | Promise<Response> = () => Response.json({ success: true }),
) {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("authUser", { id: "user-1" });
    return next();
  });
  app.use("*", createEntitlementGate(entitlements, resolveCapabilities, capabilities as CapabilityService) as never);
  app.get("/api/v1/reports", handler as never);
  app.post("/api/v1/routes/plan", handler as never);
  app.get("/api/v1/dashboard", () => Response.json({ success: true }));
  return app;
}

function compile(module: PlatformApiModule) {
  return createPlatformModuleRegistry([module]).entitlements.get("catalog-api") ?? [];
}

describe("endpoint entitlement declarations", () => {
  it("refuses to start when a selling module serves an endpoint it never priced", () => {
    const module = sellingModule((router) => {
      router.get("/reports", (c) => c.json({}));
      router.get("/dashboard", (c) => c.json({}));
    }, [
      { method: "GET", path: "/api/v1/reports", policy: { capability: "reports.export" } },
    ]);

    expect(() => createPlatformModuleRegistry([module]))
      .toThrow(/serves endpoints with no entitlement declaration: GET \/api\/v1\/dashboard/);
  });

  it("sees endpoints contributed by nested routers", () => {
    const nested = new Hono();
    nested.get("/briefing", (c) => c.json({}));
    const module = sellingModule((router) => {
      router.get("/fitness", (c) => c.json({}));
      router.route("/fitness", nested);
    }, [
      { method: "GET", path: "/api/v1/fitness", policy: { free: "free tier" } },
    ]);

    expect(() => createPlatformModuleRegistry([module]))
      .toThrow(/GET \/api\/v1\/fitness\/briefing/);
  });

  it("accepts a module that prices every endpoint it serves", () => {
    const module = sellingModule((router) => {
      router.get("/reports", (c) => c.json({}));
      router.get("/dashboard", (c) => c.json({}));
    }, [
      { method: "GET", path: "/api/v1/reports", policy: { capability: "reports.export" } },
      { method: "GET", path: "/api/v1/dashboard", policy: { free: "free tier" } },
    ]);

    expect(() => createPlatformModuleRegistry([module])).not.toThrow();
  });

  it("does not burden a module that grants everything by default", () => {
    const router = new Hono();
    router.get("/dashboard", (c) => c.json({}));
    const module: PlatformApiModule = {
      id: "catalog",
      capabilities: [{ key: "catalog.read", defaultAccess: "allowed", consumption: "none" }],
      routes: [{ id: "catalog-api", mountPath: "/api/v1", access: "user", router }],
    };

    expect(() => createPlatformModuleRegistry([module])).not.toThrow();
  });

  it("rejects a declaration for an endpoint the router does not serve", () => {
    const module = sellingModule((router) => {
      router.get("/reports", (c) => c.json({}));
    }, [
      { method: "GET", path: "/api/v1/reports", policy: { capability: "reports.export" } },
      { method: "GET", path: "/api/v1/ghost", policy: { free: "free tier" } },
    ]);

    expect(() => createPlatformModuleRegistry([module]))
      .toThrow(/does not serve: GET \/api\/v1\/ghost/);
  });

  it("rejects a price referencing a capability that does not exist", () => {
    const module = sellingModule((router) => {
      router.get("/reports", (c) => c.json({}));
    }, [
      { method: "GET", path: "/api/v1/reports", policy: { capability: "reports.typo" } },
    ]);

    expect(() => createPlatformModuleRegistry([module])).toThrow(/unknown capability reports\.typo/);
  });

  it("rejects a free endpoint with no stated reason", () => {
    const module = sellingModule((router) => {
      router.get("/reports", (c) => c.json({}));
    }, [
      { method: "GET", path: "/api/v1/reports", policy: { free: "  " } },
    ]);

    expect(() => createPlatformModuleRegistry([module])).toThrow(/free without a reason/);
  });

  it("binds a parameter to one segment so a declaration cannot widen its own scope", () => {
    const router = new Hono();
    router.get("/reports/:id", (c) => c.json({}));
    const [declaration] = validateEntitlements(
      { id: "catalog-api", mountPath: "/api/v1", access: "user", router, entitlements: [
        { method: "GET", path: "/api/v1/reports/:id", policy: { capability: "reports.export" } },
      ] },
      new Map([[paidCapability.key, paidCapability]]),
      true,
    );

    expect(declaration.matches("GET", "/api/v1/reports/42")).toBe(true);
    expect(declaration.matches("GET", "/api/v1/reports/42/nested")).toBe(false);
    expect(declaration.matches("POST", "/api/v1/reports/42")).toBe(false);
  });

  // A free `/routes/:routeId` pattern also matches a paid literal sibling. Hono dispatches the
  // literal handler, so the price applied must be the literal one, not whichever was declared
  // first - otherwise a paid endpoint is served under a free declaration.
  it("prices a literal path from its own declaration, not a parameter sibling", async () => {
    const module = sellingModule((router) => {
      router.get("/routes/:routeId", (c) => c.json({}));
      router.get("/routes/planner", (c) => c.json({}));
    }, [
      { method: "GET", path: "/api/v1/routes/:routeId", policy: { free: "your own routes" } },
      { method: "GET", path: "/api/v1/routes/planner", policy: { capability: "reports.export" } },
    ]);
    const compiled = compile(module);
    const app = gatedApp(compiled, async () => [], {
      resolveAccess: async () => new Map([["reports.export", { status: "denied", reason: "requires_plan" }]]),
    });
    app.get("/api/v1/routes/planner", () => Response.json({ success: true }));
    app.get("/api/v1/routes/:routeId", () => Response.json({ success: true }));

    expect(compiled[0].pattern).toBe("/api/v1/routes/planner");
    await expect(Promise.resolve(app.request("/api/v1/routes/planner")).then((r) => r.status)).resolves.toBe(403);
    await expect(Promise.resolve(app.request("/api/v1/routes/abc123")).then((r) => r.status)).resolves.toBe(200);
  });

  it("refuses to start when two declarations of equal rank claim one endpoint", () => {
    const module = sellingModule((router) => {
      router.get("/routes/:routeId", (c) => c.json({}));
    }, [
      { method: "GET", path: "/api/v1/routes/:routeId", policy: { free: "your own routes" } },
      { method: "GET", path: "/api/v1/routes/:other", policy: { capability: "reports.export" } },
    ]);

    expect(() => createPlatformModuleRegistry([module])).toThrow(/prices endpoints ambiguously/);
  });
});

describe("endpoint entitlement enforcement", () => {
  it("authorizes HEAD before Hono executes the underlying GET handler", async () => {
    const module = sellingModule((router) => {
      router.get("/reports", (c) => c.json({}));
    }, [{ method: "GET", path: "/api/v1/reports", policy: { capability: "reports.export" } }]);
    const handler = vi.fn(() => Response.json({ success: true }));
    const app = gatedApp(compile(module), async () => [], {
      resolveAccess: async () => new Map([["reports.export", { status: "denied", reason: "requires_plan" }]]),
    }, handler);
    expect((await app.request("/api/v1/reports", { method: "HEAD" })).status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
  });

  it("refuses a paid endpoint to a user without the capability and says why", async () => {
    const module = sellingModule((router) => {
      router.get("/reports", (c) => c.json({}));
    }, [{ method: "GET", path: "/api/v1/reports", policy: { capability: "reports.export" } }]);
    const app = gatedApp(compile(module), async () => [], {
      resolveAccess: async () => new Map([["reports.export", { status: "denied", reason: "requires_plan" }]]),
    });

    const response = await app.request("/api/v1/reports");

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "FORBIDDEN", details: { capability: "reports.export", reason: "requires_plan" } },
    });
  });

  it("serves a paid endpoint to a user whose plan grants it", async () => {
    const module = sellingModule((router) => {
      router.get("/reports", (c) => c.json({}));
    }, [{ method: "GET", path: "/api/v1/reports", policy: { capability: "reports.export" } }]);
    const consume = vi.fn();
    const app = gatedApp(compile(module), async () => ["reports.export"], { consume });

    const response = await app.request("/api/v1/reports");

    expect(response.status).toBe(200);
    expect(consume).not.toHaveBeenCalled();
  });

  it("leaves a free endpoint untouched without consulting the capability catalog", async () => {
    const module = sellingModule((router) => {
      router.get("/dashboard", (c) => c.json({}));
    }, [{ method: "GET", path: "/api/v1/dashboard", policy: { free: "free tier" } }]);
    const resolveCapabilities = vi.fn(async () => []);
    const app = gatedApp(compile(module), resolveCapabilities, {});

    const response = await app.request("/api/v1/dashboard");

    expect(response.status).toBe(200);
    expect(resolveCapabilities).not.toHaveBeenCalled();
  });
});

describe("metered endpoint transaction requirement", () => {
  it("binds the transactional adapter to the capability declared by the endpoint", () => {
    const service = { execute: vi.fn(), saved: vi.fn(), replay: vi.fn() } as MeteredOperationService;
    const build = (capability: string) => sellingModule(router => {
      router.post("/routes/plan", createMeteredRouteHandler(service, capability, async () => ({ done: true })));
    }, [{ method: "POST", path: "/api/v1/routes/plan", policy: { capability: "route.plan" } }], [meteredCapability]);
    expect(() => compile(build("some.cheaper.feature"))).toThrow("createMeteredRouteHandler");
    expect(compile(build("route.plan"))[0]?.transactional).toBe(true);
  });
  it("refuses startup for a metered handler without a transactional adapter", () => {
    const module = sellingModule(router => { router.post("/routes/plan", c => c.json({})); }, [
      { method: "POST", path: "/api/v1/routes/plan", policy: { capability: "route.plan" } },
    ], [meteredCapability]);
    expect(() => compile(module)).toThrow("createMeteredRouteHandler");
  });
  it("fails closed before work when a gate is constructed without startup validation", async () => {
    const work = vi.fn(() => Response.json({ success: true }));
    const declaration = compileEntitlement({ method: "POST", path: "/api/v1/routes/plan", policy: { capability: "route.plan" } }, new Map([[meteredCapability.key, meteredCapability]]));
    const app = gatedApp([declaration], async () => ["route.plan"], {}, work);
    expect((await app.request("/api/v1/routes/plan", { method: "POST" })).status).toBe(503);
    expect(work).not.toHaveBeenCalled();
  });
});

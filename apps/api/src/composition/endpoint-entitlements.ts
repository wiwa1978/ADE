import { isMeteredHandler } from "./metered-route";
import type { MiddlewareHandler } from "hono";

import { fail, forbidden } from "@platform/contracts/wire";

import type {
  CapabilityDefinition,
  CapabilityKey,
  EntitlementPolicy,
  ModuleEndpointEntitlement,
  PlatformRouteContribution,
} from "@platform/module-contracts";

import type { AppEnv } from "../context";
import type { CapabilityService } from "../modules/billing/capability-service";

const entitledMethods = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

export type CompiledEntitlement = {
  method: string;
  pattern: string;
  policy: EntitlementPolicy;
  metered: boolean;
  transactional?: boolean;
  creditReadMode?: "snapshot" | "current";
  /** Higher wins when several declarations match; mirrors Hono's route precedence. */
  specificity: number;
  matches(method: string, path: string): boolean;
};

function absolutePath(mountPath: string, routerPath: string) {
  const suffix = routerPath === "/" ? "" : routerPath;
  return `${mountPath}${suffix}`;
}

/**
 * Every endpoint a contribution actually serves, as absolute `METHOD /path` keys.
 *
 * Hono flattens nested routers into `routes`, so sub-routers mounted inside the
 * contribution are visible here too - which is what lets boot validation prove that an
 * entitlement declaration covers the whole surface rather than only its top level.
 * `app.use` registrations appear with method `ALL` and are middleware, not endpoints.
 */
export function registeredEndpoints(route: PlatformRouteContribution) {
  const endpoints = new Map<string, { method: string; path: string }>();
  for (const registered of route.router.routes) {
    const method = registered.method.toUpperCase();
    if (!entitledMethods.has(method)) continue;
    const path = absolutePath(route.mountPath, registered.path);
    endpoints.set(`${method} ${path}`, { method, path });
  }
  return endpoints;
}

/**
 * Translates a Hono path pattern into an anchored matcher. Parameters bind a single
 * segment and wildcards bind the remainder, mirroring Hono's own routing so that a
 * declaration cannot match a broader surface than the route it claims to describe.
 *
 * `specificity` reproduces Hono's literal-beats-parameter dispatch: `/routes/delivery-providers`
 * outranks `/routes/:routeId`, so the price applied is always the one belonging to the handler
 * that actually runs.
 */
export function compileEntitlement(
  entitlement: ModuleEndpointEntitlement,
  capabilities: ReadonlyMap<CapabilityKey, CapabilityDefinition>,
): CompiledEntitlement {
  if (entitlement.creditReadMode && entitlement.method !== "GET") throw new Error("Credit read mode applies only to GET endpoints");
  const source = entitlement.path
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/:[A-Za-z0-9_]+/g, "[^/]+")
    .replace(/\*/g, ".*");
  const expression = new RegExp(`^${source}$`);
  const metered = "capability" in entitlement.policy
    && capabilities.get(entitlement.policy.capability)?.consumption === "credits"
    && (capabilities.get(entitlement.policy.capability)?.creditCost ?? 0) > 0;
  const segments = entitlement.path.split("/").filter(Boolean);
  const literals = segments.filter((segment) => !segment.startsWith(":") && !segment.includes("*"));
  return {
    method: entitlement.method,
    pattern: entitlement.path,
    policy: entitlement.policy,
    metered,
    creditReadMode: entitlement.creditReadMode,
    specificity: literals.length * 2 + (entitlement.path.includes("*") ? 0 : 1),
    matches(method: string, path: string) {
      // Hono dispatches HEAD to GET handlers. It must use the same access policy.
      return (method === "HEAD" ? "GET" : method) === entitlement.method && expression.test(path);
    },
  };
}

/**
 * Fails startup unless a selling product has priced every endpoint it serves.
 *
 * The requirement switches on automatically the moment a module declares a capability the
 * user does not get by default: from then on, adding an endpoint without deciding whether
 * it is free or paid is a boot failure rather than a silent giveaway.
 */
export function validateEntitlements(
  route: PlatformRouteContribution,
  capabilities: ReadonlyMap<CapabilityKey, CapabilityDefinition>,
  sellsCapabilities: boolean,
) {
  const declarations = route.entitlements ?? [];
  const endpoints = registeredEndpoints(route);

  for (const declaration of declarations) {
    if ("capability" in declaration.policy && !capabilities.has(declaration.policy.capability)) {
      throw new Error(
        `Module route ${route.id} prices ${declaration.method} ${declaration.path} with unknown capability ${declaration.policy.capability}`,
      );
    }
    if ("free" in declaration.policy && declaration.policy.free.trim().length === 0) {
      throw new Error(
        `Module route ${route.id} declares ${declaration.method} ${declaration.path} free without a reason`,
      );
    }
  }

  const compiled = declarations.map((declaration) => compileEntitlement(declaration, capabilities));
  for (const declaration of compiled.filter((entry) => entry.metered)) {
    const handlers = route.router.routes.filter((entry) => declaration.matches(entry.method, absolutePath(route.mountPath, entry.path)));
    if (!handlers.length || !handlers.every((entry) => "capability" in declaration.policy && isMeteredHandler(entry.handler, declaration.policy.capability))) {
      throw new Error(`Metered endpoint ${declaration.pattern} must use createMeteredRouteHandler`);
    }
    declaration.transactional = true;
  }


  const orphans = compiled.filter((declaration) => (
    ![...endpoints.values()].some((endpoint) => declaration.matches(endpoint.method, endpoint.path))
  ));
  if (orphans.length > 0) {
    throw new Error(
      `Module route ${route.id} declares entitlements for endpoints it does not serve: ${orphans.map((declaration) => `${declaration.method} ${declaration.pattern}`).join(", ")}`,
    );
  }

  if (sellsCapabilities) {
    const unpriced = [...endpoints.values()].filter((endpoint) => (
      !compiled.some((declaration) => declaration.matches(endpoint.method, endpoint.path))
    ));
    if (unpriced.length > 0) {
      throw new Error(
        `Module route ${route.id} serves endpoints with no entitlement declaration: ${unpriced.map((endpoint) => `${endpoint.method} ${endpoint.path}`).join(", ")}. Declare each as { free: "<reason>" } or { capability: "<key>" }.`,
      );
    }
  }

  // A parameter pattern overlaps its literal siblings, exactly as it does in the router. Two
  // declarations of *equal* rank matching one endpoint is the real hazard: the applied price
  // would depend on declaration order, so that is a startup failure.
  const ambiguous = [...endpoints.values()]
    .map((endpoint) => {
      const claims = compiled.filter((declaration) => declaration.matches(endpoint.method, endpoint.path));
      const best = Math.max(...claims.map((claim) => claim.specificity));
      return { endpoint, tied: claims.filter((claim) => claim.specificity === best) };
    })
    .filter((entry) => entry.tied.length > 1);
  if (ambiguous.length > 0) {
    throw new Error(
      `Module route ${route.id} prices endpoints ambiguously: ${ambiguous.map((entry) => `${entry.endpoint.method} ${entry.endpoint.path} matched equally by ${entry.tied.map((claim) => claim.pattern).join(" and ")}`).join("; ")}`,
    );
  }

  // Ordered once here so the request path can stop at its first match and still get the price
  // belonging to the handler Hono will dispatch to.
  return [...compiled].sort((left, right) => right.specificity - left.specificity);
}

/** Authorizes fixed grants; metered handlers own admission, debit, work and replay atomically. */
export function createEntitlementGate(
  entitlements: readonly CompiledEntitlement[],
  resolveCapabilities: (userId: string) => Promise<readonly string[]>,
  capabilities: CapabilityService,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const path = new URL(c.req.url).pathname;
    const declaration = entitlements.find((entitlement) => entitlement.matches(c.req.method, path));
    if (!declaration || "free" in declaration.policy) return next();
    if (capabilities.bypassBillingRestrictions) return next();

    const capabilityKey = declaration.policy.capability;
    const userId = c.get("authUser")?.id;
    if (!userId) {
      return forbidden(c, "Capability not granted");
    }

    if (declaration.metered) {
      if (!declaration.transactional) return fail(c, "Metered endpoint has no transactional executor", 503);
      return next(); // The executor checks replay before balance, then charges inside the work transaction.
    }

    if (!(await resolveCapabilities(userId)).includes(capabilityKey)) {
      // Only the refusal path pays for the richer lookup, so it can say why.
      const access = (await capabilities.resolveAccess(userId)).get(capabilityKey);
      return forbidden(c, "Capability not granted", {
        details: {
          capability: capabilityKey,
          reason: access?.status === "denied" ? access.reason : "requires_purchase",
        },
      });
    }

    return next();
  };
}

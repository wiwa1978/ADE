import type { Hono, MiddlewareHandler } from "hono";

export type JobSchedule = {
  type: "cron";
  expression: string;
  timezone: string;
};
export type JobTrigger = JobSchedule | { type: "event"; eventName: string } | { type: "manual" };
export type PlatformJobDefinition = {
  key: string;
  name: string;
  description: string;
  triggers: readonly JobTrigger[];
  maxAttempts: number;
  expireInSeconds: number;
  heartbeatSeconds: number;
  handler: (payload: Record<string, unknown>, context: { runId: string; signal: AbortSignal }) => Promise<unknown>;
};

export type ModuleAccessPolicy = "public" | "user" | "admin" | "service";

export type ModuleRateLimitRule = {
  windowMs: number;
  max: number;
};

export type ModuleRouteGuardrail = {
  /**
   * `GET` is admissible because a read can still be expensive: a public callback that consumes
   * OAuth state writes to the database on every request, and only `rateLimit` bounds that.
   * `maxBodyBytes` is ignored for `GET`/`HEAD` by the guardrail middleware.
   */
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: RegExp;
  maxBodyBytes?: number;
  rateLimit?: ModuleRateLimitRule;
};

/**
 * What a single endpoint costs. `free` carries a mandatory justification so that
 * "this is not paid for" is an explicit, reviewable decision rather than an omission.
 */
export type EntitlementPolicy =
  | { readonly free: string }
  | { readonly capability: CapabilityKey };

/**
 * Absolute (already mounted) endpoint pattern, matching the `guardrails` convention.
 * Boot validation cross-references these against the router's registered routes, so a
 * missing entry fails startup instead of silently serving a paid feature for free.
 */
export type ModuleEndpointEntitlement = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  policy: EntitlementPolicy;
  /** Only for side-effect-free reads of owned, mutable resources. After a paid
   * read, reopening returns current state without another debit. Computed
   * reports keep the default immutable snapshot/explicit-refresh behavior. */
  creditReadMode?: "snapshot" | "current";
};

/**
 * Single answer shape for all three billing models, so a call site never has to know
 * whether a capability is funded by a subscription, a one-off purchase, or credits.
 */
export type CapabilityAccess =
  | { status: "granted"; via: "free" | "plan" | "entitlement" | "full_product_access" }
  | { status: "consumable"; via: "credits"; cost: number; balance: number }
  | { status: "denied"; reason: "requires_plan" | "requires_purchase" | "insufficient_credits" };

/** `"GET /api/v1/fitness"` - the absolute, mounted path exactly as the router registers it. */
export type FeatureEndpoint = `${"GET" | "POST" | "PUT" | "PATCH" | "DELETE"} /${string}`;

/**
 * How a feature is paid for. Set `free`, or set at least one of `plans` / `products` /
 * `credits`; combining `plans` with `credits` means "included in these plans, metered for
 * everyone else". Boot validation rejects any other combination.
 */
export type FeatureAccess = {
  /** Explicitly unavailable, including features not included in any configured offer. */
  deny?: string;
  /** Why this feature is not sold. Cannot be combined with a paid field. */
  free?: string;
  /** Subscription plans that include it. */
  plans?: readonly string[];
  /** One-off products that unlock it. */
  products?: readonly string[];
  /** Credits charged per successful call when no plan or product covers the user. */
  credits?: number;
};

/**
 * One sellable unit of product behaviour and the endpoints it covers. This is the single
 * place a product decides what it sells: capability definitions and per-endpoint entitlements
 * are both derived from it, so pricing cannot drift between the two.
 */
export type FeatureDefinition = {
  key: CapabilityKey;
  /** Human label, for pricing pages and admin surfaces. */
  name: string;
  access: FeatureAccess;
  /** May be empty for a feature enforced inside a response rather than at a route. */
  endpoints: readonly FeatureEndpoint[];
};

export type PlatformRouteContribution = {
  id: string;
  mountPath: `/${string}`;
  access: ModuleAccessPolicy;
  requiredCapability?: CapabilityKey;
  /** Mounted modules may carry their own typed context/schema; the host only dispatches them. */
  router: Hono<any>;
  middleware?: readonly MiddlewareHandler[];
  guardrails?: readonly ModuleRouteGuardrail[];
  entitlements?: readonly ModuleEndpointEntitlement[];
};

export type PlatformOpenApiOperation = {
  method: "get" | "post" | "patch" | "put" | "delete";
  path: `/${string}`;
  operation: Record<string, unknown>;
};

export type CapabilityKey = string;

export type CapabilityDefinition = {
  key: CapabilityKey;
  defaultAccess: "allowed" | "denied";
  grants?: {
    plans?: readonly string[];
    transactionProducts?: readonly string[];
  };
  consumption?: "none" | "credits" | "entitlement";
  creditCost?: number;
};

export type PrivacyContribution = {
  exportUserData(userId: string): Promise<unknown>;
  deleteUserData?(userId: string): Promise<void>;
};

export type ModuleHealthResult = {
  status: "ready" | "degraded" | "not_ready";
  detail?: string;
};

export type ModuleHealthCheck = {
  id: string;
  required: boolean;
  check(): Promise<ModuleHealthResult>;
};

export type ModuleDatabaseContribution = {
  migrationNamespace: string;
  tablePrefixes: readonly `${string}_`[];
  schema?: Readonly<Record<string, unknown>>;
};

export type PlatformApiModule = {
  id: string;
  routes?: readonly PlatformRouteContribution[];
  openApiRoutes?: readonly PlatformOpenApiOperation[];
  jobs?: readonly PlatformJobDefinition[];
  privacy?: PrivacyContribution;
  capabilities?: readonly CapabilityDefinition[];
  resolveCapabilities?(userId: string): Promise<readonly CapabilityKey[]>;
  healthChecks?: readonly ModuleHealthCheck[];
  database?: ModuleDatabaseContribution;
};

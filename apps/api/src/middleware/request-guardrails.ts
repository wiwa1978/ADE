import type { MiddlewareHandler } from "hono";

import { errorCode, fail } from "@platform/contracts/wire";
import type { ModuleRouteGuardrail } from "@platform/module-contracts";

import type { AppEnv } from "../context";
import { env } from "../env";

export type RateLimitRule = {
  windowMs: number;
  max: number;
};

type RouteGuardrail = {
  method: string;
  pattern: RegExp;
  maxBodyBytes?: number;
  rateLimit?: RateLimitRule;
  /**
   * A second bucket keyed by the credential in the body rather than by the caller's address.
   * The per-address bucket alone leaves the two cheap attacks open: one password sprayed across
   * thousands of accounts, and one account attacked from thousands of addresses, neither of which
   * ever fills a single address bucket.
   */
  accountRateLimit?: RateLimitRule;
};

export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
};

export type RateLimitStore = {
  consume: (key: string, rule: RateLimitRule) => Promise<RateLimitResult>;
};

type RequestGuardrailsOptions = {
  rateLimitStore: RateLimitStore;
  trustProxy: boolean;
  trustedProxyHops?: number;
  trustCloudflareConnectingIp?: boolean;
  additionalGuardrails?: readonly ModuleRouteGuardrail[];
};

const KIB = 1024;
const DEFAULT_JSON_BODY_BYTES = 64 * KIB;
const DEFAULT_WEBHOOK_BODY_BYTES = 256 * KIB;
const JSON_BODY_METHODS = new Set(["POST", "PUT", "PATCH"]);
const webhookBodyRoutes = [
  /^\/payments\/webhooks\/[^/]+$/,
  /^\/auth\/dodopayments\/webhooks$/,
];
const jsonBodyRoutes = [
  /^\/auth\/sign-in\/email$/,
  /^\/auth\/mobile\/token$/,
  /^\/auth\/mobile\/refresh$/,
  /^\/auth\/mobile\/revoke$/,
  /^\/payments\/checkout$/,
  /^\/me\/capabilities\/[^/]+\/consume$/,
  /^\/me\/credits\/invoice$/,
  /^\/me\/subscription\/invoice$/,
  /^\/me\/vouchers\/redeem$/,
  /^\/me\/notifications\/[^/]+\/read$/,
  /^\/logs\/client$/,
  /^\/admin\/verify-admin-secret$/,
  /^\/admin\/users\/set-role$/,
  /^\/admin\/users\/[^/]+\/product-access$/,
  /^\/admin\/users\/unban$/,
  /^\/admin\/users\/ban$/,
  /^\/admin\/users\/impersonate$/,
  /^\/admin\/users\/revoke-sessions$/,
  /^\/admin\/users\/set-password$/,
  /^\/admin\/application-settings\/setting$/,
  /^\/admin\/emails\/layout$/,
  /^\/admin\/emails\/templates\/[^/]+(?:\/(?:preview|test))?$/,
  /^\/admin\/billing\/credit-refunds$/,
  /^\/admin\/billing\/transaction-refunds$/,
  /^\/admin\/billing\/subscription-refunds$/,
  /^\/admin\/billing\/reconcile$/,
  /^\/admin\/billing\/reconciliation\/[^/]+\/(?:acknowledge|reopen)$/,
  /^\/admin\/discounts(?:\/.*)?$/,
  /^\/admin\/vouchers(?:\/.*)?$/,
  /^\/admin\/operations\/background-events\/[^/]+\/redrive$/,
  /^\/admin\/operations\/jobs\/[^/]+\/run$/,
  /^\/admin\/operations\/job-runs\/[^/]+\/(?:redrive|cancel)$/,
  /^\/admin\/notifications\/send-all$/,
  /^\/admin\/notifications\/send-users$/,
  /^\/auth\/admin\/stop-impersonating$/,
  ...webhookBodyRoutes,
];

/**
 * `CREDENTIAL_ATTEMPT_LIMIT` is a limit, not a lockout: it is generous enough that a person who
 * has genuinely forgotten a password is not stopped, and tight enough that an attacker gets ten
 * guesses per quarter hour at any one account no matter how many addresses they spread over.
 */
const CREDENTIAL_ATTEMPT_LIMIT: RateLimitRule = { windowMs: 15 * 60_000, max: 10 };

const routeGuardrails: RouteGuardrail[] = [
  { method: "POST", pattern: /^\/auth\/sign-in\/email$/, maxBodyBytes: 8 * KIB, rateLimit: { windowMs: 60_000, max: 20 }, accountRateLimit: CREDENTIAL_ATTEMPT_LIMIT },
  { method: "POST", pattern: /^\/auth\/mobile\/token$/, maxBodyBytes: 8 * KIB, rateLimit: { windowMs: 60_000, max: 20 }, accountRateLimit: CREDENTIAL_ATTEMPT_LIMIT },
  { method: "POST", pattern: /^\/auth\/mobile\/refresh$/, maxBodyBytes: 4 * KIB, rateLimit: { windowMs: 60_000, max: 60 } },
  { method: "POST", pattern: /^\/auth\/mobile\/revoke$/, maxBodyBytes: 4 * KIB, rateLimit: { windowMs: 60_000, max: 60 } },
  { method: "POST", pattern: /^\/payments\/checkout$/, maxBodyBytes: 8 * KIB, rateLimit: { windowMs: 60_000, max: 30 } },
  { method: "POST", pattern: /^\/payments\/webhooks\/[^/]+$/, maxBodyBytes: DEFAULT_WEBHOOK_BODY_BYTES },
  { method: "POST", pattern: /^\/auth\/dodopayments\/webhooks$/, maxBodyBytes: DEFAULT_WEBHOOK_BODY_BYTES },
  { method: "POST", pattern: /^\/me\/capabilities\/[^/]+\/consume$/, maxBodyBytes: 4 * KIB, rateLimit: { windowMs: 60_000, max: 20 } },
  { method: "POST", pattern: /^\/me\/vouchers\/redeem$/, maxBodyBytes: 4 * KIB, rateLimit: { windowMs: 60_000, max: 20 } },
  { method: "POST", pattern: /^\/logs\/client$/, maxBodyBytes: 4 * KIB, rateLimit: { windowMs: 60_000, max: 30 } },
  { method: "POST", pattern: /^\/admin\/verify-admin-secret$/, maxBodyBytes: 2 * KIB, rateLimit: { windowMs: 60_000, max: 5 } },
  { method: "PUT", pattern: /^\/admin\/application-settings\/setting$/, maxBodyBytes: 4 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "DELETE", pattern: /^\/admin\/application-settings\/setting$/, maxBodyBytes: 4 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "PUT", pattern: /^\/admin\/emails\/layout$/, maxBodyBytes: 32 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "PUT", pattern: /^\/admin\/emails\/templates\/[^/]+$/, maxBodyBytes: 32 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "POST", pattern: /^\/admin\/emails\/templates\/[^/]+\/test$/, maxBodyBytes: 4 * KIB, rateLimit: { windowMs: 60_000, max: 5 } },
  { method: "PUT", pattern: /^\/admin\/users\/[^/]+\/product-access$/, maxBodyBytes: 2 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "POST", pattern: /^\/admin\/users\/set-role$/, maxBodyBytes: 4 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "POST", pattern: /^\/admin\/users\/unban$/, maxBodyBytes: 4 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "POST", pattern: /^\/admin\/users\/ban$/, maxBodyBytes: 4 * KIB, rateLimit: { windowMs: 60_000, max: 5 } },
  { method: "POST", pattern: /^\/admin\/users\/revoke-sessions$/, maxBodyBytes: 4 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "POST", pattern: /^\/admin\/users\/set-password$/, maxBodyBytes: 4 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "POST", pattern: /^\/admin\/users\/impersonate$/, maxBodyBytes: 4 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "POST", pattern: /^\/admin\/billing\/credit-refunds$/, maxBodyBytes: 8 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "POST", pattern: /^\/admin\/billing\/transaction-refunds$/, maxBodyBytes: 8 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "POST", pattern: /^\/admin\/billing\/reconciliation\/[^/]+\/(?:acknowledge|reopen)$/, maxBodyBytes: 4 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "POST", pattern: /^\/admin\/discounts$/, maxBodyBytes: 8 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "PATCH", pattern: /^\/admin\/discounts\/[^/]+$/, maxBodyBytes: 8 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "DELETE", pattern: /^\/admin\/discounts\/[^/]+$/, maxBodyBytes: 4 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "POST", pattern: /^\/admin\/vouchers$/, maxBodyBytes: 16 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "PATCH", pattern: /^\/admin\/vouchers\/[^/]+$/, maxBodyBytes: 16 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "POST", pattern: /^\/admin\/operations\/background-events\/[^/]+\/redrive$/, maxBodyBytes: 2 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "POST", pattern: /^\/admin\/operations\/jobs\/[^/]+\/run$/, maxBodyBytes: 16 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "POST", pattern: /^\/admin\/operations\/job-runs\/[^/]+\/(?:redrive|cancel)$/, maxBodyBytes: 2 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "POST", pattern: /^\/admin\/billing\/subscription-refunds$/, maxBodyBytes: 8 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "POST", pattern: /^\/me\/credits\/invoice$/, maxBodyBytes: 8 * KIB, rateLimit: { windowMs: 60_000, max: 30 } },
  { method: "POST", pattern: /^\/me\/subscription\/invoice$/, maxBodyBytes: 8 * KIB, rateLimit: { windowMs: 60_000, max: 30 } },
  { method: "POST", pattern: /^\/me\/transaction-basket\/checkout$/, maxBodyBytes: 8 * KIB, rateLimit: { windowMs: 60_000, max: 30 } },
  { method: "POST", pattern: /^\/me\/customer-portal$/, maxBodyBytes: 4 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "POST", pattern: /^\/me\/data-exports$/, maxBodyBytes: 2 * KIB, rateLimit: { windowMs: 60_000, max: 5 } },
  { method: "POST", pattern: /^\/me\/api-keys$/, maxBodyBytes: 4 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
  { method: "GET", pattern: /^\/billing\/reconcile$/, rateLimit: { windowMs: 60_000, max: 5 } },
  { method: "POST", pattern: /^\/admin\/billing\/reconcile$/, maxBodyBytes: 2 * KIB, rateLimit: { windowMs: 60_000, max: 5 } },
  { method: "POST", pattern: /^\/admin\/notifications\/send-all$/, maxBodyBytes: 8 * KIB, rateLimit: { windowMs: 60_000, max: 5 } },
  { method: "POST", pattern: /^\/admin\/notifications\/send-users$/, maxBodyBytes: 16 * KIB, rateLimit: { windowMs: 60_000, max: 10 } },
];

const buckets = new Map<string, { count: number; resetAt: number }>();

export function resolveClientIdentity(
  headers: Headers,
  trustProxy: boolean,
  trustedProxyHops = 1,
  trustCloudflareConnectingIp = false,
) {
  if (!trustProxy) return "direct-client";

  if (trustCloudflareConnectingIp) {
    const cloudflareIp = headers.get("cf-connecting-ip")?.trim();
    if (cloudflareIp) return cloudflareIp;
  }

  const forwardedChain = headers.get("x-forwarded-for")
    ?.split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (forwardedChain?.length) {
    return forwardedChain[Math.max(0, forwardedChain.length - trustedProxyHops)] ?? "unknown";
  }

  return "unknown";
}

function findGuardrail(method: string, path: string, additionalGuardrails: readonly ModuleRouteGuardrail[]) {
  return [...additionalGuardrails, ...routeGuardrails]
    .find((guardrail) => guardrail.method === method
      && ("path" in guardrail ? guardrail.path : guardrail.pattern).test(path));
}

function guardrailPath(path: string) {
  if (path === "/admin-auth" || path.startsWith("/admin-auth/")) return path.replace("/admin-auth", "/auth");
  if (path === "/admin/me" || path.startsWith("/admin/me/")) return path.replace("/admin/me", "/me");
  if (path === "/admin/payments" || path.startsWith("/admin/payments/")) return path.replace("/admin/payments", "/payments");
  return path;
}

function expectsJsonBody(method: string, path: string) {
  return JSON_BODY_METHODS.has(method) && jsonBodyRoutes.some((pattern) => pattern.test(path));
}

function isWebhookPath(path: string) {
  return webhookBodyRoutes.some((pattern) => pattern.test(path));
}


function tooLarge(c: Parameters<MiddlewareHandler<AppEnv>>[0]) {
  return fail(c, "Payload too large", 413, { errorCode: errorCode.payloadTooLarge });
}

function rateLimited(c: Parameters<MiddlewareHandler<AppEnv>>[0], retryAfterSeconds: number) {
  c.header("retry-after", String(retryAfterSeconds));
  return fail(c, "Too many requests", 429, { errorCode: errorCode.rateLimited });
}

/**
 * Returns `true` when the body exceeds the limit, `false` when there is no body, and otherwise
 * the buffered bytes together with a request that can still be read downstream.
 */
async function checkBodyLimit(request: Request, maxBodyBytes: number) {
  if (!request.body) {
    return false;
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytesRead = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      bytesRead += value.byteLength;
      if (bytesRead > maxBodyBytes) {
        return true;
      }

      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(bytesRead) as Uint8Array<ArrayBuffer>;
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return {
    body,
    request: new Request(request, { body, duplex: "half" } as RequestInit & { duplex: "half" }),
  };
}

const credentialFields = ["email", "username"] as const;

/**
 * The account an attempt is aimed at, normalized so that casing and padding cannot split one
 * account across several buckets. Anything unparseable simply has no account scope; the
 * per-address bucket still applies, and the route's own validation rejects it moments later.
 */
function accountIdentifier(body: Uint8Array | undefined) {
  if (!body) return null;

  try {
    const payload: unknown = JSON.parse(new TextDecoder().decode(body));
    if (!payload || typeof payload !== "object") return null;

    for (const field of credentialFields) {
      const value = (payload as Record<string, unknown>)[field];
      if (typeof value === "string" && value.trim()) return value.trim().toLowerCase();
    }
  } catch {
    // A body that is not JSON carries no account to scope by.
  }

  return null;
}

export function createRequestGuardrails(options: RequestGuardrailsOptions): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const method = c.req.method.toUpperCase();
    const contentType = c.req.header("content-type") ?? "";
    const lookupPath = guardrailPath(c.req.path);
    const guardrail = findGuardrail(method, lookupPath, options.additionalGuardrails ?? []);
    // Only platform routes carry credentials, so `accountRateLimit` stays off the module contract
    // rather than becoming a knob no product module has a use for.
    const accountRateLimit = guardrail && "accountRateLimit" in guardrail ? guardrail.accountRateLimit : undefined;
    const maxBodyBytes = guardrail?.maxBodyBytes ?? (JSON_BODY_METHODS.has(method) ? DEFAULT_JSON_BODY_BYTES : undefined);

    if (expectsJsonBody(method, lookupPath)) {
      const hasJsonBody = contentType.includes("application/json");

      if (!isWebhookPath(lookupPath) && !hasJsonBody) {
        return fail(c, "Unsupported content type", 415, { errorCode: errorCode.badRequest });
      }
    }

    let bufferedBody: Uint8Array | undefined;

    if (maxBodyBytes !== undefined && method !== "GET" && method !== "HEAD") {
      const contentLengthHeader = c.req.header("content-length");
      const declaredLength = contentLengthHeader && Number.isFinite(Number(contentLengthHeader))
        ? Number(contentLengthHeader)
        : undefined;

      if (declaredLength !== undefined && declaredLength > maxBodyBytes) {
        return tooLarge(c);
      }

      // A declared length settles the size question on its own, but an account-scoped limit needs
      // the bytes themselves, so those routes buffer regardless.
      if (c.req.raw.body && (declaredLength === undefined || accountRateLimit)) {
        const checked = await checkBodyLimit(c.req.raw, maxBodyBytes);
        if (checked === true) {
          return tooLarge(c);
        }

        if (checked) {
          c.req.raw = checked.request;
          bufferedBody = checked.body;
        }
      }
    }

    if (guardrail?.rateLimit) {
      const identity = resolveClientIdentity(
        c.req.raw.headers,
        options.trustProxy,
        options.trustedProxyHops,
        options.trustCloudflareConnectingIp,
      );
      const key = `${method}:${c.req.path}:${identity}`;
      const rateLimit = await options.rateLimitStore.consume(key, guardrail.rateLimit);
      c.header("x-ratelimit-remaining", String(rateLimit.remaining));

      if (!rateLimit.allowed) {
        return rateLimited(c, rateLimit.retryAfterSeconds);
      }
    }

    if (accountRateLimit) {
      const account = accountIdentifier(bufferedBody);

      if (account) {
        // Deliberately after the address bucket and never logged: this key is a credential, and
        // the Postgres store hashes it before it reaches a column.
        const accountLimit = await options.rateLimitStore.consume(
          `${method}:${c.req.path}:account:${account}`,
          accountRateLimit,
        );

        if (!accountLimit.allowed) {
          return rateLimited(c, accountLimit.retryAfterSeconds);
        }
      }
    }

    await next();
  };
}

const memoryRateLimitStore: RateLimitStore = {
  async consume(key, rule) {
    const now = Date.now();
    const bucket = buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + rule.windowMs });
      return { allowed: true, remaining: rule.max - 1, retryAfterSeconds: Math.ceil(rule.windowMs / 1000) };
    }

    bucket.count += 1;
    return {
      allowed: bucket.count <= rule.max,
      remaining: Math.max(0, rule.max - bucket.count),
      retryAfterSeconds: Math.ceil((bucket.resetAt - now) / 1000),
    };
  },
};

export const requestGuardrails = createRequestGuardrails({
  rateLimitStore: memoryRateLimitStore,
  trustProxy: env.TRUST_PROXY,
  trustedProxyHops: env.TRUSTED_PROXY_HOPS,
});

export function clearRequestGuardrailStateForTests() {
  buckets.clear();
}

import { productCatalog, productDefinition } from "../../src/composition/product-definition";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RateLimitStore } from "../../src/middleware/request-guardrails";

vi.mock("../../src/env", () => ({
  env: {
    TRUST_PROXY: false,
  },
}));

const { clearRequestGuardrailStateForTests, createRequestGuardrails, requestGuardrails, resolveClientIdentity } = await import("../../src/middleware/request-guardrails");

function buildApp() {
  const app = new Hono();
  app.use("/*", requestGuardrails);
  app.patch("/admin/discounts/discount-1", async (c) => c.json({ success: true, data: await c.req.json() }));
  app.post("/admin/verify-admin-secret", (c) => c.json({ success: true, data: { ok: true } }));
  app.post("/auth/dodopayments/webhooks", (c) => c.json({ success: true }));
  app.post("/auth/sign-in/email", (c) => c.json({ success: true }));
  app.post("/admin-auth/sign-in/email", (c) => c.json({ success: true }));
  app.post("/admin-auth/admin/stop-impersonating", (c) => c.json({ success: true }));
  app.post("/admin/payments/checkout", (c) => c.json({ success: true }));
  app.post("/admin/me/vouchers/redeem", (c) => c.json({ success: true }));
  app.post("/admin/me/notifications/notification-1/read", (c) => c.json({ success: true }));
  return app;
}

describe("requestGuardrails", () => {
  beforeEach(() => {
    clearRequestGuardrailStateForTests();
  });

  it("applies JSON body size limits to PATCH routes", async () => {
    const res = await buildApp().request("/admin/discounts/discount-1", {
      method: "PATCH",
      headers: { "content-type": "application/json", "content-length": String(70 * 1024) },
      body: JSON.stringify({ code: "X" }),
    });

    expect(res.status).toBe(413);
    await expect(res.json()).resolves.toMatchObject({
      success: false,
      error: { code: "PAYLOAD_TOO_LARGE" },
    });
  });

  it("returns the nested error envelope for unsupported content type", async () => {
    const res = await buildApp().request("/admin/verify-admin-secret", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "secret=test",
    });

    expect(res.status).toBe(415);
    await expect(res.json()).resolves.toEqual({
      success: false,
      error: { code: "BAD_REQUEST", message: "Unsupported content type" },
    });
  });

  it("limits Better Auth webhook bodies without requiring content type", async () => {
    const res = await buildApp().request("/auth/dodopayments/webhooks", {
      method: "POST",
      body: new Uint8Array(256 * 1024 + 1),
    });

    expect(res.status).toBe(413);
    await expect(res.json()).resolves.toMatchObject({
      success: false,
      error: { code: "PAYLOAD_TOO_LARGE" },
    });
  });

  it("rate limits admin sign-in after 20 requests", async () => {
    const app = buildApp();

    // Distinct accounts, so it is the per-address bucket being measured here and not the
    // per-account one, which is tighter and would otherwise bite first.
    for (let attempt = 1; attempt <= 20; attempt += 1) {
      const res = await app.request("/admin-auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: `admin${attempt}@example.com`, password: "password" }),
      });
      expect(res.status).toBe(200);
    }

    const res = await app.request("/admin-auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "admin21@example.com", password: "password" }),
    });
    expect(res.status).toBe(429);
  });

  // Password spraying and credential stuffing both stay under a per-address limit by spreading
  // out. What has to be bounded is guesses against one account, wherever they come from.
  it("bounds guesses against one account regardless of the address they come from", async () => {
    const store = createCountingRateLimitStore();
    const app = buildProxiedApp(store);
    const statuses: number[] = [];

    for (let attempt = 1; attempt <= 11; attempt += 1) {
      const res = await app.request("/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": `198.51.100.${attempt}`,
        },
        body: JSON.stringify({ email: "Victim@Example.com ", password: `guess-${attempt}` }),
      });
      statuses.push(res.status);
    }

    expect(statuses.slice(0, 10)).toEqual(Array.from({ length: 10 }, () => 200));
    expect(statuses[10]).toBe(429);
    expect(store.counts.get("POST:/auth/sign-in/email:account:victim@example.com")).toBe(11);
  });

  it("keeps one account's attempts out of another account's bucket", async () => {
    const store = createCountingRateLimitStore();
    const app = buildProxiedApp(store);

    for (const email of ["one@example.com", "two@example.com"]) {
      const res = await app.request("/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.20" },
        body: JSON.stringify({ email, password: "password" }),
      });
      expect(res.status).toBe(200);
    }

    expect(store.counts.get("POST:/auth/sign-in/email:account:one@example.com")).toBe(1);
    expect(store.counts.get("POST:/auth/sign-in/email:account:two@example.com")).toBe(1);
  });

  it("preserves required JSON handling for public sign-in without a body", async () => {
    const res = await buildApp().request("/auth/sign-in/email", { method: "POST" });

    expect(res.status).toBe(415);
  });

  it("applies the public checkout body limit to admin checkout", async () => {
    const res = await buildApp().request("/admin/payments/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": String(9 * 1024) },
      body: "{}",
    });

    expect(res.status).toBe(413);
  });

  it("applies the public voucher rate limit to admin voucher redemption", async () => {
    const app = buildApp();
    const init = { method: "POST", headers: { "content-type": "application/json" }, body: "{}" };

    for (let attempt = 1; attempt <= 20; attempt += 1) {
      expect((await app.request("/admin/me/vouchers/redeem", init)).status).toBe(200);
    }

    expect((await app.request("/admin/me/vouchers/redeem", init)).status).toBe(429);
  });

  it.each([
    "/admin/payments/checkout",
    "/admin/me/vouchers/redeem",
    "/admin-auth/admin/stop-impersonating",
  ])("requires JSON content type for mirrored admin route %s", async (path) => {
    const res = await buildApp().request(path, { method: "POST", body: "{}" });

    expect(res.status).toBe(415);
  });





  it("enforces guardrails contributed by product modules", async () => {
    const app = new Hono();
    app.use("/*", createRequestGuardrails({
      rateLimitStore: { consume: vi.fn() },
      trustProxy: false,
      additionalGuardrails: [{ method: "POST", path: /^\/catalog\/import$/, maxBodyBytes: 16 }],
    }));
    app.post("/catalog/import", (c) => c.json({ success: true }));

    const response = await app.request("/catalog/import", {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": "17" },
      body: "{}",
    });

    expect(response.status).toBe(413);
  });
});

type CountingRateLimitStore = RateLimitStore & { counts: Map<string, number> };

function createCountingRateLimitStore(): CountingRateLimitStore {
  const counts = new Map<string, number>();

  return {
    counts,
    consume: async (key: string, rule: { windowMs: number; max: number }) => {
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);

      return {
        allowed: count <= rule.max,
        remaining: Math.max(0, rule.max - count),
        retryAfterSeconds: Math.ceil(rule.windowMs / 1000),
      };
    },
  };
}

function buildProxiedApp(store: CountingRateLimitStore) {
  const app = new Hono();
  app.use("/*", createRequestGuardrails({ rateLimitStore: store, trustProxy: true, trustedProxyHops: 1 }));
  app.post("/admin/verify-admin-secret", (c) => c.json({ success: true, data: { ok: true } }));
  app.post("/auth/sign-in/email", (c) => c.json({ success: true }));
  return app;
}

describe("rate limit bucket identity", () => {
  it("does not hand a fresh bucket to a client-supplied cf-connecting-ip", async () => {
    const store = createCountingRateLimitStore();
    const app = buildProxiedApp(store);
    const statuses: number[] = [];

    for (let attempt = 1; attempt <= 6; attempt += 1) {
      const res = await app.request("/admin/verify-admin-secret", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "cf-connecting-ip": `203.0.113.${attempt}`,
          "x-real-ip": `192.0.2.${attempt}`,
          "x-forwarded-for": "198.51.100.20",
        },
        body: JSON.stringify({ secret: "value" }),
      });
      statuses.push(res.status);
    }

    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    expect([...store.counts.keys()]).toEqual(["POST:/admin/verify-admin-secret:198.51.100.20"]);
  });

  it("still separates buckets by the trusted forwarding hop", async () => {
    const store = createCountingRateLimitStore();
    const app = buildProxiedApp(store);

    for (const clientIp of ["198.51.100.20", "198.51.100.21"]) {
      const res = await app.request("/admin/verify-admin-secret", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": clientIp },
        body: JSON.stringify({ secret: "value" }),
      });
      expect(res.status).toBe(200);
    }

    expect(store.counts.size).toBe(2);
  });
});

describe("resolveClientIdentity", () => {
  it("ignores spoofable forwarding headers when proxy trust is disabled", () => {
    expect(resolveClientIdentity(new Headers({
      "cf-connecting-ip": "203.0.113.10",
      "x-forwarded-for": "198.51.100.20",
      "x-real-ip": "192.0.2.30",
    }), false)).toBe("direct-client");
  });

  it("uses the configured trusted hop from the right of the forwarding chain", () => {
    const headers = new Headers({ "x-forwarded-for": "198.51.100.20, 192.0.2.30" });
    expect(resolveClientIdentity(headers, true, 2)).toBe("198.51.100.20");
    expect(resolveClientIdentity(headers, true, 1)).toBe("192.0.2.30");
  });

  it("ignores cf-connecting-ip and x-real-ip unless Cloudflare trust is opted in", () => {
    const headers = new Headers({ "cf-connecting-ip": "203.0.113.10", "x-real-ip": "192.0.2.30" });

    expect(resolveClientIdentity(headers, true)).toBe("unknown");
    expect(resolveClientIdentity(headers, true, 1, true)).toBe("203.0.113.10");
  });

  it("uses the forwarding chain while Cloudflare trust stays off", () => {
    const headers = new Headers({ "cf-connecting-ip": "203.0.113.10", "x-forwarded-for": "198.51.100.20" });

    expect(resolveClientIdentity(headers, true)).toBe("198.51.100.20");
  });
});

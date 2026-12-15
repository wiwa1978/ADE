import { NextRequest, NextResponse } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl/middleware", () => ({
  default: () => () => NextResponse.next(),
}));

// Dynamic imports are required: both next.config.ts and src/proxy.ts read
// process.env.NODE_ENV at module scope, so each case must re-evaluate the
// module after vi.stubEnv + vi.resetModules.

async function securityHeaders(nodeEnv: "development" | "production") {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", nodeEnv);
  vi.stubEnv("NEXT_PUBLIC_API_URL", "http://localhost:8887");

  const { default: config } = await import("../../next.config");
  const routes = await config.headers?.();
  return routes?.flatMap((route) => route.headers) ?? [];
}

async function proxyResponse(nodeEnv: "development" | "production") {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", nodeEnv);
  vi.stubEnv("NEXT_PUBLIC_API_URL", "http://localhost:8887");

  const { proxy } = await import("../../src/proxy");
  return proxy(new NextRequest(new URL("/en", "http://localhost:3200")));
}

async function contentSecurityPolicy(nodeEnv: "development" | "production") {
  return (await proxyResponse(nodeEnv)).headers.get("content-security-policy") ?? "";
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("web Content-Security-Policy", () => {
  it("is served from the request path so it can carry a per-request nonce", async () => {
    const keys = (await securityHeaders("production")).map((header) => header.key);

    expect(keys).not.toContain("Content-Security-Policy");
    await expect(contentSecurityPolicy("production")).resolves.toContain("default-src 'self'");
  }, 15_000);

  it("does not upgrade HTTP assets during local development", async () => {
    await expect(contentSecurityPolicy("development")).resolves.not.toContain("upgrade-insecure-requests");
  });

  it("upgrades insecure assets in production", async () => {
    await expect(contentSecurityPolicy("production")).resolves.toContain("upgrade-insecure-requests");
  });

  it("drops unsafe-inline scripts in production in favour of a nonce", async () => {
    const policy = await contentSecurityPolicy("production");
    const scriptSrc = policy.split("; ").find((directive) => directive.startsWith("script-src")) ?? "";

    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(scriptSrc).not.toContain("'unsafe-eval'");
    expect(scriptSrc).toMatch(/'nonce-[A-Za-z0-9+/=]{16,}'/);
  });

  it("issues a fresh nonce for every request", async () => {
    const [first, second] = await Promise.all([
      contentSecurityPolicy("production"),
      contentSecurityPolicy("production"),
    ]);

    expect(first).not.toBe(second);
  });

  it("forwards the nonce to the render so Next can stamp its own scripts", async () => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_API_URL", "http://localhost:8887");

    const { proxy } = await import("../../src/proxy");
    const request = new NextRequest(new URL("/en", "http://localhost:3200"));
    const response = proxy(request);
    const nonce = request.headers.get("x-nonce");

    expect(nonce).toBeTruthy();
    expect(request.headers.get("content-security-policy")).toBe(
      response.headers.get("content-security-policy"),
    );
    expect(response.headers.get("content-security-policy")).toContain(`'nonce-${nonce}'`);
  });

  it("omits secure-context-only headers during local development", async () => {
    const keys = (await securityHeaders("development")).map((header) => header.key);
    expect(keys).not.toContain("Cross-Origin-Opener-Policy");
    expect(keys).not.toContain("Strict-Transport-Security");
  });

  it("enables secure-context-only headers in production", async () => {
    const keys = (await securityHeaders("production")).map((header) => header.key);
    expect(keys).toContain("Cross-Origin-Opener-Policy");
    expect(keys).toContain("Strict-Transport-Security");
  });
});

describe("web Permissions-Policy", () => {
  it("allows route-planner geolocation only for the same origin", async () => {
    const headers = await securityHeaders("production");
    const policy = headers.find((candidate) => candidate.key === "Permissions-Policy")?.value;

    expect(policy).toContain("geolocation=(self)");
    expect(policy).toContain("camera=()");
    expect(policy).toContain("microphone=()");
  });
});

import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("better-auth/cookies", () => ({
  getSessionCookie: () => null,
}));

vi.mock("next-intl/middleware", () => ({
  default: () => () => new Response(null, { status: 204 }),
}));

describe("proxy locale parsing", () => {
  it("redirects Azure aliases before authentication while preserving locale and query", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://web.example.test");
    try {
      const { proxy } = await import("../src/proxy");
      const response = proxy(new NextRequest("http://0.0.0.0:3000/nl/login?callbackUrl=%2Fnl%2Fdashboard", {
        headers: { host: "web.region.azurecontainerapps.io" },
      }));
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe("https://web.example.test/nl/login?callbackUrl=%2Fnl%2Fdashboard");
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("redirects localized protected routes to the same locale login", async () => {
    const { proxy } = await import("../src/proxy");
    const response = proxy(new NextRequest("http://localhost/nl/dashboard"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "http://localhost/nl/login?callbackUrl=%2Fnl%2Fdashboard",
    );
  });

  it("redirects unauthenticated extension routes before server rendering", async () => {
    const { proxy } = await import("../src/proxy");
    const response = proxy(new NextRequest("http://localhost/nl/extensions/notes/providers"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "http://localhost/nl/login?callbackUrl=%2Fnl%2Fextensions%2Fnotes%2Fproviders",
    );
  });
});

it("ignores foreign application session cookies and accepts its own namespace", async () => {
  vi.resetModules();
  vi.doUnmock("better-auth/cookies");
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("NEXT_PUBLIC_API_URL", "https://first-api.prod.wauters.dev");
  try {
    const { proxy } = await import("../src/proxy");
    for (const cookie of [
      "__Secure-better-auth-second-api.prod.wauters.dev.session_token=foreign",
      "__Secure-better-auth.session_token=legacy",
    ]) {
      const response = await proxy(new NextRequest("http://localhost/nl/dashboard", {
        headers: { cookie },
      }));
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toContain("/nl/login");
    }

    const response = await proxy(new NextRequest("http://localhost/nl/dashboard", {
      headers: { cookie: "__Secure-better-auth-first-api.prod.wauters.dev.session_token=own" },
    }));
    expect(response.status).toBe(204);
  } finally {
    vi.unstubAllEnvs();
    vi.doMock("better-auth/cookies", () => ({ getSessionCookie: () => null }));
    vi.resetModules();
  }
});

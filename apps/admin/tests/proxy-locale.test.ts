import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("better-auth/cookies", () => ({
  getSessionCookie: () => null,
}));

vi.mock("next-intl/middleware", () => ({
  default: () => () => new Response(null, { status: 204 }),
}));

describe("proxy locale parsing", () => {
  it("redirects Azure aliases to the admin origin before session checks", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://admin.example.test");
    try {
      const { proxy } = await import("../src/proxy");
      const response = await proxy(new NextRequest("http://0.0.0.0:3000/nl/login?callbackUrl=%2Fnl%2Fadmin", {
        headers: { host: "admin.region.azurecontainerapps.io" },
      }));
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe("https://admin.example.test/nl/login?callbackUrl=%2Fnl%2Fadmin");
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("allows authenticated admin routes when admin status is valid", async () => {
    vi.resetModules();
    process.env.NEXT_PUBLIC_API_URL = "http://localhost:8787";
    vi.doMock("better-auth/cookies", () => ({
      getSessionCookie: () => "session-token",
    }));

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            message: "Admin access granted.",
            totpRequired: false,
            twoFactorEnabled: false,
            canEnrollTotp: true,
          },
        }),
      }),
    );

    const { proxy } = await import("../src/proxy");
    const response = await proxy(new NextRequest("http://localhost/fr/admin/overview"));

    expect(response.status).toBe(204);
  });

  it("uses NEXT_PUBLIC_API_URL for server-side admin session checks", async () => {
    vi.resetModules();
    delete process.env.INTERNAL_API_URL;
    process.env.NEXT_PUBLIC_API_URL = "http://public-api.example";
    vi.doMock("better-auth/cookies", () => ({
      getSessionCookie: () => "session-token",
    }));
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 401 });
    vi.stubGlobal("fetch", fetchMock);

    const { proxy } = await import("../src/proxy");
    const response = await proxy(new NextRequest("http://localhost/fr/admin/overview"));

    expect(fetchMock).toHaveBeenCalledWith("http://public-api.example/admin/status", expect.any(Object));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost/fr/login");
  });

  it("prefers INTERNAL_API_URL for server-side admin session checks", async () => {
    vi.resetModules();
    vi.stubEnv("INTERNAL_API_URL", "http://api:8787");
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://singletenant-hono-api.dev.wauters.dev");
    vi.doMock("better-auth/cookies", () => ({
      getSessionCookie: () => "session-token",
    }));
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, data: { totpRequired: false, twoFactorEnabled: false } }),
    });
    vi.stubGlobal("fetch", fetchMock);

    try {
      const { proxy } = await import("../src/proxy");
      const response = await proxy(new NextRequest("http://localhost/fr/admin/overview"));

      expect(fetchMock).toHaveBeenCalledWith("http://api:8787/admin/status", expect.any(Object));
      expect(response.status).toBe(204);
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("reports service unavailable when NEXT_PUBLIC_API_URL is missing", async () => {
    vi.resetModules();
    delete process.env.NEXT_PUBLIC_API_URL;
    vi.doMock("better-auth/cookies", () => ({
      getSessionCookie: () => "session-token",
    }));

    const { proxy } = await import("../src/proxy");
    const response = await proxy(new NextRequest("http://localhost/nl/admin/overview"));

    expect(response.status).toBe(503);
  });

  it("routes an unenrolled admin to TOTP setup without requiring an environment change", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_API_URL", "http://localhost:8787");
    vi.doMock("better-auth/cookies", () => ({
      getSessionCookie: () => "session-token",
    }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: { totpRequired: true, twoFactorEnabled: false, canEnrollTotp: true },
      }),
    }));

    const { proxy } = await import("../src/proxy");
    const response = await proxy(new NextRequest("http://localhost/nl/admin/overview"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost/nl/settings?reason=totp-required");
  });

  it("allows the TOTP setup page while required and redirects setup URLs after enrollment", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_API_URL", "http://localhost:8787");
    vi.doMock("better-auth/cookies", () => ({
      getSessionCookie: () => "session-token",
    }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: { totpRequired: true, twoFactorEnabled: false, canEnrollTotp: true },
      }),
    }));

    const { proxy } = await import("../src/proxy");
    const response = await proxy(new NextRequest("http://localhost/nl/settings?reason=totp-required"));

    expect(response.status).toBe(204);
  });

  it("forces the setup-only settings view if an unenrolled admin opens plain settings", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_API_URL", "http://localhost:8787");
    vi.doMock("better-auth/cookies", () => ({
      getSessionCookie: () => "session-token",
    }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: { totpRequired: true, twoFactorEnabled: false, canEnrollTotp: true },
      }),
    }));

    const { proxy } = await import("../src/proxy");
    const response = await proxy(new NextRequest("http://localhost/nl/settings"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost/nl/settings?reason=totp-required");
  });

  it("removes the setup-only route after TOTP has been enabled", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_API_URL", "http://localhost:8787");
    vi.doMock("better-auth/cookies", () => ({
      getSessionCookie: () => "session-token",
    }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: { totpRequired: true, twoFactorEnabled: true, canEnrollTotp: true },
      }),
    }));

    const { proxy } = await import("../src/proxy");
    const response = await proxy(new NextRequest("http://localhost/nl/settings?reason=totp-required"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost/nl/settings");
  });

  it("reports service unavailable when the admin status request throws", async () => {
    vi.resetModules();
    process.env.NEXT_PUBLIC_API_URL = "http://localhost:8787";
    vi.doMock("better-auth/cookies", () => ({
      getSessionCookie: () => "session-token",
    }));
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Admin API unavailable")));

    const { proxy } = await import("../src/proxy");
    const response = await proxy(new NextRequest("http://localhost/nl/admin/overview"));

    expect(response.status).toBe(503);
  });

  it("redirects localized protected routes to the same locale login", async () => {
    vi.resetModules();
    vi.doMock("better-auth/cookies", () => ({
      getSessionCookie: () => null,
    }));

    const { proxy } = await import("../src/proxy");
    const response = await proxy(new NextRequest("http://localhost/fr/admin/overview"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "http://localhost/fr/login?callbackUrl=%2Ffr%2Fadmin%2Foverview",
    );
  });

  it("requests only the admin session cookie prefix", async () => {
    vi.resetModules();
    process.env.NEXT_PUBLIC_API_URL = "http://localhost:8787";
    const getSessionCookie = vi.fn(() => "admin-session-token");
    vi.doMock("better-auth/cookies", () => ({ getSessionCookie }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, data: { totpRequired: false, twoFactorEnabled: true } }),
    }));

    const { proxy } = await import("../src/proxy");
    await proxy(new NextRequest("http://localhost/fr/admin/overview"));

    expect(getSessionCookie).toHaveBeenCalledWith(expect.anything(), { cookiePrefix: "better-auth-admin" });
  });

  it("redirects a public-only session without fetching admin status", async () => {
    vi.resetModules();
    const getSessionCookie = vi.fn((_request, options?: { cookiePrefix?: string }) => (
      options?.cookiePrefix === "better-auth-admin" ? null : "public-session-token"
    ));
    vi.doMock("better-auth/cookies", () => ({ getSessionCookie }));
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const { proxy } = await import("../src/proxy");
    const response = await proxy(new NextRequest("http://localhost/fr/admin/overview", {
      headers: { cookie: "better-auth.session_token=public-session-token" },
    }));

    expect(response.status).toBe(307);
    expect(fetchMock).not.toHaveBeenCalled();
  });

});

it("ignores foreign application session cookies and accepts its own namespace", async () => {
  vi.resetModules();
  vi.doUnmock("better-auth/cookies");
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("NEXT_PUBLIC_API_URL", "https://first-api.prod.wauters.dev");
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
    success: true,
    data: { totpRequired: false, twoFactorEnabled: true },
  }), { status: 200, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  try {
    const { proxy } = await import("../src/proxy");
    for (const cookie of [
      "__Secure-better-auth-admin-second-api.prod.wauters.dev.session_token=foreign",
      "__Secure-better-auth-admin.session_token=legacy",
    ]) {
      const response = await proxy(new NextRequest("http://localhost/nl/admin/overview", {
        headers: { cookie },
      }));
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toContain("/nl/login");
      expect(fetchMock).not.toHaveBeenCalled();
    }

    const response = await proxy(new NextRequest("http://localhost/nl/admin/overview", {
      headers: { cookie: "__Secure-better-auth-admin-first-api.prod.wauters.dev.session_token=own" },
    }));
    expect(response.status).toBe(204);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.doMock("better-auth/cookies", () => ({ getSessionCookie: () => null }));
    vi.resetModules();
  }
});

import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/env", () => ({
  env: {
    NODE_ENV: "production",
  },
}));

const { securityHeaders } = await import("../../src/middleware/security-headers");

describe("securityHeaders", () => {
  it("sets baseline hardening headers", async () => {
    const app = new Hono();
    app.use("/*", securityHeaders);
    app.get("/health", (c) => c.json({ success: true, data: { status: "ok" } }));

    const res = await app.request("/health");

    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("strict-transport-security")).toContain("max-age=31536000");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
  });

  it("allows docs scripts on /docs as well as /api/docs", async () => {
    const app = new Hono();
    app.use("/*", securityHeaders);
    app.get("/docs", (c) => c.html("<html/>"));
    app.get("/api/docs", (c) => c.html("<html/>"));

    expect((await app.request("/docs")).headers.get("content-security-policy")).toContain("script-src");
    expect((await app.request("/api/docs")).headers.get("content-security-policy")).toContain("script-src");
  });
});

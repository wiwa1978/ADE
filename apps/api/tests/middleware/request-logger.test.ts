import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../../src/context";
const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn() }));
vi.mock("../../src/observability/logger", () => ({ logger: log }));
import { requestLogger } from "../../src/middleware/request-logger";

describe("request support codes", () => {
  beforeEach(() => vi.clearAllMocks());
  function application() {
    const app = new Hono<AppEnv>();
    app.use("*", async (c, next) => { c.set("requestId", "request-123"); await next(); });
    app.use("*", requestLogger);
    return app;
  }
  it("normalizes auth codes for logs and exposes code and request ID headers", async () => {
    const app = application();
    app.get("/failure", (c) => c.json({ code: "INVALID_EMAIL_OR_PASSWORD" }, 401));
    const response = await app.request("/failure");
    expect(response.headers.get("x-error-code")).toBe("INVALID_CREDENTIALS");
    expect(response.headers.get("x-request-id")).toBe("request-123");
    expect(log.info).toHaveBeenCalledWith(expect.objectContaining({ errorCode: "INVALID_CREDENTIALS" }), "request.completed");
  });
  it("preserves incident references while logging the stable category", async () => {
    const app = application();
    app.get("/failure", (c) => {
      c.header("x-error-code", "API-request-123");
      return c.json({ error: { code: "INTERNAL_SERVER_ERROR" } }, 500);
    });
    const response = await app.request("/failure");
    expect(response.headers.get("x-error-code")).toBe("API-request-123");
    expect(log.info).toHaveBeenCalledWith(expect.objectContaining({ errorCode: "INTERNAL_SERVER_ERROR" }), "request.completed");
  });
  it("reports malformed error envelopes without replacing the original response", async () => {
    const app = application();
    app.get("/failure", (c) => c.body("invalid json", 502, { "content-type": "application/json" }));
    const response = await app.request("/failure");
    expect(response.status).toBe(502);
    expect(await response.text()).toBe("invalid json");
    expect(response.headers.get("x-error-code")).toBe("BAD_GATEWAY");
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ errorType: "SyntaxError" }), "request.error-envelope.unreadable");
  });
});

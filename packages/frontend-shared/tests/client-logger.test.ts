import { afterEach, describe, expect, it, vi } from "vitest";

import { createClientLogger } from "../src/client-logger";

describe("createClientLogger", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("prints serialized errors to the local console", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const logger = createClientLogger({ endpoint: "http://localhost/logs/client" }).logger;
    const error = new TypeError("Failed to fetch");

    logger.error("request failed", { error });

    const context = consoleError.mock.calls[0]?.[1];

    expect(JSON.parse(JSON.stringify(context))).toMatchObject({
      error: {
        name: "TypeError",
        message: "Failed to fetch",
      },
    });

  });

  it("sends the displayed support category with sanitized browser logs", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const sendBeacon = vi.fn((_url: string, _body: Blob) => true);
    vi.stubGlobal("window", { location: { href: "https://app.example.test/nl/login" } });
    vi.stubGlobal("navigator", { sendBeacon, userAgent: "test" });
    try {
      createClientLogger({ endpoint: "https://api.example.test/logs/client" }).logger.error("Sign-in failed", {
        error: new TypeError("Failed to fetch"), password: "must-not-be-logged",
      });
      const payload = await sendBeacon.mock.calls[0][1].text();
      expect(JSON.parse(payload)).toMatchObject({ errorCode: "NETWORK_ERROR", context: { password: "[REDACTED]" } });
      expect(payload).not.toContain("must-not-be-logged");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("redacts credentials from nested request context", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const logger = createClientLogger({ endpoint: "http://localhost/logs/client" }).logger;

    logger.error("request failed", {
      password: "top-secret",
      headers: { authorization: "Bearer token", cookie: "session=secret" },
      request: {
        body: JSON.stringify({ email: "user@example.com", password: "top-secret", rememberMe: false }),
      },
    });

    expect(consoleError.mock.calls[0]?.[1]).toEqual({
      password: "[REDACTED]",
      headers: { authorization: "[REDACTED]", cookie: "[REDACTED]" },
      request: {
        body: JSON.stringify({ email: "user@example.com", password: "[REDACTED]", rememberMe: false }),
      },
    });
  });

  it("does not wrap stale console methods during development HMR", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubGlobal("window", {});
    const originalConsoleError = console.error;
    const staleConsoleError = vi.fn(() => {
      throw new TypeError("Cannot write to a CLOSED writable stream");
    });
    const currentConsoleError = vi.fn();

    try {
      console.error = staleConsoleError;
      const { installConsoleLogBridge } = createClientLogger({ endpoint: "http://localhost/logs/client" });
      console.error = currentConsoleError;

      installConsoleLogBridge();

      expect(() => console.error("after HMR")).not.toThrow();
      expect(console.error).toBe(currentConsoleError);
    } finally {
      console.error = originalConsoleError;
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

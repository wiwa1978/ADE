import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiRequestError, createApiRequest, createBearerApiRequest } from "../src/api-client";

describe("frontend shared API client", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("defaults cookie requests to no-store", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ ok: true })));
    const request = createApiRequest({ baseURL: "https://api.example.test" });

    await request("/me/session");

    expect(fetchMock).toHaveBeenCalledWith("https://api.example.test/me/session", expect.objectContaining({
      cache: "no-store",
      credentials: "include",
    }));
  });

  it("allows per-request cache options", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ ok: true })));
    const request = createApiRequest({ baseURL: "https://api.example.test" });

    await request("/public/countries", { cache: "force-cache" });

    expect(fetchMock).toHaveBeenCalledWith("https://api.example.test/public/countries", expect.objectContaining({
      cache: "force-cache",
    }));
  });

  it("adds bearer authorization without cookies", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ ok: true })));
    const request = createBearerApiRequest({ baseURL: "https://api.example.test", getToken: () => "token-123" });

    await request("/mobile/me");

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.credentials).toBe("omit");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer token-123");
  });

  it("keeps bearer requests cookie-free when credentials are provided per request", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ ok: true })));
    const request = createBearerApiRequest({ baseURL: "https://api.example.test", getToken: () => "token-123" });

    await request("/mobile/me", { credentials: "include" });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.credentials).toBe("omit");
  });

  it("uses nested API error code and message from failed responses", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      success: false,
      error: {
        code: "VALIDATION_FAILED",
        message: "Invalid payload",
      },
      requestId: "req-123",
    }), { status: 400 }));
    const request = createApiRequest({ baseURL: "https://api.example.test" });

    await expect(request("/bad", { method: "POST", body: "{}" })).rejects.toMatchObject({
      name: "ApiRequestError",
      status: 400,
      message: "API request failed (400): Invalid payload [VALIDATION_FAILED] [API-req-123]",
      errorCode: "VALIDATION_FAILED",
      requestId: "req-123",
      digest: "VALIDATION_FAILED",
    } satisfies Partial<ApiRequestError>);
  });

  it("shows a stable network code when the browser cannot contact the API", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
    const request = createApiRequest({ baseURL: "https://api.example.test" });
    await expect(request("/me/session")).rejects.toMatchObject({
      errorCode: "NETWORK_ERROR", status: 0,
      message: "Unable to reach the server. Please try again. [NETWORK_ERROR]",
    });
  });

  it("keeps production server details private while showing code and request reference", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      error: { code: "INTERNAL_SERVER_ERROR", message: "sensitive database error" },
      requestId: "request-id",
    }), { status: 500 }));
    const request = createApiRequest({ baseURL: "https://api.example.test", nodeEnv: "production" });
    const error = await request("/failure").catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(ApiRequestError);
    expect(String(error)).toContain("[INTERNAL_SERVER_ERROR] [API-request-id]");
    expect(String(error)).not.toContain("sensitive database error");
  });
});

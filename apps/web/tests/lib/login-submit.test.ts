import { afterEach, describe, expect, it, vi } from "vitest";

import { getPasswordSignInRequest, getWebLoginAccessDecision, retryTransientAuthRequest } from "../../src/lib/login-submit";

describe("getPasswordSignInRequest", () => {
  it("does not include callbackURL so Better Auth cannot auto-redirect", () => {
    const request = getPasswordSignInRequest(
      { email: "user@example.com", password: "correct-password", rememberMe: true },
      true,
    );

    expect(request).toEqual({
      email: "user@example.com",
      password: "correct-password",
      rememberMe: true,
    });
    expect(request).not.toHaveProperty("callbackURL");
  });

  it("omits rememberMe when the feature is disabled", () => {
    expect(
      getPasswordSignInRequest(
        { email: "user@example.com", password: "correct-password", rememberMe: true },
        false,
      ),
    ).toEqual({
      email: "user@example.com",
      password: "correct-password",
    });
  });
});

describe("getWebLoginAccessDecision", () => {
  it("allows normal user accounts", () => {
    expect(getWebLoginAccessDecision({ role: "user" })).toEqual({ allowed: true });
  });

  it("rejects admin accounts on the web app", () => {
    expect(getWebLoginAccessDecision({ role: "admin" })).toEqual({
      allowed: false,
      errorCode: "WEB_LOGIN_FORBIDDEN",
    });
  });
});

describe("retryTransientAuthRequest", () => {
  afterEach(() => vi.useRealTimers());

  it("waits through a short API restart and returns the eventual login response", async () => {
    vi.useFakeTimers();
    const response = { data: { user: { role: "user" } }, error: null };
    const request = vi.fn();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      request.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    }
    request.mockResolvedValue(response);

    const result = retryTransientAuthRequest(request);
    await vi.runAllTimersAsync();

    await expect(result).resolves.toBe(response);
    expect(request).toHaveBeenCalledTimes(6);
  });

  it("does not retry non-network authentication failures", async () => {
    const failure = new Error("Invalid email or password");
    const request = vi.fn().mockRejectedValue(failure);

    await expect(retryTransientAuthRequest(request)).rejects.toBe(failure);
    expect(request).toHaveBeenCalledOnce();
  });
});

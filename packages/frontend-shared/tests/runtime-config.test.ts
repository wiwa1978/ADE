import { afterEach, describe, expect, it, vi } from "vitest";
import { getPublicRuntimeConfig, serializePublicRuntimeConfig } from "../src/runtime-config";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("public runtime configuration", () => {
  it("reads public values at runtime without exposing server secrets", () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://first.example.test");
    vi.stubEnv("BETTER_AUTH_SECRET", "not-public");
    expect(getPublicRuntimeConfig().NEXT_PUBLIC_API_URL).toBe("https://first.example.test");
    expect(JSON.stringify(getPublicRuntimeConfig())).not.toContain("not-public");

    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://second.example.test");
    expect(getPublicRuntimeConfig().NEXT_PUBLIC_API_URL).toBe("https://second.example.test");
  });

  it("uses browser-injected config and reports missing config", () => {
    vi.stubGlobal("window", { __PUBLIC_RUNTIME_CONFIG__: { NEXT_PUBLIC_API_URL: "https://browser.example.test" } });
    expect(getPublicRuntimeConfig().NEXT_PUBLIC_API_URL).toBe("https://browser.example.test");
    vi.stubGlobal("window", {});
    expect(() => getPublicRuntimeConfig()).toThrow("Public runtime configuration was not loaded");
  });

  it("safely serializes values for an inline script", () => {
    const script = serializePublicRuntimeConfig({ NEXT_PUBLIC_APP_NAME: "</script><script>alert(1)</script>" });
    expect(script).not.toContain("</script>");
    expect(script).toContain("\\u003c/script>");
  });
});

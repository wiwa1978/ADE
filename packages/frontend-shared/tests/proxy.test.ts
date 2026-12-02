import { describe, expect, it } from "vitest";

import { canonicalBrowserUrl, loginRedirectUrl, matchesRoutePrefix } from "../src/proxy";

describe("canonical browser aliases", () => {
  const alias = "https://app.environment.region.azurecontainerapps.io/nl/login?callbackUrl=%2Fnl%2Fsettings";
  it("preserves the path and query on the configured canonical origin", () => {
    expect(canonicalBrowserUrl(alias, "https://app.example.test", "production")?.toString())
      .toBe("https://app.example.test/nl/login?callbackUrl=%2Fnl%2Fsettings");
  });
  it("does not redirect local development, canonical hosts, or unrelated domains", () => {
    expect(canonicalBrowserUrl(alias, "https://app.example.test", "development")).toBeNull();
    expect(canonicalBrowserUrl("https://app.example.test/nl/login", "https://app.example.test", "production")).toBeNull();
    expect(canonicalBrowserUrl("https://azurecontainerapps.io.evil.test/login", "https://app.example.test", "production")).toBeNull();
    expect(canonicalBrowserUrl(alias, undefined, "production")).toBeNull();
  });
  it("rejects an insecure production canonical URL instead of redirecting authentication to HTTP", () => {
    expect(() => canonicalBrowserUrl(alias, "http://app.example.test", "production")).toThrow("must use HTTPS");
  });
  it("uses the browser Host when standalone Next.js supplies an internal request URL", () => {
    expect(canonicalBrowserUrl("http://0.0.0.0:3000/nl/login?callbackUrl=%2Fnl%2Fsettings",
      "https://web.example.test", "production", "web.region.azurecontainerapps.io")?.toString())
      .toBe("https://web.example.test/nl/login?callbackUrl=%2Fnl%2Fsettings");
  });
  it("does not loop when the generated Azure origin is itself the canonical URL", () => {
    expect(canonicalBrowserUrl("http://0.0.0.0:3000/nl/login",
      "https://web.region.azurecontainerapps.io", "production", "web.region.azurecontainerapps.io")).toBeNull();
  });
});

describe("matchesRoutePrefix", () => {
  it("matches the prefix itself and anything beneath it", () => {
    expect(matchesRoutePrefix("/settings", ["/settings"])).toBe(true);
    expect(matchesRoutePrefix("/settings/security", ["/settings"])).toBe(true);
  });

  it("does not match a sibling path that merely starts with the same characters", () => {
    expect(matchesRoutePrefix("/settings-public", ["/settings"])).toBe(false);
  });

  it("returns false when no prefix applies", () => {
    expect(matchesRoutePrefix("/pricing", ["/dashboard", "/settings"])).toBe(false);
  });
});

describe("loginRedirectUrl", () => {
  it("builds a locale-prefixed login url carrying the blocked path", () => {
    const url = loginRedirectUrl({
      requestUrl: "https://app.example.com/nl/settings?tab=security",
      locale: "nl",
      callbackUrl: "/nl/settings?tab=security",
    });

    expect(url.pathname).toBe("/nl/login");
    expect(url.searchParams.get("callbackUrl")).toBe("/nl/settings?tab=security");
  });

  it("omits the callback parameter when there is nothing to return to", () => {
    const url = loginRedirectUrl({
      requestUrl: "https://admin.example.com/en/admin",
      locale: "en",
    });

    expect(url.pathname).toBe("/en/login");
    expect(url.searchParams.has("callbackUrl")).toBe(false);
  });
});

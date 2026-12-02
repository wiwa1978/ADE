import { describe, expect, it } from "vitest";
import { getAuthCookiePrefix } from "@platform/auth-shared";

describe("application session cookie isolation", () => {
  it("separates applications and deployment environments on a shared parent domain", () => {
    const urls = [
      "https://first-api.prod.wauters.dev",
      "https://second-api.prod.wauters.dev",
      "https://first-api.dev.wauters.dev",
    ];
    const prefixes = urls.map((url) => getAuthCookiePrefix(url));
    expect(new Set(prefixes).size).toBe(urls.length);
    expect(prefixes[0]).toBe("better-auth-first-api.prod.wauters.dev");
  });

  it("keeps public and admin sessions separate with the same stable API hostname", () => {
    const url = "https://first-api.prod.wauters.dev";
    expect(getAuthCookiePrefix(url, "admin")).toBe("better-auth-admin-first-api.prod.wauters.dev");
    expect(getAuthCookiePrefix(`${url}/auth`)).toBe(getAuthCookiePrefix(url));
    expect(getAuthCookiePrefix(url, "admin")).not.toBe(getAuthCookiePrefix(url));
  });

  it("preserves the existing local development cookie convention", () => {
    for (const url of [undefined, "http://localhost:8787", "http://127.0.0.1:8787", "http://[::1]:8787"]) {
      expect(getAuthCookiePrefix(url)).toBe("better-auth");
      expect(getAuthCookiePrefix(url, "admin")).toBe("better-auth-admin");
    }
  });
});

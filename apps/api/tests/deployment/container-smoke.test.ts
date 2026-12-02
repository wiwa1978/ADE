import { describe, expect, it } from "vitest";
import { containerSmokeArguments } from "../../../../scripts/verify-container-image";

describe("finished container isolation", () => {
  it("boots the real image with isolated network and test-only API configuration", () => {
    const args = containerSmokeArguments("registry.example/api:release", "api", "fixture");
    expect(args).toContain("none");
    expect(args).toContain("no-new-privileges");
    expect(args).toContain("DODO_PAYMENTS_API_KEY=container-smoke-fixture");
    expect(args.some(arg => arg.startsWith("DODO_PAYMENTS_ENVIRONMENT="))).toBe(false);
    expect(args).toContain("ADMIN_PORTAL_TOTP_REQUIRED=false");
    expect(args).toContain("DATABASE_URL=postgres://postgres@127.0.0.1:1/container_smoke_test");
    expect(args.at(-1)).toBe("registry.example/api:release");
  });
  it("rejects unexpected image references and application names", () => {
    expect(() => containerSmokeArguments("--privileged", "api", "fixture")).toThrow();
    expect(() => containerSmokeArguments("registry/api:release", "other", "fixture")).toThrow();
  });

  it("runs the same frontend image with distinct runtime settings", () => {
    const first = containerSmokeArguments("registry.example/web:release", "web", "first", "first");
    const second = containerSmokeArguments("registry.example/web:release", "web", "second", "second");
    expect(first).toContain("NEXT_PUBLIC_API_URL=https://api.first.example.test");
    expect(second).toContain("NEXT_PUBLIC_API_URL=https://api.second.example.test");
    expect(first.at(-1)).toBe(second.at(-1));
  });
});

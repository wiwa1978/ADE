import { afterEach, describe, expect, it, vi } from "vitest";

import { expandLocalDevOriginAliases } from "../../src/lib/local-dev-origins";

describe("expandLocalDevOriginAliases", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("adds localhost and 127.0.0.1 aliases in development", () => {
    vi.stubEnv("NODE_ENV", "development");

    expect(expandLocalDevOriginAliases(["http://localhost:3210", "https://app.example.com"])).toEqual([
      "http://localhost:3210",
      "https://app.example.com",
      "http://127.0.0.1:3210",
    ]);
  });

  it("does not add aliases in production", () => {
    vi.stubEnv("NODE_ENV", "production");

    expect(expandLocalDevOriginAliases(["http://localhost:3210"])).toEqual(["http://localhost:3210"]);
  });
});

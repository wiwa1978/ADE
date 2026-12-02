import { describe, expect, it } from "vitest";

import {
  getPathSegments,
  stripLocaleFromPath,
} from "../../src/lib/utils";

describe("web lib/utils", () => {
  it("strips locale prefixes only at the start", () => {
    expect(stripLocaleFromPath("/en/dashboard")).toBe("/dashboard");
    expect(stripLocaleFromPath("/fr/settings/account")).toBe("/settings/account");
    expect(stripLocaleFromPath("/nl")).toBe("/nl");
    expect(stripLocaleFromPath("/dashboard/en")).toBe("/dashboard/en");
  });

  it("returns path segments without empty items", () => {
    expect(getPathSegments("/en/dashboard/settings")).toEqual(["dashboard", "settings"]);
    expect(getPathSegments("/billing")).toEqual(["billing"]);
    expect(getPathSegments("/")).toEqual([]);
  });

});

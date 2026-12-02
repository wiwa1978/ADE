import { describe, expect, it } from "vitest";

import { escapeLikePattern, isRecord, isoDate, normalizeLimit, normalizeOffset, safeCompare } from "../../src/lib/utils";

describe("api/lib/utils", () => {
  it("escapes LIKE wildcards and backslashes", () => {
    expect(escapeLikePattern("100%_test\\path")).toBe("100\\%\\_test\\\\path");
  });

  it("compares secrets in constant time", () => {
    expect(safeCompare("secret-value", "secret-value")).toBe(true);
    expect(safeCompare("secret-value", "secret-valuX")).toBe(false);
    expect(safeCompare("short", "much-longer")).toBe(false);
  });

  it("clamps pagination limits and offsets", () => {
    expect(normalizeLimit(Number.NaN, 100)).toBe(20);
    expect(normalizeLimit(0, 100)).toBe(1);
    expect(normalizeLimit(500, 100)).toBe(100);
    expect(normalizeOffset(-10)).toBe(0);
    expect(normalizeOffset(Number.NaN)).toBe(0);
    expect(normalizeOffset(42.9)).toBe(42);
  });

  it("detects plain records and formats ISO dates", () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(isoDate(null)).toBeNull();
    expect(isoDate("2026-08-01T00:00:00.000Z")).toBe("2026-08-01T00:00:00.000Z");
  });
});

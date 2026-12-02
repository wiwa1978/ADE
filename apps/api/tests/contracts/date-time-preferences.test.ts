import { describe, expect, it } from "vitest";
import { authAdditionalUserFields, DATE_FORMATS, TIME_FORMATS } from "@platform/auth-shared";
import { sessionResponseSchema } from "@platform/contracts";

describe("date and time account preferences", () => {
  it("accepts only supported formats at the auth update boundary", () => {
    const date = authAdditionalUserFields.dateFormat.validator.input;
    const time = authAdditionalUserFields.timeFormat.validator.input;
    for (const value of DATE_FORMATS) expect(date.safeParse(value).success).toBe(true);
    for (const value of TIME_FORMATS) expect(time.safeParse(value).success).toBe(true);
    for (const value of ["US", "25h", "", null, 12, {}, []]) {
      expect(date.safeParse(value).success).toBe(false);
      expect(time.safeParse(value).success).toBe(false);
    }
  });
  it("preserves preferences in both server session DTOs without requiring them on legacy fixtures", () => {
    const data = { id: "user-id", dateFormat: "yyyy-MM-dd", timeFormat: "12h" };
    expect(sessionResponseSchema.parse({ success: true, data }).data).toEqual(data);
    expect(sessionResponseSchema.safeParse({ success: true, data: { id: "user-id" } }).success).toBe(true);
    expect(sessionResponseSchema.safeParse({ success: true, data: { ...data, dateFormat: "unsupported" } }).success).toBe(false);
  });
});

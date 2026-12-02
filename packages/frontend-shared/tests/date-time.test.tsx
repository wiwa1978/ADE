import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DATE_FORMATS, TIME_FORMATS } from "@platform/auth-shared";
import { createDateTimeFormatter } from "../src/date-time-format";
import { DateTime, DateTimeProvider } from "../src/date-time";

describe("account date and time formatting", () => {
  it.each(DATE_FORMATS.flatMap((dateFormat) => TIME_FORMATS.map((timeFormat) => ({ dateFormat, timeFormat }))))(
    "uses $dateFormat and $timeFormat independently",
    (preferences) => {
      const formatter = createDateTimeFormatter(preferences, "UTC");
      const date = preferences.dateFormat === "dd/MM/yyyy" ? "23/11/2026"
        : preferences.dateFormat === "MM/dd/yyyy" ? "11/23/2026" : "2026-11-23";
      const time = preferences.timeFormat === "12h" ? "05:45 PM" : "17:45";
      expect(formatter.formatDate("2026-11-23T17:45:00Z")).toBe(date);
      expect(formatter.formatTime("2026-11-23T17:45:00Z")).toBe(time);
      expect(formatter.formatDateTime("2026-11-23T17:45:00Z")).toBe(`${date} | ${time}`);
    },
  );

  it("uses a consistent day-first, 24-hour default", () => {
    expect(createDateTimeFormatter().formatDateTime("2026-11-23T17:45:00Z")).toBe("23/11/2026 | 17:45");
  });

  it("distinguishes midnight and noon without displaying 24:00", () => {
    const preferences = { dateFormat: "dd/MM/yyyy", timeFormat: "12h" } as const;
    const formatter = createDateTimeFormatter(preferences);
    expect(formatter.formatTime("2026-11-23T00:00:00Z")).toBe("12:00 AM");
    expect(formatter.formatTime("2026-11-23T12:00:00Z")).toBe("12:00 PM");
    expect(createDateTimeFormatter().formatTime("2026-11-23T00:00:00Z")).toBe("00:00");
  });

  it("uses the device zone for instants and observes daylight-saving changes", () => {
    const formatter = createDateTimeFormatter(undefined, "Europe/Brussels");
    expect(formatter.formatTime("2026-01-23T17:45:00Z")).toBe("18:45");
    expect(formatter.formatTime("2026-07-23T17:45:00Z")).toBe("19:45");
  });

  it("does not shift date-only values to the preceding day in western time zones", () => {
    const formatter = createDateTimeFormatter(undefined, "America/Los_Angeles");
    expect(formatter.formatDate("2026-11-23")).toBe("23/11/2026");
    expect(formatter.formatDate("2026-11-23T00:00:00Z")).toBe("22/11/2026");
    expect(formatter.formatPeriod("2026-11")).toBe("11/2026");
    expect(formatter.formatPeriod("2026")).toBe("2026");
  });

  it("distinguishes absent dates from malformed dates", () => {
    const formatter = createDateTimeFormatter();
    for (const value of [null, undefined, ""]) expect(formatter.formatDate(value)).toBe("-");
    for (const value of ["not-a-date", "2026-02-31", new Date(NaN)]) {
      expect(() => formatter.formatDate(value)).toThrow(RangeError);
    }
  });

  it("isolates each user's format during server rendering", () => {
    function render(dateFormat: typeof DATE_FORMATS[number], timeFormat: typeof TIME_FORMATS[number]) {
      return renderToStaticMarkup(createElement(DateTimeProvider, {
        preferences: { dateFormat, timeFormat },
        children: createElement(DateTime, { value: "2026-11-23T17:45:00Z" }),
      }));
    }
    expect(render("MM/dd/yyyy", "12h")).toBe("11/23/2026 | 05:45 PM");
    expect(render("yyyy-MM-dd", "24h")).toBe("2026-11-23 | 17:45");
    expect(render("MM/dd/yyyy", "12h")).toBe("11/23/2026 | 05:45 PM");
  });
});

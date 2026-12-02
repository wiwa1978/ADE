import { DEFAULT_DATE_TIME_PREFERENCES, type DateTimePreferences } from "@platform/auth-shared";

export type DateValue = Date | string | number | null | undefined;
export type DateTimeKind = "date" | "time" | "dateTime" | "month";

export function createDateTimeFormatter(
  preferences: DateTimePreferences = DEFAULT_DATE_TIME_PREFERENCES,
  timeZone = "UTC",
) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  });
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone, hour: "2-digit", minute: "2-digit",
    hourCycle: preferences.timeFormat === "12h" ? "h12" : "h23",
  });
  function format(value: DateValue, kind: DateTimeKind = "dateTime"): string {
    if (value === null || value === undefined || value === "") return "-";
    const dateOnly = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) throw new RangeError("Invalid date to display");
    if (dateOnly && date.toISOString().slice(0, 10) !== value) throw new RangeError("Invalid calendar date to display");
    // Calendar dates (chart buckets and date-picker values) are not UTC instants.
    const entries = dateOnly
      ? { year: value.slice(0, 4), month: value.slice(5, 7), day: value.slice(8, 10) }
      : Object.fromEntries(parts.formatToParts(date).map((part) => [part.type, part.value]));
    const { year, month, day } = entries;
    const dateText = preferences.dateFormat === "yyyy-MM-dd" ? `${year}-${month}-${day}`
      : preferences.dateFormat === "MM/dd/yyyy" ? `${month}/${day}/${year}` : `${day}/${month}/${year}`;
    if (kind === "date") return dateText;
    if (kind === "month") return preferences.dateFormat === "yyyy-MM-dd" ? `${year}-${month}` : `${month}/${year}`;
    const timeText = time.format(date).replace(/\s+/g, " ");
    return kind === "time" ? timeText : `${dateText} | ${timeText}`;
  }
  return {
    format,
    formatDate: (value: DateValue) => format(value, "date"),
    formatDateTime: (value: DateValue) => format(value),
    formatTime: (value: DateValue) => format(value, "time"),
    formatMonth: (value: DateValue) => format(value, "month"),
    formatPeriod: (value: DateValue) => {
      if (typeof value === "string" && /^\d{4}$/.test(value)) return value;
      if (typeof value === "string" && /^\d{4}-\d{2}$/.test(value)) return format(`${value}-01`, "month");
      return format(value, "date");
    },
  };
}

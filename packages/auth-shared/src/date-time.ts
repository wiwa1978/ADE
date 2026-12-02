export const DATE_FORMATS = ["dd/MM/yyyy", "MM/dd/yyyy", "yyyy-MM-dd"] as const;
export const TIME_FORMATS = ["24h", "12h"] as const;

export type DateFormat = typeof DATE_FORMATS[number];
export type TimeFormat = typeof TIME_FORMATS[number];
export type DateTimePreferences = { dateFormat: DateFormat; timeFormat: TimeFormat };

export const DEFAULT_DATE_TIME_PREFERENCES: DateTimePreferences = {
  dateFormat: "dd/MM/yyyy",
  timeFormat: "24h",
};

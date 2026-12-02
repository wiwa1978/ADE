"use client";

import * as React from "react";
import { DEFAULT_DATE_TIME_PREFERENCES, type DateFormat, type TimeFormat } from "@platform/auth-shared";
import { createDateTimeFormatter, type DateTimeKind, type DateValue } from "./date-time-format";

const DateTimeContext = React.createContext(createDateTimeFormatter());
const subscribe = () => () => {};
const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const serverTimeZone = () => "UTC";

export function DateTimeProvider({ preferences, children }: {
  preferences: { dateFormat?: DateFormat | null; timeFormat?: TimeFormat | null } | null | undefined;
  children: React.ReactNode;
}) {
  const timeZone = React.useSyncExternalStore(subscribe, browserTimeZone, serverTimeZone);
  const value = React.useMemo(() => createDateTimeFormatter({
    dateFormat: preferences?.dateFormat ?? DEFAULT_DATE_TIME_PREFERENCES.dateFormat,
    timeFormat: preferences?.timeFormat ?? DEFAULT_DATE_TIME_PREFERENCES.timeFormat,
  }, timeZone), [preferences?.dateFormat, preferences?.timeFormat, timeZone]);
  return <DateTimeContext.Provider value={value}>{children}</DateTimeContext.Provider>;
}

export function useDateTime() {
  return React.useContext(DateTimeContext);
}

export function DateTime({ value, kind = "dateTime" }: { value: DateValue; kind?: DateTimeKind }) {
  return <>{useDateTime().format(value, kind)}</>;
}

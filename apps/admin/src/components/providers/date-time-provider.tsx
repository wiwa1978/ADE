"use client";

import type { ReactNode } from "react";
import type { DateTimePreferences } from "@platform/auth-shared";
import { DateTimeProvider } from "@platform/frontend-shared/date-time";
import { useHydratedSession } from "@/lib/auth-client";

export function UserDateTimeProvider({ initialPreferences, children }: {
  initialPreferences: Partial<DateTimePreferences>;
  children: ReactNode;
}) {
  const { data } = useHydratedSession();
  return <DateTimeProvider preferences={data?.user ?? initialPreferences}>{children}</DateTimeProvider>;
}

"use client";

import { errorContent } from "../errors";
import * as React from "react";
import { useTranslations } from "next-intl";
import { toast } from "../toast";
import {
  DATE_FORMATS, TIME_FORMATS, DEFAULT_DATE_TIME_PREFERENCES,
  type DateFormat, type TimeFormat,
} from "@platform/auth-shared";
import { createDateTimeFormatter } from "../date-time-format";
import type { SettingsCardsDeps } from "./deps";
import { useHydratedPending } from "./use-hydrated-pending";

export function createDateTimeCard(deps: SettingsCardsDeps) {
  const { Card, CardHeader, CardTitle, CardDescription, CardContent, Button, Label } = deps.ui;
  return function DateTimeCard() {
    const t = useTranslations("settings.dateTime");
    const { data: session, isPending } = deps.auth.useSession();
    const pending = useHydratedPending(isPending);
    const router = deps.useRouter();
    const [dateFormat, setDateFormat] = React.useState<DateFormat>(DEFAULT_DATE_TIME_PREFERENCES.dateFormat);
    const [timeFormat, setTimeFormat] = React.useState<TimeFormat>(DEFAULT_DATE_TIME_PREFERENCES.timeFormat);
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    React.useEffect(() => {
      setDateFormat(session?.user?.dateFormat ?? DEFAULT_DATE_TIME_PREFERENCES.dateFormat);
      setTimeFormat(session?.user?.timeFormat ?? DEFAULT_DATE_TIME_PREFERENCES.timeFormat);
    }, [session?.user?.dateFormat, session?.user?.timeFormat]);

    async function save(event: React.FormEvent) {
      event.preventDefault();
      setSaving(true);
      setError(null);
      try {
        const result = await deps.auth.updateUser({ dateFormat, timeFormat });
        if (result.error) throw new Error(result.error.message || t("error"));
        toast.success(t("success"));
        router.refresh();
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : t("error");
        setError(message);
        toast.error(message);
      } finally {
        setSaving(false);
      }
    }
    const example = createDateTimeFormatter({ dateFormat, timeFormat }).formatDateTime("2026-11-23T17:45:00Z");
    return <Card>
      <CardHeader><CardTitle>{t("title")}</CardTitle><CardDescription>{t("description")}</CardDescription></CardHeader>
      <CardContent><form onSubmit={save} className="space-y-4">
        {error && <p role="alert" className="text-sm text-destructive">{errorContent(<>{error}</>)}</p>}
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2"><Label htmlFor="date-format">{t("dateFormat")}</Label>
            <select id="date-format" className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={dateFormat} disabled={pending || saving}
              onChange={(event) => { const value = DATE_FORMATS.find((format) => format === event.target.value); if (value) setDateFormat(value); }}>
              {DATE_FORMATS.map((format) => <option key={format} value={format}>{format === "dd/MM/yyyy" ? t("dayFirst") : format === "MM/dd/yyyy" ? t("monthFirst") : t("yearFirst")}</option>)}
            </select>
          </div>
          <div className="space-y-2"><Label htmlFor="time-format">{t("timeFormat")}</Label>
            <select id="time-format" className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={timeFormat} disabled={pending || saving}
              onChange={(event) => { const value = TIME_FORMATS.find((format) => format === event.target.value); if (value) setTimeFormat(value); }}>
              <option value="24h">{t("hour24")}</option><option value="12h">{t("hour12")}</option>
            </select>
          </div>
        </div>
        <p className="text-sm text-muted-foreground" aria-live="polite">{t("preview", { value: example })}</p>
        <p className="text-xs text-muted-foreground">{t("timeZoneHint")}</p>
        <Button type="submit" disabled={pending || !session?.user || saving}>{saving ? t("saving") : t("save")}</Button>
      </form></CardContent>
    </Card>;
  };
}

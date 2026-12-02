"use client";

import * as React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { toast } from "@platform/frontend-shared/toast";

import type { RuntimeApplicationSettingKey, RuntimeApplicationSettingsPayload } from "@platform/contracts/ts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { FormMessage as ValidationMessage } from "@/components/ui/form-message";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { resetAdminApplicationSettingApi, updateAdminApplicationSettingApi } from "@/lib/api/admin";
import { adminQueryKeys } from "@/lib/query/keys";

type RuntimeSettingsCardProps = {
  settings: RuntimeApplicationSettingsPayload;
};

export function RuntimeSettingsCard({ settings }: RuntimeSettingsCardProps) {
  const t = useTranslations("admin.system.runtimeSettings");
  const validation = useTranslations("validation");
  const router = useRouter();
  const queryClient = useQueryClient();
  const [values, setValues] = React.useState<Record<string, string>>(() =>
    Object.fromEntries(settings.definitions.map((definition) => [definition.key, String(settings.effective[definition.key])]))
  );
  const [adminSecret, setAdminSecret] = React.useState("");
  const [errors, setErrors] = React.useState<Partial<Record<string, string>>>({});

  React.useEffect(() => {
    const timeout = window.setTimeout(() => {
      setValues(Object.fromEntries(settings.definitions.map((definition) => [definition.key, String(settings.effective[definition.key])])));
    }, 0);

    return () => {
      window.clearTimeout(timeout);
    };
  }, [settings]);

  const updateMutation = useMutation({
    mutationFn: updateAdminApplicationSettingApi,
    onSuccess: async () => {
      toast.success(t("updateSuccess"));
      await queryClient.invalidateQueries({ queryKey: adminQueryKeys.applicationConfig });
      router.refresh();
    },
    onError: (error) => {
      const message = error instanceof Error ? error.message : t("updateError");
      setErrors((current) => ({ ...current, form: message }));
      toast.error(message);
    },
  });

  const resetMutation = useMutation({
    mutationFn: resetAdminApplicationSettingApi,
    onSuccess: async () => {
      toast.success(t("resetSuccess"));
      await queryClient.invalidateQueries({ queryKey: adminQueryKeys.applicationConfig });
      router.refresh();
    },
    onError: (error) => {
      const message = error instanceof Error ? error.message : t("resetError");
      setErrors((current) => ({ ...current, form: message }));
      toast.error(message);
    },
  });

  function saveSetting(key: RuntimeApplicationSettingKey) {
    const definition = settings.definitions.find((candidate) => candidate.key === key);
    const value = Number(values[key]);
    const nextErrors: Partial<Record<string, string>> = {};
    if (!adminSecret.trim()) nextErrors.secret = validation("secretRequired");
    if (!definition || !Number.isInteger(value) || value < definition.min || value > definition.max) {
      nextErrors[key] = definition ? validation("integerRange", { minimum: definition.min, maximum: definition.max }) : t("integerError");
    }
    if (Object.keys(nextErrors).length > 0) { setErrors(nextErrors); return; }
    setErrors({});
    updateMutation.mutate({ key, value, secret: adminSecret.trim() });
  }

  function resetSetting(key: RuntimeApplicationSettingKey) {
    if (!adminSecret.trim()) { setErrors({ secret: validation("secretRequired") }); return; }
    setErrors({});
    resetMutation.mutate({ key, secret: adminSecret.trim() });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="max-w-sm space-y-2">
          <Label htmlFor="runtime-settings-admin-secret">{t("adminSecret")}</Label>
          <Input
            aria-describedby={errors.secret ? "runtime-settings-secret-error" : undefined}
            aria-invalid={Boolean(errors.secret)}
            id="runtime-settings-admin-secret"
            maxLength={255}
            type="password"
            value={adminSecret}
            onChange={(event) => { setAdminSecret(event.target.value); setErrors((current) => ({ ...current, secret: undefined, form: undefined })); }}
            placeholder={t("adminSecretPlaceholder")}
          />
          <ValidationMessage id="runtime-settings-secret-error">{errors.secret}</ValidationMessage>
          <ValidationMessage>{errors.form}</ValidationMessage>
        </div>

        <div className="grid gap-4 lg:grid-cols-3">
          {settings.definitions.map((definition) => {
            const hasOverride = settings.overrides[definition.key] !== undefined;
            return (
              <div key={definition.key} className="space-y-4 rounded-lg border p-4">
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-medium">{t(definition.labelKey)}</h3>
                    <Badge variant={hasOverride ? "default" : "secondary"}>
                      {hasOverride ? t("overrideBadge") : t("defaultBadge")}
                    </Badge>
                  </div>
                  <p className="text-sm text-muted-foreground">{t(definition.descriptionKey)}</p>
                </div>

                <div className="space-y-2">
                  <Label htmlFor={`runtime-setting-${definition.key}`}>{t("value")}</Label>
                  <Input
                    aria-describedby={errors[definition.key] ? `runtime-setting-${definition.key}-error` : undefined}
                    aria-invalid={Boolean(errors[definition.key])}
                    id={`runtime-setting-${definition.key}`}
                    type="number"
                    min={definition.min}
                    max={definition.max}
                    value={values[definition.key] ?? ""}
                    onChange={(event) => { setValues((current) => ({ ...current, [definition.key]: event.target.value })); setErrors((current) => ({ ...current, [definition.key]: undefined, form: undefined })); }}
                  />
                  <ValidationMessage id={`runtime-setting-${definition.key}-error`}>{errors[definition.key]}</ValidationMessage>
                  <p className="text-xs text-muted-foreground">{t("sourceValue", { value: definition.sourceValue })}</p>
                  <p className="text-xs text-muted-foreground">{t("range", { min: definition.min, max: definition.max })}</p>
                </div>

                <div className="flex gap-2">
                  <Button type="button" size="sm" onClick={() => saveSetting(definition.key)} disabled={updateMutation.isPending}>
                    {t("save")}
                  </Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => resetSetting(definition.key)} disabled={resetMutation.isPending || !hasOverride}>
                    {t("reset")}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}

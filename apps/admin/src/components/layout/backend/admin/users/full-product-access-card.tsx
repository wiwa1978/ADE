"use client";

import { errorContent } from "@platform/frontend-shared/errors";
import { useId, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { setFullProductAccessApi } from "@/lib/api/admin";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";

export function FullProductAccessCard({
  userId,
  initialEnabled,
}: {
  userId: string;
  initialEnabled: boolean;
}) {
  const t = useTranslations("admin.userDetail.productAccess");
  const router = useRouter();
  const id = useId();
  const [enabled, setEnabled] = useState(initialEnabled);
  const [saved, setSaved] = useState(initialEnabled);
  const [secret, setSecret] = useState("");
  const [pending, setPending] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [error, setError] = useState(false);
  const [updated, setUpdated] = useState(false);
  const saving = pending || refreshing;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (saving || !secret.trim() || enabled === saved) return;
    setPending(true);
    setError(false);
    setUpdated(false);
    try {
      const result = await setFullProductAccessApi(userId, enabled, secret);
      if (!result.success) throw new Error("Product access was not saved");
      setSaved(result.data.fullProductAccess);
      setEnabled(result.data.fullProductAccess);
      setSecret("");
      setUpdated(true);
      // The server refresh replaces this card with its saved state. Keep the
      // controls locked until it settles so it cannot discard a second edit.
      startRefresh(() => router.refresh());
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={save} className="max-w-xl space-y-4">
          <p className="text-sm font-medium">
            {saved ? t("enabled") : t("disabled")}
          </p>
          <div className="flex items-center gap-3">
            <Switch
              id={`${id}-enabled`}
              checked={enabled}
              onCheckedChange={(value) => {
                setEnabled(value);
                setUpdated(false);
              }}
              disabled={saving}
            />
            <Label htmlFor={`${id}-enabled`}>{t("title")}</Label>
          </div>
          <p className="text-sm text-muted-foreground">{t("billingNote")}</p>
          {enabled !== saved && (
            <div className="space-y-2">
              <Label htmlFor={`${id}-secret`}>{t("secret")}</Label>
              <Input
                id={`${id}-secret`}
                type="password"
                autoComplete="off"
                value={secret}
                onChange={(event) => setSecret(event.target.value)}
                required
                maxLength={255}
                disabled={saving}
              />
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">{errorContent(<>
              {t("error")}
            </>)}</p>
          )}
          {updated && (
            <p role="status" className="text-sm">
              {t("updated")}
            </p>
          )}
          <Button
            type="submit"
            disabled={saving || enabled === saved || !secret.trim()}
          >
            {saving ? t("saving") : t("save")}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

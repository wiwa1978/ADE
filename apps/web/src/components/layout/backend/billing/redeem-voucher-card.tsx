"use client";

import * as React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { toast } from "@platform/frontend-shared/toast";

import { redeemVoucherSchema } from "@platform/contracts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { FormMessage as ValidationMessage } from "@/components/ui/form-message";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { redeemVoucher } from "@/lib/services/credits";
import { webQueryKeys } from "@/lib/query/keys";

export function RedeemVoucherCard() {
  const t = useTranslations("billing.vouchers");
  const queryClient = useQueryClient();
  const [code, setCode] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [fieldError, setFieldError] = React.useState<string | null>(null);

  const redeemMutation = useMutation({
    mutationFn: redeemVoucher,
    onSuccess: async (result) => {
      setError(null);
      setCode("");
      toast.success(t("success", { credits: result.creditsAdded }));

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: webQueryKeys.creditBalance }),
        queryClient.invalidateQueries({ queryKey: webQueryKeys.notifications(20) }),
        queryClient.invalidateQueries({ queryKey: webQueryKeys.unreadNotifications }),
      ]);
    },
    onError: (mutationError) => {
      setError(mutationError instanceof Error ? mutationError.message : t("error"));
    },
  });

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = redeemVoucherSchema.safeParse({ code });
    if (!parsed.success) {
      setFieldError(t("form.codeInvalid"));
      setError(null);
      return;
    }
    setFieldError(null);
    await redeemMutation.mutateAsync(parsed.data.code.toUpperCase());
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-start" noValidate onSubmit={handleSubmit}>
          <div>
            <Input
              aria-describedby={fieldError ? "voucher-code-error" : undefined}
              aria-invalid={Boolean(fieldError)}
              value={code}
              maxLength={64}
              onChange={(event) => { setCode(event.target.value.toUpperCase()); setFieldError(null); setError(null); }}
              placeholder={t("form.codePlaceholder")}
              className="font-mono uppercase"
              disabled={redeemMutation.isPending}
            />
            <ValidationMessage className="mt-1" id="voucher-code-error">{fieldError}</ValidationMessage>
          </div>
          <Button type="submit" disabled={redeemMutation.isPending}>
            {redeemMutation.isPending ? t("form.redeeming") : t("form.submit")}
          </Button>
        </form>

        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
      </CardContent>
    </Card>
  );
}

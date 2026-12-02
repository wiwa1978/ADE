"use client";

import * as React from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "../toast";
import { useQuery } from "@tanstack/react-query";
import { authConfig } from "@platform/auth-shared";

import type { SettingsCardsDeps } from "./deps";

export function createDeleteAccountCard(deps: SettingsCardsDeps) {
  const {
    Button,
    Card,
    CardDescription,
    CardFooter,
    CardHeader,
    CardTitle,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Label,
    ValidationMessage,
  } = deps.ui;
  const { deleteUser } = deps.auth;
  const { getApplicationConfig, queryKeys } = deps;

  return function DeleteAccountCard() {
    const t = useTranslations("settings.deleteAccount");
    const [isDialogOpen, setIsDialogOpen] = React.useState(false);
    const [countdown, setCountdown] = React.useState<number | null>(null);
    const [confirmationCode, setConfirmationCode] = React.useState("");
    const [inputValue, setInputValue] = React.useState("");
    const [isDeleting, setIsDeleting] = React.useState(false);
    const [serverError, setServerError] = React.useState<string | null>(null);
    const applicationConfigQuery = useQuery({
      queryKey: queryKeys.applicationConfig,
      queryFn: getApplicationConfig,
      staleTime: 60_000,
    });
    const deleteAccountCountdownSeconds = applicationConfigQuery.data?.ui.deleteAccountCountdownSeconds ?? authConfig.deleteAccountCountdownSeconds;

    const isCodeValid = inputValue === confirmationCode;
    const isCountdownActive = countdown !== null && countdown > 0;
    const isCountdownComplete = countdown === 0;

    // Reset state when dialog opens
    React.useEffect(() => {
      if (isDialogOpen) {
        setCountdown(null);
        setConfirmationCode(Math.random().toString().slice(2, 10));
        setInputValue("");
        setServerError(null);
      }
    }, [isDialogOpen]);

    // Start countdown when code becomes valid
    React.useEffect(() => {
      if (isCodeValid && countdown === null) {
        setCountdown(deleteAccountCountdownSeconds);
      }
    }, [deleteAccountCountdownSeconds, isCodeValid, countdown]);

    // Countdown timer (only when countdown is active)
    React.useEffect(() => {
      if (countdown === null || countdown <= 0) return;

      const timer = setInterval(() => {
        setCountdown((prev) => (prev !== null ? prev - 1 : null));
      }, 1000);

      return () => clearInterval(timer);
    }, [countdown]);

    const handleDelete = async () => {
      if (!isCodeValid) { setServerError(t("confirmationMismatch")); return; }
      setServerError(null);
      setIsDeleting(true);
      try {
        const { error } = await deleteUser({ callbackURL: "/" });
        if (error) { setServerError(error.message || t("error")); return; }
        toast.success(t("success"));
      } catch { setServerError(t("error")); }
      finally { setIsDeleting(false); }
    };

    return (
      <>
        <Card className="border-primary/50">
          <CardHeader>
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-primary" />
              <CardTitle className="text-primary">{t("title")}</CardTitle>
            </div>
            <CardDescription>{t("description")}</CardDescription>
          </CardHeader>
          <CardFooter>
            <Button
              variant="default"
              onClick={() => setIsDialogOpen(true)}
              className="w-full sm:w-auto"
            >
              {t("button")}
            </Button>
          </CardFooter>
        </Card>

        <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-destructive">
                <AlertTriangle className="h-5 w-5" />
                {t("dialogTitle")}
              </DialogTitle>
              <DialogDescription>{t("dialogDescription")}</DialogDescription>
            </DialogHeader>

            <div className="space-y-4 py-4">
              <div className="rounded-md bg-primary/10 p-4 text-sm text-primary/70">
                {t("warning")}
              </div>

              <div className="space-y-2">
                <Label htmlFor="confirmation-code">
                  {t("confirmationLabel", { code: confirmationCode })}
                </Label>
                <Input
                  aria-describedby={inputValue && !isCodeValid ? "confirmation-code-error" : undefined}
                  aria-invalid={Boolean(inputValue && !isCodeValid)}
                  id="confirmation-code"
                  type="text"
                  inputMode="numeric"
                  maxLength={confirmationCode.length}
                  placeholder={t("confirmationPlaceholder")}
                  value={inputValue}
                  onChange={(e) => { setInputValue(e.target.value.replace(/\D/g, "")); setServerError(null); }}
                  disabled={isDeleting}
                  className="font-mono"
                />
                <ValidationMessage id="confirmation-code-error">{inputValue && !isCodeValid ? t("confirmationMismatch") : null}</ValidationMessage>
                <ValidationMessage>{serverError}</ValidationMessage>
              </div>
            </div>

            <DialogFooter>
              <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <Button
                  variant="outline"
                  onClick={() => setIsDialogOpen(false)}
                  disabled={isDeleting}
                >
                  {t("cancel")}
                </Button>
                <Button
                  variant="destructive"
                  onClick={handleDelete}
                  disabled={!isCountdownComplete || isDeleting}
                  className={
                    !isCountdownComplete
                      ? "bg-destructive/50 hover:bg-destructive/50"
                      : ""
                  }
                >
                  {isDeleting ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      {t("deleting")}
                    </>
                  ) : isCountdownActive ? (
                    t("buttonCountdown", { seconds: countdown })
                  ) : (
                    t("confirmButton")
                  )}
                </Button>
              </div>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </>
    );
  };
}

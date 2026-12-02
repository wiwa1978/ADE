"use client";

import * as React from "react";
import { Loader2, Link as LinkIcon, Unlink } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "../toast";
import { authConfig } from "@platform/auth-shared";

import type { SettingsCardsDeps } from "./deps";
import { linkedAccountListSchema, type LinkedAccount } from "./wire";

export function createLinkedAccountsCard<Provider extends string>(
  deps: SettingsCardsDeps<Provider>,
) {
  const {
    Badge,
    Button,
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
  } = deps.ui;
  const { linkSocial, unlinkAccount, listAccounts } = deps.auth;
  const { useRouter, oauthProviders, oauthProviderDetails } = deps;

  return function LinkedAccountsCard() {
    const t = useTranslations("settings.linkedAccounts");
    const router = useRouter();
    const [accounts, setAccounts] = React.useState<LinkedAccount[]>([]);
    const [isLoading, setIsLoading] = React.useState(true);
    const [isProcessing, setIsProcessing] = React.useState<string | null>(null);
    const [unlinkDialog, setUnlinkDialog] = React.useState<LinkedAccount | null>(
      null
    );

    // Fetch linked accounts
    const fetchAccounts = React.useCallback(async () => {
      try {
        const { data, error } = await listAccounts();
        if (error) {
          console.error("Failed to fetch accounts:", error);
          return;
        }
        // Better-auth's payload is third-party JSON, so validate it instead of asserting it.
        const validated = linkedAccountListSchema.safeParse(data ?? []);
        if (!validated.success) {
          console.error("Unexpected linked account payload:", validated.error);
          return;
        }
        // Filter to only OAuth accounts (exclude credential)
        setAccounts(validated.data.filter((acc) => acc.providerId !== "credential"));
      } catch {
        console.error("Error fetching accounts");
      } finally {
        setIsLoading(false);
      }
    }, []);

    React.useEffect(() => {
      if (authConfig.allowAccountLinking) {
        fetchAccounts();
      } else {
        setIsLoading(false);
      }
    }, [fetchAccounts]);

    const handleLinkAccount = async (provider: Provider) => {
      setIsProcessing(provider);
      try {
        await linkSocial({
          provider,
          callbackURL: window.location.href,
        });
      } catch {
        toast.error(t("linkError"));
      } finally {
        setIsProcessing(null);
      }
    };

    const handleUnlinkAccount = async () => {
      if (!unlinkDialog) return;

      setIsProcessing(unlinkDialog.providerId);
      try {
        const { error } = await unlinkAccount({
          accountId: unlinkDialog.id,
        });

        if (error) {
          toast.error(error.message || t("unlinkError"));
          return;
        }

        toast.success(t("unlinkSuccess"));
        setUnlinkDialog(null);
        fetchAccounts();
        router.refresh();
      } catch {
        toast.error(t("unlinkError"));
      } finally {
        setIsProcessing(null);
      }
    };

    if (!authConfig.allowAccountLinking) {
      return null;
    }

    if (isLoading) {
      return (
        <Card>
          <CardHeader>
            <CardTitle>{t("title")}</CardTitle>
            <CardDescription>{t("description")}</CardDescription>
          </CardHeader>
          <CardContent className="flex items-center justify-center py-8">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </CardContent>
        </Card>
      );
    }

    const unlinkDialogProviderName = oauthProviders.find(
      (provider) => provider === unlinkDialog?.providerId,
    );

    return (
      <>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <LinkIcon className="h-5 w-5" />
              {t("title")}
            </CardTitle>
            <CardDescription>{t("description")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {oauthProviders.map((provider) => {
              const details = oauthProviderDetails[provider];
              const Icon = details.Icon;
              const linkedAccount = accounts.find((acc) => acc.providerId === provider);
              const isLinked = linkedAccount !== undefined;

              return (
                <div
                  key={provider}
                  className="flex items-center justify-between rounded-lg border p-3"
                >
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-full bg-muted">
                      <Icon className="h-5 w-5" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <p className="font-medium">{details.name}</p>
                        {isLinked && (
                          <Badge variant="secondary" className="text-xs">
                            {t("connected")}
                          </Badge>
                        )}
                      </div>
                      {isLinked && (
                        <p className="text-xs text-muted-foreground">
                          {linkedAccount.accountId}
                        </p>
                      )}
                    </div>
                  </div>
                  <Button
                    variant={isLinked ? "outline" : "default"}
                    size="sm"
                    onClick={() =>
                      isLinked
                        ? setUnlinkDialog(linkedAccount)
                        : handleLinkAccount(provider)
                    }
                    disabled={isProcessing === provider}
                  >
                    {isProcessing === provider ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : isLinked ? (
                      <>
                        <Unlink className="mr-2 h-4 w-4" />
                        {t("unlink")}
                      </>
                    ) : (
                      <>
                        <LinkIcon className="mr-2 h-4 w-4" />
                        {t("link")}
                      </>
                    )}
                  </Button>
                </div>
              );
            })}
          </CardContent>
        </Card>

        {/* Unlink Dialog */}
        <Dialog open={!!unlinkDialog} onOpenChange={(open) => !open && setUnlinkDialog(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("unlinkTitle")}</DialogTitle>
              <DialogDescription>
                {t("unlinkDescription", {
                  provider:
                    (unlinkDialogProviderName &&
                      oauthProviderDetails[unlinkDialogProviderName]?.name) ||
                    unlinkDialog?.providerId ||
                    "",
                })}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setUnlinkDialog(null)}>
                {t("cancel")}
              </Button>
              <Button
                variant="destructive"
                onClick={handleUnlinkAccount}
                disabled={isProcessing === unlinkDialog?.providerId}
              >
                {isProcessing === unlinkDialog?.providerId ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Unlink className="mr-2 h-4 w-4" />
                )}
                {t("unlinkConfirm")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </>
    );
  };
}

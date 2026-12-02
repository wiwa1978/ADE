"use client";

import { useTranslations } from "next-intl";

import { useHydratedSession } from "@/lib/auth-client";
import { useIsHydrated } from "@/hooks/use-hydrated";

export function DashboardHeader() {
  const t = useTranslations("dashboard");
  const { data: session, isPending } = useHydratedSession();
  const isHydrated = useIsHydrated();
  return (
    <div>
      <h1 className="text-3xl font-bold">{t("title")}</h1>
      <p className="text-muted-foreground">
        {!isHydrated || isPending
          ? t("loading")
          : session?.user
            ? t("welcomeBack", { name: session.user.name })
            : t("welcomeGeneric")}
      </p>
    </div>
  );
}

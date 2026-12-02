import type { UserSubscription } from "@platform/contracts";
import { getTranslations } from "next-intl/server";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Link } from "@/i18n/navigation";

import { DateTime } from "@platform/frontend-shared/date-time";

export async function SubscriptionStatus({ subscription, showUpgrade = true }: { subscription: UserSubscription | null; showUpgrade?: boolean }) {
  const t = await getTranslations("billing.subscription");

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle>{t("currentTitle")}</CardTitle>
          <p className="mt-1 text-sm text-muted-foreground">
            {subscription ? t("managedThroughPortal") : t("noActive")}
          </p>
        </div>
        {showUpgrade && (!subscription || ["canceled", "expired"].includes(subscription.status)) ? <Button asChild variant="outline">
          <Link href="/billing">{t("upgrade")}</Link>
        </Button> : null}
      </CardHeader>
      <CardContent>
        {subscription ? (
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <p className="text-xs text-muted-foreground">{t("planLabel")}</p>
              <p className="font-medium capitalize">{subscription.planKey}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">{t("statusLabel")}</p>
              <Badge variant={subscription.status === "active" || subscription.status === "trialing" ? "default" : "secondary"}>
                {subscription.status}
              </Badge>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">{t("renewsLabel")}</p>
              <p className="font-medium">
                {subscription.currentPeriodEnd ? <DateTime value={subscription.currentPeriodEnd} kind="date" /> : t("unknownPeriod")}
              </p>
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

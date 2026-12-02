import { Suspense } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { CreditCard, DollarSign, TrendingDown, Wallet } from "lucide-react";

import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { StatCard } from "@/components/layout/backend/shared/stat-card";
import { getCreditBalanceServer, getMyApplicationConfigServer } from "@/lib/api/me.server";
import { ClientDashboardWrapper } from "./client-wrapper";

export async function PlatformDashboard() {
  const applicationConfig = await getMyApplicationConfigServer();
  const currency = applicationConfig.billing.catalog.credits[0]?.currency ?? "EUR";
  return (
    <ClientDashboardWrapper>
      {applicationConfig.billing.creditSurfacesEnabled ? (
        <Suspense fallback={<CreditCardsSkeleton />}>
          <CreditCards currency={currency} />
        </Suspense>
      ) : null}
    </ClientDashboardWrapper>
  );
}

async function CreditCards({ currency }: { currency: string }) {
  const [balance, locale, t] = await Promise.all([
    getCreditBalanceServer(),
    getLocale(),
    getTranslations("admin.billing.stats"),
  ]);
  const totalCreditsReceived = balance.balance + balance.totalSpent;
  const bonusCredits = totalCreditsReceived - balance.totalPurchased;
  const totalAvailableCredits = balance.totalPurchased + bonusCredits - balance.totalSpent;
  const totalPurchasedNum = Number(balance.totalPurchased);
  const bonusCreditsNum = Number(bonusCredits);
  const totalCreditsConsumedNum = Number(balance.totalSpent);
  const totalRevenueNum = Number(balance.totalPurchasedAmount);
  const totalPurchasesNum = Number(balance.totalPurchases);
  const totalCreditsReceivedNum = Number(totalCreditsReceived);
  const formattedRevenue = new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
  }).format(totalRevenueNum);
  const stats = [
    {
      title: t("totalCreditsPurchased"),
      value: totalCreditsReceivedNum.toFixed(2),
      icon: CreditCard,
      iconColor: "text-green-600",
      iconBgColor: "bg-green-100",
      description: t("totalCreditsPurchasedBreakdown", {
        purchased: totalPurchasedNum.toFixed(2),
        bonus: bonusCreditsNum.toFixed(2),
      }),
    },
    {
      title: t("totalAvailableCredits"),
      value: totalAvailableCredits.toFixed(2),
      icon: Wallet,
      iconColor: "text-blue-600",
      iconBgColor: "bg-blue-100",
      description: t("totalAvailableCreditsDescription"),
    },
    {
      title: t("totalCreditsConsumed"),
      value: totalCreditsConsumedNum.toFixed(2),
      icon: TrendingDown,
      iconColor: "text-orange-600",
      iconBgColor: "bg-orange-100",
      description: t("totalCreditsConsumedDescription"),
    },
    {
      title: t("totalRevenue"),
      value: formattedRevenue,
      icon: DollarSign,
      iconColor: "text-purple-600",
      iconBgColor: "bg-purple-100",
      description: t("totalRevenueAcrossPurchases", {
        count: totalPurchasesNum.toFixed(0),
      }),
    },
  ];
  return <div className="grid gap-4 md:grid-cols-4">{stats.map((stat) => <StatCard key={stat.title} {...stat} />)}</div>;
}

function CreditCardsSkeleton() {
  return (
    <div className="grid gap-4 md:grid-cols-4">
      {[1, 2, 3, 4].map((index) => (
        <Card key={index}>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-4 w-4 rounded-full" />
          </CardHeader>
          <CardContent>
            <Skeleton className="mb-2 h-8 w-16" />
            <Skeleton className="h-3 w-32" />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

import * as React from "react"
import { type Metadata } from "next";
import { redirect } from "next/navigation";
import { BackendBannerNotification } from "@/components/layout/backend/shared/backend-banner-notification"
import { DashboardSidebar } from "@/components/layout/backend/shared/dashboard-sidebar"
import { DashboardNavProvider } from "@/components/providers/backend-nav-provider"
import { getServerSession } from "@/lib/auth-session";
import { productAdminShellMetadata } from "@/composition/product-shell";
import { UserDateTimeProvider } from "@/components/providers/date-time-provider";

export const metadata: Metadata = {
  ...productAdminShellMetadata,
  icons: [{ rel: "icon", url: "/favicon.ico" }],
};

export default async function DashboardLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ locale: string }>
}) {
  const { locale } = await params;
  const session = await getServerSession();

  if (!session?.user?.id) {
    redirect(`/${locale}/login`);
  }

  return (
    <UserDateTimeProvider initialPreferences={session.user}>
    <DashboardNavProvider>
      <DashboardSidebar>
        <BackendBannerNotification locale={locale} />
        {children}
      </DashboardSidebar>
    </DashboardNavProvider>
    </UserDateTimeProvider>
  )

}

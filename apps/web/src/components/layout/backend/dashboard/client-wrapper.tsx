import type { ReactNode } from "react";

import { DashboardHeader } from "@/components/layout/backend/dashboard/header";
import { RecentActivity } from "@/components/layout/backend/dashboard/recent-activity";

export function ClientDashboardWrapper({ children }: { children: ReactNode }) {
  return (
    <div className="space-y-8">
      <DashboardHeader />
      {children}
      <RecentActivity />
    </div>
  );
}

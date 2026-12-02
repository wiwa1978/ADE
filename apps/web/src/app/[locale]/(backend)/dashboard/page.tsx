import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { resolveProductHome } from "@platform/module-contracts";

import { productRouteContributions } from "@/composition/product-routes";
import { getServerSession } from "@/lib/auth-session";

type DashboardPageProps = {
  params?: Promise<Record<string, string>>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

export default async function DashboardPage({ params, searchParams }: DashboardPageProps) {
  const session = await getServerSession();
  if (!session?.user) redirect("/login");

  const [resolvedParams, resolvedSearchParams] = await Promise.all([params ?? Promise.resolve({}), searchParams ?? Promise.resolve({})]);
  const productHome = resolveProductHome(productRouteContributions);
  if (productHome) {
    return await productHome.render({ params: resolvedParams, searchParams: resolvedSearchParams }) as ReactNode;
  }

  const { PlatformDashboard } = await import("@/components/layout/backend/dashboard/PlatformDashboard");
  return PlatformDashboard();
}

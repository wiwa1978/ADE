import type { ReactElement } from "react";
import { notFound } from "next/navigation";
import { matchProductRoute, resolveProductRoutes } from "@platform/module-contracts";

import { productRouteContributions } from "@/composition/product-routes";
import { requireAuth } from "@/lib/auth-session";
import { getMyApplicationConfigServer } from "@/lib/api/me.server";

type ProductRoutePageProps = {
  params: Promise<{ productRoute: string[] }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function ProductRoutePage({ params, searchParams }: ProductRoutePageProps) {
  await requireAuth();
  const resolvedParams = await params;
  const path = `/extensions/${resolvedParams.productRoute.join("/")}`;
  const applicationConfig = await getMyApplicationConfigServer();
  const match = matchProductRoute(
    resolveProductRoutes(productRouteContributions, applicationConfig.capabilities),
    path,
  );
  if (!match) notFound();

  return await match.route.render({
    params: { ...resolvedParams, segments: match.segments },
    searchParams: await searchParams,
  }) as ReactElement;
}

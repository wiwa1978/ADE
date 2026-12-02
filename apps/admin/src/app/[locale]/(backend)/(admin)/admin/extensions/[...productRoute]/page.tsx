import type { ReactElement } from "react";
import { notFound } from "next/navigation";
import { matchProductRoute, resolveProductRoutes } from "@platform/module-contracts";

import { productAdminRouteContributions } from "@/composition/product-routes";

type ProductAdminRoutePageProps = {
  params: Promise<{ productRoute: string[] }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function ProductAdminRoutePage({ params, searchParams }: ProductAdminRoutePageProps) {
  const resolvedParams = await params;
  const path = `/admin/extensions/${resolvedParams.productRoute.join("/")}`;
  const match = matchProductRoute(resolveProductRoutes(productAdminRouteContributions), path);
  if (!match) notFound();

  return await match.route.render({
    params: { ...resolvedParams, segments: match.segments },
    searchParams: await searchParams,
  }) as ReactElement;
}

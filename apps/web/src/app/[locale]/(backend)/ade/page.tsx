import type { ReactElement } from "react";
import { notFound, redirect } from "next/navigation";
import { matchProductRoute, resolveProductRoutes } from "@platform/module-contracts";
import { productRouteContributions } from "@/composition/product-routes";
import { getServerSession } from "@/lib/auth-session";

export default async function AdePage() {
  const session = await getServerSession();
  if (!session?.user) redirect("/login");

  const route = matchProductRoute(resolveProductRoutes(productRouteContributions), "/ade");
  if (!route) notFound();
  return await route.route.render({ params: {}, searchParams: {} }) as ReactElement;
}

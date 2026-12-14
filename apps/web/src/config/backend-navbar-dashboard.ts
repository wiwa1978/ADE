import { Activity, Bell, Bike, Boxes, Cable, CalendarDays, ChartNoAxesCombined, FileText, GitCompareArrows, HeartPulse, LayoutDashboard, LucideIcon, Map, Package, Route, Settings, ShoppingCart, SlidersHorizontal, Sparkles, Trophy, Wallet } from "lucide-react";
import { resolveProductAccountNavigation, resolveProductNavigation } from "@platform/module-contracts";

import { productWebContributions } from "@/composition/product";

export interface BackendNavDashboardItem {
  order?: number;
  title: string;
  url: string;
  icon: LucideIcon;
  requiresBillingSurface?: true;
  activePaths?: readonly string[];
}

type BillingSurfaceConfig = {
  billing?: {
    creditSurfacesEnabled?: boolean;
    subscriptionSurfacesEnabled?: boolean;
    transactionSurfacesEnabled?: boolean;
  };
  capabilities?: string[];
} | null | undefined;

const productNavigationIcons: Record<string, LucideIcon> = {
  Activity,
  Sparkles,
  Bell,
  Bike,
  Cable,
  CalendarDays,
  ChartNoAxesCombined,
  GitCompareArrows,
  HeartPulse,
  Map,
  SlidersHorizontal,
  Route,
  Trophy,
  boxes: Boxes,
  file: FileText,
  package: Package,
  cart: ShoppingCart,
};


export const BackendNavItems: BackendNavDashboardItem[] = [
  {
    title: "dashboard.nav.overview",
    url: "/dashboard",
    icon: LayoutDashboard,
  },
];

export const UserDropdownNavItems: BackendNavDashboardItem[] = [
  {
    title: "dashboard.nav.settings",
    url: "/settings",
    icon: Settings,
  },
  {
    title: "dashboard.nav.billing",
    url: "/billing",
    icon: Wallet,
  },
];

function hasBillingSurface(config: BillingSurfaceConfig) {
  const billingEnabled = config?.billing?.creditSurfacesEnabled === true
    || config?.billing?.subscriptionSurfacesEnabled === true
    || config?.billing?.transactionSurfacesEnabled === true;

  return billingEnabled;
}

function filterBillingSurfaceItems<T extends { requiresBillingSurface?: true }>(items: T[], config: BillingSurfaceConfig): T[] {
  const billingEnabled = hasBillingSurface(config);

  return items.filter((item) => !item.requiresBillingSurface || billingEnabled);
}

export function getBackendNavItems(config: BillingSurfaceConfig): BackendNavDashboardItem[] {
  const hidden = new Set(productWebContributions.flatMap(item => item.hiddenSidebarPaths ?? []));
  const platformItems = filterBillingSurfaceItems(BackendNavItems, config).filter(item => !hidden.has(item.url));
  const productItems = resolveProductNavigation(productWebContributions, config?.capabilities).map((item) => ({
    order: item.order,
    title: item.labelKey,
    url: item.href,
    icon: productNavigationIcons[item.iconKey ?? ""] ?? Package,
    ...(item.activePaths ? { activePaths: item.activePaths } : {}),
  }));
  return [...platformItems, ...productItems].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

export function getUserDropdownNavItems(config: BillingSurfaceConfig): BackendNavDashboardItem[] {
  const platformItems = filterBillingSurfaceItems(UserDropdownNavItems, config);
  const productItems = resolveProductAccountNavigation(productWebContributions, config?.capabilities).map((item) => ({
    title: item.labelKey,
    url: item.href,
    icon: productNavigationIcons[item.iconKey ?? ""] ?? Package,
  }));
  return [...platformItems, ...productItems];
}
